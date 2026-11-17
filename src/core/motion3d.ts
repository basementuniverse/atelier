import type { Project } from './project.js';
import type { AssetRecord, Body, Motion, RestPose } from './schema.js';
import { yawOf } from './directions.js';
import { plantedAt, poseAtFrame, spriteFrameTime } from './motions.js';
import type { Joints } from './skeleton.js';
import { STAND, defaultBody, fk, keypoints3d, type Body as RenderBody } from '../../web/render/humanoid.js';
import { transformPoint, viewRotation } from '../../web/render/camera.js';
import { scale3 } from '../../web/render/quat.js';

/**
 * 3D motions on a character (SPEC §12 Phase 8 steps 5–6): its body in 3D,
 * forward kinematics with a motion's rotations, the ground lock, then the
 * game's camera (core/view.ts) at each direction's yaw, giving PixelLab's 18
 * keypoints. As in Phase 3, a joint is its drawn rest position plus the
 * projected move from standing, so the character keeps its own rest pose.
 */

// -----------------------------------------------------------------------------
// Bodies
// -----------------------------------------------------------------------------

const mid = (a: { x: number; y: number }, b: { x: number; y: number }) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
const dist = (a: { x: number; y: number }, b: { x: number; y: number }, squash: number) => Math.hypot(b.x - a.x, (b.y - a.y) / squash);

/**
 * A body measured from the rest poses (free): limb lengths from every drawn
 * direction (the longest, since a limb seen end-on only looks shorter, with
 * heights undone for the pitch), shoulder and hip widths from the most
 * frontal one. The rest comes from the typical body at the same hip height.
 */
export function bodyFromRest(rests: Record<string, RestPose>, pitch: number): Body {
  const entries = Object.entries(rests).filter(([, r]) => Object.keys(r.joints).length);
  if (!entries.length) throw new Error('No rest poses to measure a body from. Run skeleton_estimate (or human_pose) first.');
  const squash = Math.max(0.2, Math.cos((pitch * Math.PI) / 180));
  const longest = (a: string, b: string) => Math.max(0, ...entries.map(([, r]) => (r.joints[a] && r.joints[b] ? dist(r.joints[a], r.joints[b], squash) : 0)));
  const pair = (name: string, a: string, b: string) => Math.max(longest(`LEFT ${a}`, `LEFT ${b}`), longest(`RIGHT ${a}`, `RIGHT ${b}`));
  const thigh = pair('thigh', 'HIP', 'KNEE');
  const shin = pair('shin', 'KNEE', 'LEG');
  const upperArm = pair('upper arm', 'SHOULDER', 'ELBOW');
  const forearm = pair('forearm', 'ELBOW', 'ARM');
  const torso = Math.max(
    0,
    ...entries.map(([, r]) => (r.joints['LEFT HIP'] && r.joints['RIGHT HIP'] && r.joints.NECK ? dist(mid(r.joints['LEFT HIP'], r.joints['RIGHT HIP']), r.joints.NECK, squash) : 0))
  );
  // widths, from the direction that faces the camera most squarely
  const frontal = [...entries].sort(([a], [b]) => Math.abs(Math.cos(((yawOf(b) ?? 0) * Math.PI) / 180)) - Math.abs(Math.cos(((yawOf(a) ?? 0) * Math.PI) / 180)))[0];
  const facing = Math.max(0.3, Math.abs(Math.cos(((yawOf(frontal[0]) ?? 0) * Math.PI) / 180)));
  const j = frontal[1].joints;
  const width = (a: string, b: string) => (j[a] && j[b] ? Math.abs(j[a].x - j[b].x) / facing : 0);
  const shoulders = width('LEFT SHOULDER', 'RIGHT SHOULDER');
  const hipsWide = width('LEFT HIP', 'RIGHT HIP');
  const headTop = Math.max(0, ...entries.map(([, r]) => (r.joints.NECK && r.joints.NOSE ? dist(r.joints.NECK, r.joints.NOSE, squash) : 0)));

  const H = thigh + shin > 0 ? (thigh + shin) / 0.89 : torso > 0 ? torso / 0.51 : 0;
  if (!(H > 0)) throw new Error('The rest poses have no legs or torso to measure.');
  const body = defaultBody(H) as RenderBody;
  const o = body.offsets;
  const set = (bone: string, v: [number, number, number]) => {
    o[bone] = v;
    const other = bone.startsWith('left') ? `right${bone.slice(4)}` : undefined;
    if (other) o[other] = [-v[0], v[1], v[2]];
  };
  if (hipsWide > 0) set('leftUpperLeg', [hipsWide / 2, o.leftUpperLeg[1], 0]);
  if (thigh > 0) set('leftLowerLeg', [0, -thigh, 0]);
  if (shin > 0) set('leftFoot', [0, -shin, 0]);
  if (torso > 0) {
    // hips to neck is spine + chest + upperChest + neck in the typical body
    const k = torso / (0.51 * H);
    for (const b of ['spine', 'chest', 'upperChest', 'neck']) o[b] = scale3(o[b], k) as [number, number, number];
    set('leftShoulder', [o.leftShoulder[0], o.leftShoulder[1] * k, 0]);
  }
  if (shoulders > 0) set('leftUpperArm', [Math.max(0.02 * H, shoulders / 2 - o.leftShoulder[0]), 0, 0]);
  if (upperArm > 0) set('leftLowerArm', [upperArm, 0, 0]);
  if (forearm > 0) set('leftHand', [forearm, 0, 0]);
  if (headTop > 0) {
    // the nose sits about 0.35 of the head up from the skull's base, which is 0.08 hip heights above the neck
    const head = Math.max(0.1 * H, (headTop - o.head[1]) / 0.35);
    body.tips.head = [0, head, 0];
  }
  const r2 = (v: number[]) => v.map(x => Math.round(x * 100) / 100) as [number, number, number];
  return {
    source: 'rest',
    hipHeight: Math.round(H * 100) / 100,
    offsets: Object.fromEntries(Object.entries(o).map(([k, v]) => [k, r2(v)])),
    tips: Object.fromEntries(Object.entries(body.tips).map(([k, v]) => [k, r2(v)])),
    from: entries.map(([d]) => d),
  };
}

