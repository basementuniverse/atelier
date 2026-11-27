import { facingOfYaw, yawOf } from './directions.js';
import { projectMove } from './view.js';
import { Skeleton, type BoneTrack, type Easing, type RigJoint, type SkeletonAnimation } from './schema.js';
import type { BBox } from '../image/raw.js';

/**
 * Skeletons, separated from any character. A motion is angles in the side view
 * of a character facing +x, so one file drives every direction and body:
 *
 * - Forward kinematics runs in that side view, with the character's own bone
 *   lengths, and gives each joint's move away from its rest position.
 * - The move is projected for the direction: the side view's forward axis lies
 *   on the ground, so it foreshortens with the camera's pitch, and turning the
 *   character turns it on the ground. Sideways offsets (shoulder width) are never
 *   touched, because they come with the rest pose.
 * - The moved joint is the character's rest joint plus that move. Whatever the
 *   model gets wrong about a pose stays out of the motion, and two characters
 *   sharing a walk differ only in their bodies.
 */

/** The 18 joints PixelLab's skeleton endpoints use. "ARM" is the wrist and "LEG" the ankle. */
export const JOINTS = [
  'NOSE',
  'NECK',
  'RIGHT SHOULDER',
  'RIGHT ELBOW',
  'RIGHT ARM',
  'LEFT SHOULDER',
  'LEFT ELBOW',
  'LEFT ARM',
  'RIGHT HIP',
  'RIGHT KNEE',
  'RIGHT LEG',
  'LEFT HIP',
  'LEFT KNEE',
  'LEFT LEG',
  'RIGHT EYE',
  'LEFT EYE',
  'RIGHT EAR',
  'LEFT EAR',
] as const;

const HEAD_JOINTS = ['NOSE', 'RIGHT EYE', 'LEFT EYE', 'RIGHT EAR', 'LEFT EAR'];

export type Joints = Record<string, RigJoint>;

// -----------------------------------------------------------------------------
// Tracks
// -----------------------------------------------------------------------------

/** The same functions as EasingFunctions in @basementuniverse/animation */
const EASE: Record<Easing, (t: number) => number> = {
  linear: t => t,
  'ease-in-quad': t => t * t,
  'ease-out-quad': t => t * (2 - t),
  'ease-in-out-quad': t => (t < 0.5 ? 2 * t * t : -1 + (4 - 2 * t) * t),
  'ease-in-cubic': t => t * t * t,
  'ease-out-cubic': t => (t - 1) ** 3 + 1,
  'ease-in-out-cubic': t => (t < 0.5 ? 4 * t * t * t : (t - 1) * (2 * t - 2) * (2 * t - 2) + 1),
  'ease-in-sine': t => 1 - Math.cos((t * Math.PI) / 2),
  'ease-out-sine': t => Math.sin((t * Math.PI) / 2),
  'ease-in-out-sine': t => -(Math.cos(Math.PI * t) - 1) / 2,
};

/** A track's value at a progress, as Animation evaluates stops: eased within each pair of stops */
export function trackValue(track: BoneTrack, progress: number): number {
  const stops = [...track.stops].sort((a, b) => a.progress - b.progress);
  let prev = stops[0];
  let next = stops[stops.length - 1];
  for (const s of stops) {
    if (s.progress <= progress) prev = s;
    if (s.progress >= progress) {
      next = s;
      break;
    }
  }
  if (progress <= prev.progress || prev === next) return prev.value;
  if (progress >= next.progress) return next.value;
  const eased = EASE[track.interpolationFunction ?? 'linear']((progress - prev.progress) / (next.progress - prev.progress));
  return prev.value + (next.value - prev.value) * eased;
}

/** Where frame i of n sits in a motion. A loop's last frame stops short of the first; a one-shot ends on its last stop. */
export function frameProgress(i: number, frames: number, mode: SkeletonAnimation['mode']): number {
  return mode === 'repeat' ? i / frames : frames > 1 ? i / (frames - 1) : 0;
}