/** A typical body of a height in px, for motions shown before any character has a rest pose */
export function standInBody(heightPx: number): Body {
  const H = heightPx / 1.81;
  const b = defaultBody(H);
  return { source: 'default', hipHeight: H, offsets: b.offsets as Body['offsets'], tips: b.tips as Body['tips'], from: [] };
}

/** The character's body: the one on its rig, else measured from its rest poses now (not saved) */
export function bodyOf(project: Project, asset: AssetRecord, pitch: number): Body {
  if (asset.rig?.body) return asset.rig.body;
  return bodyFromRest(asset.rig?.rest ?? {}, pitch);
}

const renderBody = (body: Body): RenderBody => ({ offsets: body.offsets, tips: body.tips });

// -----------------------------------------------------------------------------
// Projection
// -----------------------------------------------------------------------------

export type Camera3d = { pitch: number; direction: string };

type Planted = ('leftFoot' | 'rightFoot')[];

/**
 * The hips' height for a frame: a converted side-view motion as §6.6 does it;
 * otherwise the planted foot (the one nearest its own
 * standing height, if both) held at its standing height, as §6.6's ground lock
 * does. In the air, the motion's own rise from the nearest planted frame.
 * Without contacts, every frame is locked to its nearest foot.
 */
function hipsHeight(body: RenderBody, motion: Motion, frame: number, groundLock: boolean): { y: number; x: number; z: number } {
  const H = body.offsets.hips[1];
  const pose = poseAtFrame(motion, frame);
  const t = pose.translation;
  if (!groundLock) return { x: t[0] * H, y: t[1] * H, z: t[2] * H };
  const stand = fk(body, STAND);
  const lock = (f: number, feet: Planted | undefined) => {
    const p = poseAtFrame(motion, f);
    const at = fk(body, p.rotations, [p.translation[0] * H, H, p.translation[2] * H]);
    const rise = (['leftFoot', 'rightFoot'] as const).filter(foot => !feet || feet.includes(foot)).map(foot => at.pos[foot][1] - stand.pos[foot][1]);
    return H - Math.min(...rise);
  };
  // a side-view motion made 3D keeps §6.6's rule: the nearest foot locked, then root.y (its rise) on top
  if (motion.source.kind === 'skeleton') return { x: t[0] * H, y: lock(frame, undefined) + (t[1] - 1) * H, z: t[2] * H };
  const hasContacts = motion.contacts.leftFoot.length + motion.contacts.rightFoot.length > 0;
  if (!hasContacts) return { x: t[0] * H, y: lock(frame, undefined), z: t[2] * H };
  const planted = plantedAt(motion, frame);
  if (planted.length) return { x: t[0] * H, y: lock(frame, planted), z: t[2] * H };
  // airborne: rise with the motion from the nearest planted frame
  let ref = -1;
  for (let d = 1; d < motion.frames && ref < 0; d++) {
    for (const f of [frame - d, frame + d]) {
      const g = motion.loop ? ((Math.round(f) % motion.frames) + motion.frames) % motion.frames : Math.round(f);
      if (g >= 0 && g < motion.frames && plantedAt(motion, g).length) {
        ref = g;
        break;
      }
    }
  }
  if (ref < 0) return { x: t[0] * H, y: lock(frame, undefined), z: t[2] * H };
  const refY = lock(ref, plantedAt(motion, ref));
  return { x: t[0] * H, y: refY + (t[1] - motion.root.translation[ref][1]) * H, z: t[2] * H };
}