export type Pose = { angles: Record<string, number>; rootX: number; rootY: number };

export function restAngles(skeleton: Skeleton): Record<string, number> {
  return Object.fromEntries(skeleton.bones.map(b => [b.name, b.angle]));
}

/** The pose of a motion at a progress: any bone without a track keeps its rest angle */
export function poseAt(skeleton: Skeleton, motion: SkeletonAnimation, progress: number): Pose {
  const angles = restAngles(skeleton);
  for (const [key, track] of Object.entries(motion.tracks)) {
    if (key in angles) angles[key] = trackValue(track, progress);
  }
  const root = (key: string) => (motion.tracks[key] ? trackValue(motion.tracks[key], progress) : 0);
  return { angles, rootX: root('root.x'), rootY: root('root.y') };
}

// -----------------------------------------------------------------------------
// Projection
// -----------------------------------------------------------------------------

/**
 * How a character's forward axis lies on the ground: x right, y towards the
 * camera, from the direction's yaw (core/view.ts). Directions with no compass
 * meaning (`default`) face the camera.
 */
export function facingOf(direction: string): { x: number; y: number } {
  return facingOfYaw(yawOf(direction));
}

const radians = (deg: number) => (deg * Math.PI) / 180;

export type Camera = {
  /** degrees the camera looks down: 0 is a pure side view */
  pitch: number;
  /** provider direction name, or one of ours */
  direction: string;
};

// -----------------------------------------------------------------------------
// Forward kinematics
// -----------------------------------------------------------------------------

type EndRef = { bone: string; end: 'start' | 'end' };

function jointMap(skeleton: Skeleton): Map<string, EndRef> {
  const out = new Map<string, EndRef>();
  for (const [label, ref] of Object.entries(skeleton.keypointMap.pixellab ?? {})) {
    const [bone, end] = ref.split('@');
    out.set(label, { bone, end: end as EndRef['end'] });
  }
  return out;
}

export type Point = { x: number; y: number };
const mean = (points: Point[]): Point => ({
  x: points.reduce((t, p) => t + p.x, 0) / points.length,
  y: points.reduce((t, p) => t + p.y, 0) / points.length,
});

/** A bone end in a rest pose: its joints', else its parent's end, else where its children start */
function restPoint(skeleton: Skeleton, map: Map<string, EndRef>, rest: Joints, bone: string, end: EndRef['end']): Point | undefined {
  const own = [...map].filter(([label, r]) => r.bone === bone && r.end === end && rest[label]).map(([label]) => rest[label]);
  if (own.length) return mean(own);
  const parent = skeleton.bones.find(b => b.name === bone)?.parent;
  if (end === 'start') return parent ? restPoint(skeleton, map, rest, parent, 'end') : restPoint(skeleton, map, rest, bone, 'end');
  const children = skeleton.bones
    .filter(b => b.parent === bone)
    .map(b => mean([...map].filter(([label, r]) => r.bone === b.name && r.end === 'start' && rest[label]).map(([label]) => rest[label])))
    .filter(p => Number.isFinite(p.x));
  return children.length ? mean(children) : undefined;
}

/**
 * The character's bone lengths, from its rest pose. Rest limbs hang upright, so
 * screen height is foreshortened by the camera's pitch and width isn't.
 */
export function boneLengths(skeleton: Skeleton, rest: Joints, pitch: number): Record<string, number> {
  const map = jointMap(skeleton);
  const squash = Math.max(0.2, Math.cos(radians(pitch)));
  const out: Record<string, number> = {};
  for (const b of skeleton.bones) {
    const start = restPoint(skeleton, map, rest, b.name, 'start');
    const end = restPoint(skeleton, map, rest, b.name, 'end');
    out[b.name] = start && end ? Math.hypot(end.x - start.x, (end.y - start.y) / squash) : 0;
  }
  return out;
}

export type BoneEnds = { start: Point; end: Point };