/** The joints at one (fractional) frame of a motion; see motionJoints3d */
export function jointsAtFrame(body: Body, motion: Motion, rest: Joints, camera: Camera3d, frame: number, opts: { groundLock?: boolean } = {}): Joints {
  const b = renderBody(body);
  const R = viewRotation(camera.pitch, yawOf(camera.direction) ?? 0);
  const project = (v: number[]) => {
    const [x, y, z] = transformPoint(R, v);
    return { x, y: -y, z };
  };
  const stand = keypoints3d(b, fk(b, STAND));
  const unit = Math.max(1, Math.abs(b.offsets.leftUpperArm[0] + b.offsets.leftShoulder[0]) / 2);
  const pose = poseAtFrame(motion, frame);
  const hips = hipsHeight(b, motion, frame, opts.groundLock ?? true);
  const k = keypoints3d(b, fk(b, pose.rotations, [hips.x, hips.y, hips.z]));
  const screen = Object.fromEntries(Object.entries(k).map(([label, v]) => [label, project(v)]));
  const nearest = Math.max(...Object.values(screen).map(p => p.z));
  const joints: Joints = {};
  for (const [label, r] of Object.entries(rest)) {
    const p = screen[label];
    const s0 = stand[label];
    if (!p || !s0) {
      joints[label] = r;
      continue;
    }
    const s = project(s0);
    joints[label] = { x: r.x + p.x - s.x, y: r.y + p.y - s.y, z: Math.round((p.z - nearest) / unit) };
  }
  return joints;
}

/**
 * One set of joints per sprite frame of a 3D motion, for a character's rest
 * pose in one direction. `z` is the draw order PixelLab takes (0 nearest,
 * more negative further), in quarters of the shoulders' width.
 */
export function motionJoints3d(body: Body, motion: Motion, rest: Joints, camera: Camera3d, frames: number, opts: { groundLock?: boolean } = {}): Joints[] {
  return Array.from({ length: frames }, (_, i) => jointsAtFrame(body, motion, rest, camera, spriteFrameTime(motion, i, frames), opts));
}

/** The camera-space positions of the 18 keypoints on the plain body, per frame: for the Motions page's skeleton view */
export function motionKeypoints(body: Body, motion: Motion, camera: Camera3d, frames: number): Record<string, { x: number; y: number; z: number }>[] {
  const b = renderBody(body);
  const R = viewRotation(camera.pitch, yawOf(camera.direction) ?? 0);
  return Array.from({ length: frames }, (_, i) => {
    const frame = spriteFrameTime(motion, i, frames);
    const pose = poseAtFrame(motion, frame);
    const hips = hipsHeight(b, motion, frame, true);
    const k = keypoints3d(b, fk(b, pose.rotations, [hips.x, hips.y, hips.z]));
    return Object.fromEntries(Object.entries(k).map(([label, v]) => {
      const [x, y, z] = transformPoint(R, v);
      return [label, { x, y: -y, z }];
    }));
  });
}