/** Where each bone starts and ends for a set of joints, rest or posed. A bone with no joints near it is left out. */
export function boneEnds(skeleton: Skeleton, joints: Joints): Record<string, BoneEnds> {
  const map = jointMap(skeleton);
  const out: Record<string, BoneEnds> = {};
  for (const b of skeleton.bones) {
    const start = restPoint(skeleton, map, joints, b.name, 'start');
    const end = restPoint(skeleton, map, joints, b.name, 'end');
    if (start && end) out[b.name] = { start, end };
  }
  return out;
}

type SidePoint = { forward: number; down: number };

/** Every bone's end in the side view, relative to the root */
function forwardKinematics(skeleton: Skeleton, lengths: Record<string, number>, angles: Record<string, number>) {
  const ends: Record<string, SidePoint> = {};
  const world: Record<string, number> = {};
  for (const b of skeleton.bones) {
    const from = b.parent ? ends[b.parent] : { forward: 0, down: 0 };
    world[b.name] = (b.parent ? world[b.parent] : 0) + (angles[b.name] ?? b.angle);
    const a = radians(world[b.name]);
    ends[b.name] = { forward: from.forward + lengths[b.name] * Math.cos(a), down: from.down + lengths[b.name] * Math.sin(a) };
  }
  return ends;
}

/** The character's joints in a pose, for one direction */
export function posedJoints(
  skeleton: Skeleton,
  rest: Joints,
  camera: Camera,
  pose: Pose,
  opts: { groundLock?: boolean } = {}
): Joints {
  const lengths = boneLengths(skeleton, rest, camera.pitch);
  const before = forwardKinematics(skeleton, lengths, restAngles(skeleton));
  const after = forwardKinematics(skeleton, lengths, pose.angles);
  const legs = Math.max(0, ...skeleton.feet.map(f => before[f].down));

  let forward = pose.rootX * legs;
  let down = pose.rootY * legs;
  // the planted foot is the one nearest its own rest height: estimated legs differ in
  // length, so comparing heights would leave the shorter leg's foot off its mark
  if (opts.groundLock && skeleton.feet.length) down += Math.min(...skeleton.feet.map(f => before[f].down - after[f].down));

  const face = facingOf(camera.direction);
  const parentOf = new Map(skeleton.bones.map(b => [b.name, b.parent]));
  const at = (ends: Record<string, SidePoint>, ref: EndRef): SidePoint => {
    const bone = ref.end === 'end' ? ref.bone : parentOf.get(ref.bone);
    return bone ? ends[bone] : { forward: 0, down: 0 };
  };

  const map = jointMap(skeleton);
  const out: Joints = {};
  for (const [label, joint] of Object.entries(rest)) {
    const ref = map.get(label);
    if (!ref) {
      out[label] = joint;
      continue;
    }
    const a = at(after, ref);
    const b = at(before, ref);
    const move = projectMove(camera.pitch, face, a.forward - b.forward + forward, a.down - b.down + down);
    out[label] = { ...joint, x: joint.x + move.x, y: joint.y + move.y };
  }
  return out;
}

/** One set of joints per frame of a motion */
export function motionJoints(skeleton: Skeleton, motion: SkeletonAnimation, rest: Joints, camera: Camera, frames = motion.frames): Joints[] {
  return Array.from({ length: frames }, (_, i) =>
    posedJoints(skeleton, rest, camera, poseAt(skeleton, motion, frameProgress(i, frames, motion.mode)), { groundLock: motion.groundLock })
  );
}

/** How far the centre of the joints' outline moves across frames, in px */
export function swayOf(poses: Joints[]): number {
  const centres = poses.map(pose => {
    const xs = Object.values(pose).map(j => j.x);
    return (Math.min(...xs) + Math.max(...xs)) / 2;
  });
  return Math.max(...centres) - Math.min(...centres);
}

// -----------------------------------------------------------------------------
// Rest poses
// -----------------------------------------------------------------------------

/**
 * Fill in what a keypoint model can't see: a figure seen from behind has no
 * nose or eyes, but a provider wants every joint. Only head joints can be
 * guessed; anything else comes back in `missing`.
 */
export function completeJoints(found: Joints): { joints: Joints; filled: string[]; missing: string[] } {
  const joints: Joints = { ...found };
  const filled: string[] = [];
  const head = HEAD_JOINTS.filter(j => joints[j]);
  const neck = joints.NECK;
  const hips = [joints['LEFT HIP'], joints['RIGHT HIP']].filter(Boolean);
  const fallback =
    head.length
      ? mean(head.map(j => joints[j]))
      : neck && hips.length
        ? { x: neck.x, y: neck.y - 0.3 * Math.hypot(neck.x - mean(hips).x, neck.y - mean(hips).y) }
        : undefined;
  for (const j of HEAD_JOINTS) {
    if (joints[j] || !fallback) continue;
    joints[j] = { ...fallback };
    filled.push(j);
  }
  return { joints, filled, missing: JOINTS.filter(j => !joints[j]) };
}

/**
 * A rough rest pose from a sprite's bounds and a typical body, for when nothing
 * better is available: a starting point for human_pose, or a preview.
 */
export function fitRest(box: BBox, direction: string, pitch: number): Joints {
  const height = box.bottom - box.top + 1;
  const width = box.right - box.left + 1;
  const centre = (box.left + box.right + 1) / 2;
  const face = facingOf(direction);
  // the character's left, seen from above: facing the camera, it is on the right of the screen
  const left = { x: face.y, y: -face.x };
  const sin = Math.sin(radians(pitch));
  const at = (share: number, side = 0, ahead = 0): RigJoint => ({
    x: Math.round((centre + side * left.x + ahead * face.x) * 10) / 10,
    y: Math.round((box.top + share * height + side * left.y * sin + ahead * face.y * sin) * 10) / 10,
  });
  const shoulder = Math.min(width * 0.45, height * 0.14);
  const hip = shoulder * 0.6;
  const limbs = (name: 'LEFT' | 'RIGHT', sign: number): Joints => ({
    [`${name} SHOULDER`]: at(0.22, sign * shoulder),
    [`${name} ELBOW`]: at(0.37, sign * shoulder * 1.05),
    [`${name} ARM`]: at(0.5, sign * shoulder * 1.05),
    [`${name} HIP`]: at(0.52, sign * hip),
    [`${name} KNEE`]: at(0.75, sign * hip),
    [`${name} LEG`]: at(0.96, sign * hip),
    [`${name} EYE`]: at(0.085, sign * height * 0.03, height * 0.03),
    [`${name} EAR`]: at(0.09, sign * height * 0.06),
  });
  return { NOSE: at(0.1, 0, height * 0.04), NECK: at(0.19), ...limbs('LEFT', 1), ...limbs('RIGHT', -1) };
}

// -----------------------------------------------------------------------------
// The built-in skeleton and motion templates
// -----------------------------------------------------------------------------

/** Bones matching PixelLab's joints. Left and right are the character's own. */
export function humanoid(id: string): Skeleton {
  const pair = (side: 'l' | 'r', name: 'LEFT' | 'RIGHT') => ({
    [`${name} SHOULDER`]: `upperarm_${side}@start`,
    [`${name} ELBOW`]: `upperarm_${side}@end`,
    [`${name} ARM`]: `forearm_${side}@end`,
    [`${name} HIP`]: `thigh_${side}@start`,
    [`${name} KNEE`]: `thigh_${side}@end`,
    [`${name} LEG`]: `shin_${side}@end`,
    [`${name} EYE`]: 'head@end',
    [`${name} EAR`]: 'head@end',
  });
  return Skeleton.parse({
    id,
    bones: [
      { name: 'root', angle: 0, length: 0 },
      { name: 'torso', parent: 'root', angle: -90, length: 14 },
      { name: 'head', parent: 'torso', angle: 0, length: 6 },
      ...(['l', 'r'] as const).flatMap(s => [
        { name: `upperarm_${s}`, parent: 'torso', angle: 180, length: 7 },
        { name: `forearm_${s}`, parent: `upperarm_${s}`, angle: 0, length: 7 },
        { name: `thigh_${s}`, parent: 'root', angle: 90, length: 9 },
        { name: `shin_${s}`, parent: `thigh_${s}`, angle: 0, length: 9 },
      ]),
    ],
    feet: ['shin_l', 'shin_r'],
    keypointMap: { pixellab: { NOSE: 'head@end', NECK: 'torso@end', ...pair('l', 'LEFT'), ...pair('r', 'RIGHT') } },
  });
}

/** Evenly spaced stops that loop back to the first */
function loop(values: number[], easing?: Easing): BoneTrack {
  const n = values.length;
  const stops = values.map((value, i) => ({ progress: i / n, value }));
  return { stops: [...stops, { progress: 1, value: values[0] }], interpolationFunction: easing };
}

const shift = <T,>(values: T[], by: number) => values.map((_, i) => values[(i + by) % values.length]);
const round = (v: number) => Math.round(v * 10) / 10;

/**
 * Track values for one leg and the arm on the same side, per phase of a cycle.
 * `leg`: [thigh degrees forward of straight down, knee flexion]. `arm`: [swing
 * forward, elbow flexion]. The right side runs half a cycle behind.
 */
function gait(leg: [number, number][], arm: [number, number][]): Record<string, BoneTrack> {
  const half = leg.length / 2;
  const side = (s: 'l' | 'r', by: number) => ({
    [`thigh_${s}`]: loop(shift(leg, by).map(([forward]) => 90 - forward)),
    [`shin_${s}`]: loop(shift(leg, by).map(([, knee]) => knee)),
    // the torso points up, so 180 hangs the arm down it; a forward swing turns it back towards the head
    [`upperarm_${s}`]: loop(shift(arm, by).map(([swing]) => 180 - swing)),
    [`forearm_${s}`]: loop(shift(arm, by).map(([, elbow]) => -elbow)),
  });
  return { ...side('l', 0), ...side('r', half) };
}

function cycleArm(frames: number, swing: number, elbow: [number, number]): [number, number][] {
  return Array.from({ length: frames }, (_, i) => {
    const forward = -Math.cos((i / frames) * Math.PI * 2);
    return [round(swing * forward), round(elbow[0] + (elbow[1] - elbow[0]) * (forward + 1) * 0.5)];
  });
}

export const MOTION_TEMPLATES = {
  /** Eight-frame walk. Frames 0 and 4 are the contacts: heel down on the left, then on the right. */
  'walk-8': (): SkeletonAnimation =>
    ({
      duration: 0.8,
      frames: 8,
      mode: 'repeat',
      contacts: [0, 4],
      groundLock: true,
      tracks: {
        ...gait(
          // spaced for even limb travel: PixelLab leaves steps much smaller than the rest undrawn, which holds a frame
          [[25, 5], [14, 16], [0, 5], [-12, 5], [-22, 15], [-16, 42], [2, 60], [16, 42]],
          cycleArm(8, 18, [8, 24])
        ),
        torso: loop([-87]),
      },
    }),
  /** Six-frame run with both feet off the ground on frames 2 and 5. */
  'run-6': (): SkeletonAnimation =>
    ({
      duration: 0.5,
      frames: 6,
      mode: 'repeat',
      contacts: [0, 3],
      groundLock: true,
      tracks: {
        ...gait([[30, 15], [10, 30], [-20, 15], [-30, 40], [5, 95], [35, 60]], cycleArm(6, 32, [55, 90])),
        torso: loop([-82]),
        'root.y': loop([0, 0.03, -0.07, 0, 0.03, -0.07]),
      },
    }),
  /** Standing and breathing: the knees give a little and the arms settle. */
  idle: (): SkeletonAnimation =>
    ({
      duration: 1.4,
      frames: 4,
      mode: 'repeat',
      groundLock: true,
      tracks: {
        thigh_l: loop([90, 85], 'ease-in-out-sine'),
        thigh_r: loop([90, 85], 'ease-in-out-sine'),
        shin_l: loop([0, 10], 'ease-in-out-sine'),
        shin_r: loop([0, 10], 'ease-in-out-sine'),
        upperarm_l: loop([180, 177], 'ease-in-out-sine'),
        upperarm_r: loop([180, 177], 'ease-in-out-sine'),
      },
    }),
} as const;

export type MotionTemplate = keyof typeof MOTION_TEMPLATES;
export const MOTION_TEMPLATE_NAMES = Object.keys(MOTION_TEMPLATES) as MotionTemplate[];

/** The animation name a template is stored under: walk-8 → walk */
export const templateAnimation = (t: MotionTemplate | QuadrupedTemplate) => t.replace(/^quad-/, '').replace(/-\d+$/, '');

// -----------------------------------------------------------------------------
// Quadrupeds for the 2D route (Phase 18 step 10)
// -----------------------------------------------------------------------------

/** The quadruped skeleton's joints: PixelLab's custom-rig names, by side (the character's own) */
export const QUADRUPED_JOINTS = [
  'HIPS',
  'WITHERS',
  'HEAD',
  'NOSE',
  'TAIL TIP',
  ...(['LEFT', 'RIGHT'] as const).flatMap(s => [`FRONT ${s} SHOULDER`, `FRONT ${s} KNEE`, `FRONT ${s} PAW`, `HIND ${s} HIP`, `HIND ${s} KNEE`, `HIND ${s} PAW`]),
];

/** The labels a skeleton's rest poses and keypoints carry: PixelLab's 18 for a humanoid, its own rig's otherwise */
export function jointLabels(skeleton: Skeleton): string[] {
  const map = skeleton.keypointMap.pixellab ?? {};
  if (skeleton.body !== 'quadruped' && JOINTS.every(j => j in map)) return [...JOINTS];
  return Object.keys(map);
}

export const isCustomRig = (skeleton: Skeleton) => skeleton.body === 'quadruped' || !JOINTS.every(j => j in (skeleton.keypointMap.pixellab ?? {}));

/**
 * A four-legged body in the side view of one facing +x: the spine runs
 * forward from the hips to the withers, the neck and head rise from there,
 * the tail goes back from the hips, and each leg hangs in two parts (upper
 * and lower; the paw is the lower part's end). Left and right are its own.
 */
export function quadruped(id: string): Skeleton {
  const legs = (end: 'f' | 'h', parent: string) =>
    (['l', 'r'] as const).flatMap(s => [
      { name: `upper_${end}${s}`, parent, angle: parent === 'spine' ? 90 : 90, length: 8 },
      { name: `lower_${end}${s}`, parent: `upper_${end}${s}`, angle: 0, length: 8 },
    ]);
  const side = (s: 'l' | 'r', name: 'LEFT' | 'RIGHT') => ({
    [`FRONT ${name} SHOULDER`]: `upper_f${s}@start`,
    [`FRONT ${name} KNEE`]: `upper_f${s}@end`,
    [`FRONT ${name} PAW`]: `lower_f${s}@end`,
    [`HIND ${name} HIP`]: `upper_h${s}@start`,
    [`HIND ${name} KNEE`]: `upper_h${s}@end`,
    [`HIND ${name} PAW`]: `lower_h${s}@end`,
  });
  return Skeleton.parse({
    id,
    body: 'quadruped',
    template: 'dog',
    bones: [
      { name: 'root', angle: 0, length: 0 },
      { name: 'spine', parent: 'root', angle: 0, length: 16 },
      { name: 'neck', parent: 'spine', angle: -50, length: 7 },
      { name: 'head', parent: 'neck', angle: 60, length: 6 },
      { name: 'tail', parent: 'root', angle: 200, length: 8 },
      ...legs('f', 'spine'),
      ...legs('h', 'root'),
    ],
    feet: ['lower_fl', 'lower_fr', 'lower_hl', 'lower_hr'],
    keypointMap: { pixellab: { HIPS: 'spine@start', WITHERS: 'spine@end', HEAD: 'neck@end', NOSE: 'head@end', 'TAIL TIP': 'tail@end', ...side('l', 'LEFT'), ...side('r', 'RIGHT') } },
  });
}

/**
 * Track values for four legs: each leg's [forward of straight down, knee bend]
 * per phase, and when in the cycle each leg starts (a share of it: a walk's
 * legs go a quarter apart, a trot's diagonal pairs together).
 */
function quadGait(leg: [number, number][], starts: Record<'fl' | 'fr' | 'hl' | 'hr', number>): Record<string, BoneTrack> {
  const n = leg.length;
  const out: Record<string, BoneTrack> = {};
  for (const [which, at] of Object.entries(starts)) {
    const values = shift(leg, Math.round(at * n) % n);
    // a front leg hangs from the spine (0° continues it), a hind one from the root: both point down at 90
    out[`upper_${which}`] = loop(values.map(([forward]) => 90 - forward));
    out[`lower_${which}`] = loop(values.map(([, knee]) => knee));
  }
  return out;
}

export const QUADRUPED_TEMPLATES = {
  /** A four-beat walk: left hind, left fore, right hind, right fore, a quarter of the cycle apart. */
  'quad-walk-8': (): SkeletonAnimation =>
    ({
      duration: 1,
      frames: 8,
      mode: 'repeat',
      groundLock: true,
      tracks: {
        ...quadGait([[22, 0], [11, 0], [0, 0], [-11, 0], [-22, 6], [-12, 45], [8, 50], [20, 15]], { hl: 0, fl: 0.25, hr: 0.5, fr: 0.75 }),
        tail: loop([200, 196, 200, 204], 'ease-in-out-sine'),
        neck: loop([-50, -48], 'ease-in-out-sine'),
      },
    }),
  /** A trot: diagonal pairs together (left hind with right fore), the back rising between. */
  'quad-trot-6': (): SkeletonAnimation =>
    ({
      duration: 0.6,
      frames: 6,
      mode: 'repeat',
      groundLock: true,
      tracks: {
        ...quadGait([[20, 0], [0, 0], [-20, 6], [-10, 55], [12, 50], [22, 10]], { hl: 0, fr: 0, hr: 0.5, fl: 0.5 }),
        tail: loop([205, 195]),
        'root.y': loop([0, -0.04, 0, 0, -0.04, 0]),
      },
    }),
  /** Standing: the tail wags and the head nods a little. */
  'quad-idle': (): SkeletonAnimation =>
    ({
      duration: 1.6,
      frames: 4,
      mode: 'repeat',
      groundLock: true,
      tracks: {
        tail: loop([200, 188, 200, 212], 'ease-in-out-sine'),
        neck: loop([-50, -44], 'ease-in-out-sine'),
        head: loop([60, 66], 'ease-in-out-sine'),
      },
    }),
} as const;

export type QuadrupedTemplate = keyof typeof QUADRUPED_TEMPLATES;
export const QUADRUPED_TEMPLATE_NAMES = Object.keys(QUADRUPED_TEMPLATES) as QuadrupedTemplate[];

/** Which side of a body faces the camera in a direction: its right when it faces east, its left facing west, neither head-on */
export function nearSide(direction: string): 'LEFT' | 'RIGHT' | undefined {
  const face = facingOf(direction);
  // the character's right, on screen (y down, towards the camera): the facing turned clockwise
  const right = { x: -face.y, y: face.x };
  return right.y > 0.3 ? 'RIGHT' : right.y < -0.3 ? 'LEFT' : undefined;
}

const sideOf = (label: string): 'LEFT' | 'RIGHT' | undefined => (/\bLEFT\b/.test(label) ? 'LEFT' : /\bRIGHT\b/.test(label) ? 'RIGHT' : undefined);

/** A typical four-legged body fitted inside the sprite's bounds, as fitRest does for a humanoid (free, rough) */
export function fitRestQuadruped(box: BBox, direction: string, pitch: number): Joints {
  const height = box.bottom - box.top + 1;
  const width = box.right - box.left + 1;
  const centre = (box.left + box.right + 1) / 2;
  const face = facingOf(direction);
  const left = { x: face.y, y: -face.x };
  const sin = Math.sin(radians(pitch));
  // the body's length along its facing, as seen: side-on it fills the width, head-on it stands in the height
  const seen = Math.hypot(face.x, face.y * sin);
  const length = Math.max(4, Math.min((width * 0.82) / Math.max(seen, 0.25), height * 1.6));
  const half = Math.min(width, height) * 0.12;
  const near = nearSide(direction);
  const at = (share: number, ahead: number, side = 0, label = ''): RigJoint => {
    const s = sideOf(label);
    return {
      x: Math.round((centre + ahead * length * face.x + side * left.x) * 10) / 10,
      y: Math.round((box.top + share * height + (ahead * length * face.y + side * left.y) * sin) * 10) / 10,
      z: !s || !near ? 1 : s === near ? 2 : 0,
    };
  };
  const out: Joints = {
    HIPS: at(0.36, -0.32),
    WITHERS: at(0.32, 0.28),
    HEAD: at(0.14, 0.42),
    NOSE: at(0.2, 0.56),
    'TAIL TIP': at(0.18, -0.58),
  };
  for (const [s, sign] of [['LEFT', 1], ['RIGHT', -1]] as const) {
    out[`FRONT ${s} SHOULDER`] = at(0.4, 0.28, sign * half, s);
    out[`FRONT ${s} KNEE`] = at(0.7, 0.28, sign * half, s);
    out[`FRONT ${s} PAW`] = at(0.97, 0.28, sign * half, s);
    out[`HIND ${s} HIP`] = at(0.4, -0.32, sign * half, s);
    out[`HIND ${s} KNEE`] = at(0.7, -0.34, sign * half, s);
    out[`HIND ${s} PAW`] = at(0.97, -0.32, sign * half, s);
  }
  return out;
}

export type PixelLabRigJoint = { name: string; parent: string | null; side: 'near' | 'mid' | 'far'; estimate: null };

/**
 * A custom skeleton as PixelLab's rig for one direction: each label's parent
 * is the label nearest up its bone chain (its bone's start, else up through
 * its parents), one root, parents first; near and far by which side faces
 * the camera.
 */
export function pixellabRig(skeleton: Skeleton, direction: string): PixelLabRigJoint[] {
  const map = jointMap(skeleton);
  const labels = jointLabels(skeleton);
  const at = new Map<string, string>();
  for (const [label, ref] of map) at.set(`${ref.bone}@${ref.end}`, label);
  const parentBone = new Map(skeleton.bones.map(b => [b.name, b.parent]));
  const up = (bone: string, end: 'start' | 'end'): string | null => {
    let b: string | null | undefined = bone;
    let e = end;
    for (;;) {
      if (e === 'end') {
        const found = at.get(`${b}@start`);
        if (found) return found;
      }
      b = parentBone.get(b!) ?? null;
      if (!b) return null;
      const found = at.get(`${b}@end`);
      if (found) return found;
      e = 'end';
    }
  };
  const parents = new Map(labels.map(l => [l, up(map.get(l)!.bone, map.get(l)!.end)]));
  const roots = labels.filter(l => !parents.get(l));
  for (const extra of roots.slice(1)) parents.set(extra, roots[0]);
  const near = nearSide(direction);
  const sideFor = (label: string): PixelLabRigJoint['side'] => {
    const s = sideOf(label);
    return !s || !near ? 'mid' : s === near ? 'near' : 'far';
  };
  // parents first
  const ordered: string[] = [];
  const visit = (l: string) => {
    if (ordered.includes(l)) return;
    const p = parents.get(l);
    if (p) visit(p);
    ordered.push(l);
  };
  labels.forEach(visit);
  return ordered.map(name => ({ name, parent: parents.get(name) ?? null, side: sideFor(name), estimate: null }));
}
