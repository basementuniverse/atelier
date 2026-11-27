import type { Project } from './project.js';
import { CutoutConfig, type AssetRecord, type RestPose, type Skeleton, type SkeletonAnimation } from './schema.js';
import { directionsToGenerate } from './directions.js';
import { convexHull } from './effects.js';
import { cameraPitch, resolveMotion, resolveSkeleton, stillOf, type ResolvedMotion } from './rig.js';
import { hasMotion } from './motions.js';
import { boneEnds, facingOf, poseAt, posedJoints, type BoneEnds, type Camera, type Joints, type Point } from './skeleton.js';
import { alphaBBox, blank, decode, encode, flipAroundColumn, type Rgba } from '../image/raw.js';
import { readFrameRef } from './references.js';
import fs from 'node:fs';
import { contactSheet, type ContactRow } from '../image/sheet.js';

/**
 * Cut-out animation: a character's still cut into parts on its bones, and a
 * motion baked for each direction as plain MultiAnimation options, so a game
 * needs no kinematics or projection to play it.
 *
 * - Each visible pixel goes to one part. Limbs nearer than the torso take what
 *   lies within their own width of the bone, the torso takes the hull of its
 *   shoulders and hips, and anything left goes to the nearest bone.
 * - A part keeps the pixels around its joints (`overlap`), so a bent limb leaves
 *   no gap, and paints in what nearer parts hid, so a swinging limb leaves no hole.
 * - Parts are drawn from the rest pose: at rest, they compose back into the still.
 * - A bone's move is its start, its angle, and how far it stretches along itself.
 *   The last is what makes this work outside the side view: a leg swinging at
 *   the camera shortens on screen, which a rotation alone can't show.
 */

export type Layout = { bone: string; order: number; ends: BoneEnds; radius: number };

export type Part = Layout & {
  image: Rgba;
  /** its normal map, cut as the image was (Phase 19) */
  normals?: Rgba;
  /** a held item (Phase 19): drawn at a point on this bone, turning with it but never stretched */
  held?: { bone: string; along: number };
  /** the image's top-left on the canvas */
  left: number;
  top: number;
  pixels: number;
  /** hidden in the still, so drawn with the limb on the other side */
  borrowed?: string;
};

const length = (a: Point, b: Point) => Math.hypot(b.x - a.x, b.y - a.y);
const angleOf = (a: Point, b: Point) => Math.atan2(b.y - a.y, b.x - a.x);

/** How far a point is from a segment, and where along it (0 at a, 1 at b, past them beyond the ends) */
function toSegment(p: Point, a: Point, b: Point): { distance: number; along: number } {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const squared = dx * dx + dy * dy;
  const along = squared ? ((p.x - a.x) * dx + (p.y - a.y) * dy) / squared : 0;
  const t = Math.min(1, Math.max(0, along));
  return { distance: Math.hypot(p.x - (a.x + dx * t), p.y - (a.y + dy * t)), along };
}

/** 0 inside a hull, else the distance to its outline */
function toHull(p: Point, hull: Point[]): number {
  let inside = hull.length > 2;
  let best = Infinity;
  for (let i = 0; i < hull.length; i++) {
    const [a, b] = [hull[i], hull[(i + 1) % hull.length]];
    best = Math.min(best, toSegment(p, a, b).distance);
    if ((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x) < 0) inside = false;
  }
  return inside ? 0 : best;
}

type Side = 'LEFT' | 'RIGHT' | undefined;

function sideOf(skeleton: Skeleton, bone: string): Side {
  const labels = Object.entries(skeleton.keypointMap.pixellab ?? {}).filter(([, ref]) => ref.startsWith(`${bone}@`));
  // the head's eyes and ears come in pairs, so a bone only has a side if all its joints share one
  const sides = new Set(labels.map(([label]) => (label.startsWith('LEFT') ? 'LEFT' : label.startsWith('RIGHT') ? 'RIGHT' : undefined)));
  return sides.size === 1 ? ([...sides][0] as Side) : undefined;
}

/** The trunk: the unsided bone most others hang from */
function spineOf(skeleton: Skeleton, ends: Record<string, BoneEnds>): string | undefined {
  const childrenOf = (name: string) => skeleton.bones.filter(b => b.parent === name).length;
  return skeleton.bones.filter(b => ends[b.name] && length(ends[b.name].start, ends[b.name].end) > 0 && !sideOf(skeleton, b.name)).sort((a, b) => childrenOf(b.name) - childrenOf(a.name))[0]?.name;
}

/** The provider's draw order for a bone's joints: lower is nearer the camera (seen live: left at -4 facing west, right at 0) */
function depthOf(skeleton: Skeleton, joints: Joints, bone: string): number | undefined {
  const zs = Object.entries(skeleton.keypointMap.pixellab ?? {})
    .filter(([label, ref]) => ref.startsWith(`${bone}@`) && joints[label]?.z !== undefined)
    .map(([label]) => joints[label].z!);
  return zs.length ? zs.reduce((t, z) => t + z, 0) / zs.length : undefined;
}

/** -1 behind the body, 1 in front of it, 0 beside it: from the draw order, else from the way the character faces */
function nearness(skeleton: Skeleton, joints: Joints, bone: string, direction: string, centre: number | undefined): number {
  const side = sideOf(skeleton, bone);
  if (!side) return 0;
  // the character's left, on the ground: towards the camera when it faces west
  const towardsCamera = -facingOf(direction).x * (side === 'LEFT' ? 1 : -1);
  // facing the camera or away, both sides are level, whatever small difference the provider's order shows
  if (Math.abs(towardsCamera) <= 0.3) return 0;
  const z = depthOf(skeleton, joints, bone);
  if (z !== undefined && centre !== undefined) return z < centre - 0.5 ? 1 : z > centre + 0.5 ? -1 : 0;
  return Math.sign(towardsCamera);
}

/** Bones in draw order, back to front */
export function layoutBones(skeleton: Skeleton, joints: Joints, direction: string): Layout[] {
  const ends = boneEnds(skeleton, joints);
  const spine = spineOf(skeleton, ends);
  const parent = new Map(skeleton.bones.map(b => [b.name, b.parent]));
  const onSpine = (bone: string) => {
    for (let at: string | null | undefined = bone; at; at = parent.get(at)) if (at === spine) return true;
    return false;
  };
  const chain = (bone: string) => {
    let n = 0;
    for (let at = parent.get(bone); at; at = parent.get(at)) n++;
    return n;
  };
  const sided = skeleton.bones.map(b => depthOf(skeleton, joints, b.name)).filter((z, i): z is number => z !== undefined && !!sideOf(skeleton, skeleton.bones[i].name));
  const centre = sided.length ? sided.reduce((t, z) => t + z, 0) / sided.length : undefined;
  const height = Math.max(...Object.values(joints).map(j => j.y)) - Math.min(...Object.values(joints).map(j => j.y));

  const out: Layout[] = [];
  for (const b of skeleton.bones) {
    const bone = ends[b.name];
    if (!bone || length(bone.start, bone.end) === 0) continue;
    const near = nearness(skeleton, joints, b.name, direction, centre);
    const arm = onSpine(b.name);
    const size = length(bone.start, bone.end);
    let order: number;
    if (b.name === spine) order = 0;
    else if (!sideOf(skeleton, b.name)) order = 4;
    else if (near > 0) order = arm ? 3 : 2;
    else if (near < 0) order = arm ? -2 : -3;
    else order = arm ? 1.5 : -1;
    const head = !sideOf(skeleton, b.name) && b.name !== spine;
    out.push({
      bone: b.name,
      // along a limb, the part nearer the end goes on top
      order: order + chain(b.name) * 0.01,
      ends: bone,
      radius: head ? Math.max(size, height * 0.1) : Math.min(Math.max(1.5, size * 0.35), Math.max(1.5, height * 0.09)),
    });
  }
  return out.sort((a, b) => a.order - b.order);
}

/** The points the trunk's hull is made of: its ends, what hangs from it, and the hips */
function trunkHull(skeleton: Skeleton, joints: Joints, spine: Layout): Point[] {
  const ends = boneEnds(skeleton, joints);
  const parent = skeleton.bones.find(b => b.name === spine.bone)?.parent;
  const groundless = (name: string | null | undefined) => !!name && (!ends[name] || length(ends[name].start, ends[name].end) === 0);
  const hanging = skeleton.bones.filter(b => b.parent === spine.bone || (groundless(parent) && b.parent === parent && b.name !== spine.bone));
  return convexHull([spine.ends.start, spine.ends.end, ...hanging.flatMap(b => (ends[b.name] ? [ends[b.name].start] : []))]);
}

/**
 * How far the sprite reaches past the trunk's hull, in px. Joints can't say:
 * seen from the side, shoulders and hips lie on one line, the hull has no width,
 * and without this the body was shared out among the limbs and tore when they moved.
 */
function trunkWidth(still: Rgba, trunk: Layout, hull: Point[]): number {
  const { start, end } = trunk.ends;
  const size = length(start, end);
  const [nx, ny] = [-(end.y - start.y) / size, (end.x - start.x) / size];
  const solid = (x: number, y: number) => {
    const [px, py] = [Math.floor(x), Math.floor(y)];
    return px >= 0 && py >= 0 && px < still.width && py < still.height && still.data[(py * still.width + px) * 4 + 3] > 64;
  };
  const reach = (at: Point, sign: number) => {
    let d = 0;
    while (d < size && solid(at.x + nx * sign * (d + 1), at.y + ny * sign * (d + 1))) d++;
    return d;
  };
  // the middle of the torso, and either side of it: a belt or a gap shouldn't decide
  const widths = [0.35, 0.5, 0.65].map(t => {
    const at = { x: start.x + (end.x - start.x) * t, y: start.y + (end.y - start.y) * t };
    return Math.min(reach(at, 1), reach(at, -1)) + 1;
  });
  const halfHull = Math.max(0, ...hull.map(p => toSegment(p, start, end).distance));
  return Math.max(0, widths.sort((a, b) => a - b)[1] - halfHull);
}

/**
 * A part is one piece. What a bone's reach leaves stranded (a sliver of outline
 * on the far side of the body) would trail after the limb, so it goes back to
 * whichever part it touches most.
 */
export function dropFragments(owner: Int16Array, width: number, height: number) {
  const seen = new Uint8Array(owner.length);
  const neighbours = (i: number) => {
    const x = i % width;
    const out: number[] = [];
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const n = i + dy * width + dx;
        if ((dx || dy) && x + dx >= 0 && x + dx < width && n >= 0 && n < owner.length) out.push(n);
      }
    }
    return out;
  };
  const pieces = new Map<number, number[][]>();
  for (let i = 0; i < owner.length; i++) {
    if (owner[i] < 0 || seen[i]) continue;
    const piece = [i];
    seen[i] = 1;
    for (let at = 0; at < piece.length; at++) {
      for (const n of neighbours(piece[at])) {
        if (!seen[n] && owner[n] === owner[i]) {
          seen[n] = 1;
          piece.push(n);
        }
      }
    }
    if (!pieces.has(owner[i])) pieces.set(owner[i], []);
    pieces.get(owner[i])!.push(piece);
  }
  for (const list of pieces.values()) {
    list.sort((a, b) => b.length - a.length);
    for (const piece of list.slice(1)) {
      const touching = new Map<number, number>();
      for (const i of piece) {
        for (const n of neighbours(i)) {
          if (owner[n] >= 0 && owner[n] !== owner[i]) touching.set(owner[n], (touching.get(owner[n]) ?? 0) + 1);
        }
      }
      const best = [...touching].sort((a, b) => b[1] - a[1])[0];
      if (best) for (const i of piece) owner[i] = best[0];
    }
  }
}

/** Copy pixels to neighbouring empty cells that `allowed`, breadth first, so colours spread from the nearest source */
function paintInto(image: Rgba, allowed: (x: number, y: number) => boolean) {
  const { width, height, data } = image;
  let frontier: number[] = [];
  for (let i = 0; i < width * height; i++) if (data[i * 4 + 3]) frontier.push(i);
  const seen = new Uint8Array(width * height);
  for (const i of frontier) seen[i] = 1;
  while (frontier.length) {
    const next: number[] = [];
    for (const i of frontier) {
      const x = i % width;
      const y = (i - x) / width;
      for (const [nx, ny] of [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]]) {
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
        const n = ny * width + nx;
        if (seen[n] || !allowed(nx, ny)) continue;
        seen[n] = 1;
        data.copy(data, n * 4, i * 4, i * 4 + 4);
        next.push(n);
      }
    }
    frontier = next;
  }
}

/** Cut a still into parts on its bones, back to front. `joints` are in the still's pixels. */
export function cutParts(still: Rgba, skeleton: Skeleton, joints: Joints, direction: string, overlap: number, normals?: Rgba): Part[] {
  const bones = layoutBones(skeleton, joints, direction);
  const spine = bones.find(b => b.order >= 0 && b.order < 1);
  const hull = spine ? trunkHull(skeleton, joints, spine) : [];
  const grow = spine ? trunkWidth(still, spine, hull) : 0;
  const hips = spine ? length(spine.ends.start, spine.ends.end) : 0;
  // it widens the body, but never lengthens it: that would take the thighs and the neck
  const onTrunk = (p: Point) => {
    const { along } = toSegment(p, spine!.ends.start, spine!.ends.end);
    return toHull(p, hull) === 0 || (along >= 0 && along * hips <= hips && toHull(p, hull) <= grow);
  };
  const front = bones.filter(b => b !== spine && b.order > 0).reverse();
  const { width, height, data } = still;
  const owner = new Int16Array(width * height).fill(-1);

  const inCapsule = (b: Layout, p: Point, grow = 0) => {
    const { distance, along } = toSegment(p, b.ends.start, b.ends.end);
    return along >= 0 && distance <= b.radius + grow;
  };
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!data[(y * width + x) * 4 + 3]) continue;
      const p = { x: x + 0.5, y: y + 0.5 };
      let at = front.find(b => inCapsule(b, p));
      if (!at && spine && onTrunk(p)) at = spine;
      if (!at) {
        let best = Infinity;
        for (const b of bones) {
          const d = b === spine ? toHull(p, hull) : toSegment(p, b.ends.start, b.ends.end).distance;
          if (d < best) {
            best = d;
            at = b;
          }
        }
      }
      if (at) owner[y * width + x] = bones.indexOf(at);
    }
  }

  dropFragments(owner, width, height);

  const usable = normals && normals.width === width && normals.height === height ? normals : undefined;
  const parts: Part[] = [];
  for (const [index, b] of bones.entries()) {
    const image = blank(width, height);
    const normal = usable ? blank(width, height) : undefined;
    let pixels = 0;
    for (let i = 0; i < width * height; i++) {
      const p = { x: (i % width) + 0.5, y: Math.floor(i / width) + 0.5 };
      const own = owner[i] === index;
      if (own) pixels++;
      const joint = overlap > 0 && data[i * 4 + 3] && (length(p, b.ends.start) <= overlap || length(p, b.ends.end) <= overlap);
      if (own || joint) {
        data.copy(image.data, i * 4, i * 4, i * 4 + 4);
        // the still's own normal, at its own alpha
        if (normal) usable!.data.copy(normal.data, i * 4, i * 4, i * 4 + 3), (normal.data[i * 4 + 3] = data[i * 4 + 3]);
      }
    }
    if (!pixels) continue;
    // what nearer parts hide, in this part's own colours (and slopes)
    const hidden = (x: number, y: number) => {
      const i = y * width + x;
      if (owner[i] <= index) return false;
      const p = { x: x + 0.5, y: y + 0.5 };
      return b === spine ? onTrunk(p) : toSegment(p, b.ends.start, b.ends.end).distance <= b.radius;
    };
    paintInto(image, hidden);
    if (normal) paintInto(normal, hidden);
    const box = alphaBBox(image, 0)!;
    const crop = (from: Rgba) => {
      const out = blank(box.right - box.left + 1, box.bottom - box.top + 1);
      for (let y = 0; y < out.height; y++) {
        const at = ((y + box.top) * width + box.left) * 4;
        from.data.copy(out.data, y * out.width * 4, at, at + out.width * 4);
      }
      return out;
    };
    parts.push({ ...b, image: crop(image), ...(normal ? { normals: crop(normal) } : {}), left: box.left, top: box.top, pixels });
  }
  return parts;
}

// -----------------------------------------------------------------------------
// Drawing, as the runtime does
// -----------------------------------------------------------------------------

/** Where a bone is in a frame */
export type BoneMove = { x: number; y: number; rotation: number; scale: number };

export function restMove(part: Layout): BoneMove {
  return { ...part.ends.start, rotation: angleOf(part.ends.start, part.ends.end), scale: 1 };
}

/**
 * Draw a part where its bone is: web/cutout-runtime.js does the same with canvas
 * transforms. Nearest-neighbour, by mapping each target pixel back into the part.
 */
export function drawPart(target: Rgba, part: Part, move: BoneMove) {
  const rest = restMove(part);
  const [cos, sin] = [Math.cos(move.rotation), Math.sin(move.rotation)];
  const [restCos, restSin] = [Math.cos(rest.rotation), Math.sin(rest.rotation)];
  const toTarget = (x: number, y: number): Point => {
    const [dx, dy] = [x - rest.x, y - rest.y];
    // along the bone and across it, at rest
    const along = (dx * restCos + dy * restSin) * move.scale;
    const across = -dx * restSin + dy * restCos;
    return { x: move.x + along * cos - across * sin, y: move.y + along * sin + across * cos };
  };
  const corners = [[part.left, part.top], [part.left + part.image.width, part.top], [part.left, part.top + part.image.height], [part.left + part.image.width, part.top + part.image.height]].map(([x, y]) => toTarget(x, y));
  const scale = move.scale || 1;
  for (let ty = Math.max(0, Math.floor(Math.min(...corners.map(c => c.y)))); ty < Math.min(target.height, Math.ceil(Math.max(...corners.map(c => c.y)))); ty++) {
    for (let tx = Math.max(0, Math.floor(Math.min(...corners.map(c => c.x)))); tx < Math.min(target.width, Math.ceil(Math.max(...corners.map(c => c.x)))); tx++) {
      const [dx, dy] = [tx + 0.5 - move.x, ty + 0.5 - move.y];
      const along = (dx * cos + dy * sin) / scale;
      const across = -dx * sin + dy * cos;
      const px = Math.floor(rest.x + along * restCos - across * restSin - part.left);
      const py = Math.floor(rest.y + along * restSin + across * restCos - part.top);
      if (px < 0 || py < 0 || px >= part.image.width || py >= part.image.height) continue;
      const from = (py * part.image.width + px) * 4;
      const alpha = part.image.data[from + 3];
      if (!alpha) continue;
      const to = (ty * target.width + tx) * 4;
      if (alpha === 255 || !target.data[to + 3]) {
        part.image.data.copy(target.data, to, from, from + 4);
        continue;
      }
      // source-over, for painted styles' soft edges
      const a = alpha / 255;
      const b = (target.data[to + 3] / 255) * (1 - a);
      const out = a + b;
      for (let c = 0; c < 3; c++) target.data[to + c] = Math.round((part.image.data[from + c] * a + target.data[to + c] * b) / out);
      target.data[to + 3] = Math.round(out * 255);
    }
  }
}

/** A point along a bone: 0 its start, 1 its end */
function pointOn(ends: BoneEnds, along: number): Point {
  return { x: ends.start.x + (ends.end.x - ends.start.x) * along, y: ends.start.y + (ends.end.y - ends.start.y) * along };
}

/** Where a part goes for a set of bone ends: a held item rides its point and turns with its bone, unstretched */
export function moveOf(part: Part, ends: Record<string, BoneEnds>): BoneMove {
  if (part.held) {
    const bone = ends[part.held.bone];
    return { ...pointOn(bone, part.held.along), rotation: angleOf(bone.start, bone.end), scale: 1 };
  }
  const { start, end } = ends[part.bone];
  return { ...start, rotation: angleOf(start, end), scale: length(start, end) / length(part.ends.start, part.ends.end) };
}

function compose(parts: Part[], size: { width: number; height: number }, move: (part: Part) => BoneMove): Rgba {
  const out = blank(size.width, size.height);
  for (const part of parts) drawPart(out, part, move(part));
  return out;
}

/** The share of a still's visible pixels the parts don't give back at rest */
export function restMismatch(still: Rgba, parts: Part[]): number {
  const back = compose(parts, still, restMove);
  let visible = 0;
  let off = 0;
  for (let i = 0; i < still.data.length; i += 4) {
    if (!still.data[i + 3] && !back.data[i + 3]) continue;
    visible++;
    if ([0, 1, 2, 3].some(c => Math.abs(still.data[i + c] - back.data[i + c]) > 16)) off++;
  }
  return visible ? off / visible : 0;
}

// -----------------------------------------------------------------------------
// Baking
// -----------------------------------------------------------------------------

export type TrackOptions = { initialValue: number; targetValue: number; stops: { progress: number; value: number }[] };

const round = (v: number) => Math.round(v * 1000) / 1000;

/** Stops the line between their neighbours already passes through are dropped, keeping the ends */
function thin(stops: { progress: number; value: number }[], tolerance: number) {
  const out = [stops[0]];
  for (let i = 1; i < stops.length - 1; i++) {
    const [a, b, c] = [out[out.length - 1], stops[i], stops[i + 1]];
    const line = a.value + ((c.value - a.value) * (b.progress - a.progress)) / (c.progress - a.progress);
    if (Math.abs(line - b.value) > tolerance) out.push(b);
  }
  out.push(stops[stops.length - 1]);
  return out;
}

function track(samples: { progress: number; value: number }[], tolerance: number): TrackOptions {
  const stops = thin(samples, tolerance);
  return { initialValue: stops[0].value, targetValue: stops[stops.length - 1].value, stops };
}

const REPEAT: Record<SkeletonAnimation['mode'], string> = { repeat: 'loop', 'play-once-and-stop': 'once', 'play-once-and-reset': 'once' };

/** A motion in one direction, as options for `new MultiAnimation(...)`: x, y, rotation and scale per bone */
export function bakeMotion(skeleton: Skeleton, motion: SkeletonAnimation | ResolvedMotion, rest: Joints, camera: Camera, parts: (Layout | Part)[], origin: Point, samples: number, points: { name: string; bone: string; along: number }[] = []) {
  const resolved = 'at' in motion ? motion : undefined;
  const count = Math.max(2, motion.frames * samples);
  const frames = Array.from({ length: count + 1 }, (_, i) => {
    const progress = i / count;
    const joints = resolved ? resolved.at(rest, camera, progress) : posedJoints(skeleton, rest, camera, poseAt(skeleton, motion as SkeletonAnimation, progress), { groundLock: (motion as SkeletonAnimation).groundLock });
    return { progress, joints, ends: boneEnds(skeleton, joints) };
  });
  // a 3D motion swings limbs in front of the body and behind it: each part's depth, so the runtime can draw them in order
  const depthOf = (joints: Joints, bone: string) => {
    const labels = Object.entries(skeleton.keypointMap.pixellab ?? {}).filter(([, ref]) => ref.split('@')[0] === bone).map(([label]) => joints[label]?.z).filter((z): z is number => z !== undefined);
    return labels.length ? labels.reduce((a, b) => a + b, 0) / labels.length : undefined;
  };
  const options: Record<string, unknown> = {
    _default: { mode: 'auto', repeat: REPEAT[motion.mode], repeats: 0, duration: motion.duration, interpolationFunction: 'linear' },
  };
  /** x, y and rotation (unwrapped, so a limb turning past ±180° keeps turning rather than spinning back the long way) per stop */
  const movesOf = (at: (ends: Record<string, BoneEnds>) => BoneMove) => {
    let turn = 0;
    let last: number | undefined;
    return frames.map(({ progress, ends }) => {
      const m = at(ends);
      if (last !== undefined) turn += Math.round((last - m.rotation) / (Math.PI * 2)) * Math.PI * 2;
      last = m.rotation;
      return { progress, x: m.x - origin.x, y: m.y - origin.y, rotation: m.rotation + turn, scale: m.scale };
    });
  };
  const series = (moves: ReturnType<typeof movesOf>, pick: (m: ReturnType<typeof movesOf>[number]) => number) => moves.map(m => ({ progress: round(m.progress), value: round(pick(m)) }));
  for (const part of parts) {
    const moves = movesOf(ends => ('image' in part ? moveOf(part, ends) : moveOf({ ...part, image: blank(1, 1), left: 0, top: 0, pixels: 0 }, ends)));
    options[`${part.bone}.x`] = track(series(moves, m => m.x), 0.02);
    options[`${part.bone}.y`] = track(series(moves, m => m.y), 0.02);
    options[`${part.bone}.rotation`] = track(series(moves, m => m.rotation), 0.002);
    options[`${part.bone}.scale`] = track(series(moves, m => m.scale), 0.003);
    if (resolved?.kind === '3d') {
      // a held item goes just in front of its bone (higher draws later), or just behind it
      const held = 'held' in part && part.held ? part : undefined;
      const bone = held ? held.held!.bone : part.bone;
      const nudge = held ? (held.order < (parts.find(p => p.bone === bone)?.order ?? 0) ? -0.01 : 0.01) : 0;
      const depths = frames.map(f => depthOf(f.joints, bone));
      if (depths.every(d => d !== undefined)) options[`${part.bone}.depth`] = track(frames.map((f, i) => ({ progress: round(f.progress), value: round(depths[i]! + nudge) })), 0.05);
    }
  }
  // named points (Phase 19): where the hand is, frame by frame, for the game to hang things on
  for (const p of points) {
    const moves = movesOf(ends => ({ ...pointOn(ends[p.bone], p.along), rotation: angleOf(ends[p.bone].start, ends[p.bone].end), scale: 1 }));
    options[`point:${p.name}.x`] = track(series(moves, m => m.x), 0.02);
    options[`point:${p.name}.y`] = track(series(moves, m => m.y), 0.02);
    options[`point:${p.name}.rotation`] = track(series(moves, m => m.rotation), 0.002);
  }
  return options;
}

// -----------------------------------------------------------------------------
// The whole character
// -----------------------------------------------------------------------------

export type CutoutOptions = {
  assetId: string;
  animations?: string[];
  directions?: string[];
  overlap?: number;
  samples?: number;
  points?: { name: string; bone: string; along?: number }[];
  held?: { name: string; bone: string; along?: number; image: string; grip?: Point; behind?: boolean }[];
  normals?: boolean;
};

export type CutoutRig = {
  type: 'atelier-cutout';
  version: 1;
  size: { x: number; y: number };
  origin: Point;
  directions: Record<string, { parts: { bone: string; image: string; normals?: string; offset: Point; joint: Point; angle: number }[]; points?: Record<string, { x: number; y: number; rotation: number }> } | { mirror: string }>;
  animations: Record<string, { duration: number; mode: SkeletonAnimation['mode']; contacts?: number[]; frames: number; directions: Record<string, Record<string, unknown>> }>;
};

export type CutoutBuild = {
  /** the parts of every direction, packed */
  sheet: Buffer;
  /** their normal maps, packed in the same places (Phase 19) */
  normalsSheet?: Buffer;
  atlas: { relative: false; width: number; height: number; regions: Record<string, { x: number; y: number; width: number; height: number }> };
  rig: CutoutRig;
  /** one row per direction: the parts, the rest pose, the first animation */
  review: Buffer;
  warnings: string[];
  /** worth knowing, nothing to fix */
  notes: string[];
};

/** The joints on the canvas: raw frames are drawn at workingScale, and normalising moved the sprite */
function onCanvas(project: Project, rest: RestPose, raw: Rgba, still: Rgba): Joints {
  const scale = project.styleGuide().resolution.workingScale;
  const [a, b] = [alphaBBox(raw), alphaBBox(still)];
  if (!a || !b) throw new Error('A still is empty.');
  const shift = { x: b.left - a.left / scale, y: b.bottom + 1 - (a.bottom + 1) / scale };
  return Object.fromEntries(Object.entries(rest.joints).map(([label, j]) => [label, { ...j, x: j.x / scale + shift.x, y: j.y / scale + shift.y }]));
}

/** Parts into one image: rows of tallest first, with a pixel between them so nothing bleeds */
async function pack(entries: { name: string; image: Rgba }[]) {
  const sorted = [...entries].sort((a, b) => b.image.height - a.image.height);
  const area = sorted.reduce((t, e) => t + (e.image.width + 1) * (e.image.height + 1), 0);
  const limit = Math.max(Math.ceil(Math.sqrt(area) * 1.2), ...sorted.map(e => e.image.width + 1));
  const regions: CutoutBuild['atlas']['regions'] = {};
  let [x, y, rowHeight, width] = [0, 0, 0, 0];
  for (const { name, image } of sorted) {
    if (x + image.width > limit) {
      x = 0;
      y += rowHeight + 1;
      rowHeight = 0;
    }
    regions[name] = { x, y, width: image.width, height: image.height };
    x += image.width + 1;
    rowHeight = Math.max(rowHeight, image.height);
    width = Math.max(width, x - 1);
  }
  const sheet = blank(width, y + rowHeight);
  for (const { name, image } of sorted) {
    const at = regions[name];
    for (let row = 0; row < image.height; row++) {
      image.data.copy(sheet.data, ((at.y + row) * sheet.width + at.x) * 4, row * image.width * 4, (row + 1) * image.width * 4);
    }
  }
  return { png: await encode(sheet), atlas: { relative: false as const, width: sheet.width, height: sheet.height, regions } };
}

/** Images into the places pack() gave others of the same sizes: a normal map sheet that lines up with the colour one */
async function packAt(regions: CutoutBuild['atlas']['regions'], size: { width: number; height: number }, entries: { name: string; image: Rgba }[]) {
  const sheet = blank(size.width, size.height);
  for (const { name, image } of entries) {
    const at = regions[name];
    if (!at) continue;
    for (let row = 0; row < image.height; row++) image.data.copy(sheet.data, ((at.y + row) * sheet.width + at.x) * 4, row * image.width * 4, (row + 1) * image.width * 4);
  }
  return encode(sheet);
}

/** A flat normal (facing the camera) wherever an image is visible */
function flatNormals(image: Rgba): Rgba {
  const out = blank(image.width, image.height);
  for (let i = 0; i < image.width * image.height; i++) if (image.data[i * 4 + 3]) out.data.set([128, 128, 255, image.data[i * 4 + 3]], i * 4);
  return out;
}

/**
 * A held item's picture for one direction: an asset's normalised still there
 * (its source's, flipped, for a flipped direction; else its first), or a frame
 * reference or PNG; cropped to what's visible, with its grip in the crop.
 */
async function heldImage(project: Project, asset: AssetRecord, spec: { image: string; grip?: Point }, direction: string): Promise<{ image: Rgba; grip: Point }> {
  let png: Buffer;
  let flip = false;
  const id = spec.image.replace(/^asset:/, '');
  if (project.hasAsset(id)) {
    const item = project.asset(id);
    const onDisk = project.framesOnDisk(item.id, 'frames');
    const anim = item.defaultAnimation && onDisk[item.defaultAnimation] ? item.defaultAnimation : Object.keys(onDisk)[0];
    if (!anim) throw new Error(`Held item "${id}" has no normalised frames: run normalise_frames on it.`);
    const source = onDisk[anim][direction] ? direction : item.mirror[direction] && onDisk[anim][item.mirror[direction]] ? ((flip = true), item.mirror[direction]) : Object.keys(onDisk[anim])[0];
    png = fs.readFileSync(onDisk[anim][source][0]);
  } else {
    png = readFrameRef(project, asset, spec.image);
  }
  let img = await decode(png);
  if (flip) img = flipAroundColumn(img, Math.floor(img.width / 2));
  const box = alphaBBox(img, 0);
  if (!box) throw new Error(`Held item image ${spec.image} is empty.`);
  const cropped = blank(box.right - box.left + 1, box.bottom - box.top + 1);
  for (let y = 0; y < cropped.height; y++) img.data.copy(cropped.data, y * cropped.width * 4, ((y + box.top) * img.width + box.left) * 4, ((y + box.top) * img.width + box.right + 1) * 4);
  const grip = spec.grip ? { x: spec.grip.x - box.left, y: spec.grip.y - box.top } : { x: cropped.width / 2, y: cropped.height - 0.5 };
  return { image: cropped, grip };
}

/** The bone on the other side of the body, by the skeleton's naming */
function otherSide(skeleton: Skeleton, bone: string): string | undefined {
  const swapped = bone.replace(/_([lr])$/, (_, side) => (side === 'l' ? '_r' : '_l'));
  return swapped !== bone && skeleton.bones.some(b => b.name === swapped) ? swapped : undefined;
}

/**
 * A limb wholly behind the body in a side view has no pixels, but it still
 * swings out when the character walks. It borrows the other side's limb, a shade
 * darker. At rest it lies exactly under that limb, so the still is unchanged.
 */
function borrowHidden(skeleton: Skeleton, parts: Part[], bones: Layout[]): Part[] {
  const out = [...parts];
  for (const b of bones) {
    if (parts.some(p => p.bone === b.bone)) continue;
    const other = otherSide(skeleton, b.bone);
    const donor = parts.find(p => p.bone === other);
    if (!donor) continue;
    const data = Buffer.from(donor.image.data);
    for (let i = 0; i < data.length; i += 4) for (let c = 0; c < 3; c++) data[i + c] = Math.round(data[i + c] * 0.72);
    out.push({ ...donor, bone: b.bone, order: b.order, image: { ...donor.image, data }, ...(donor.normals ? { normals: donor.normals } : {}), borrowed: donor.bone });
  }
  return out.sort((a, b) => a.order - b.order);
}

/** Each part in a colour of its own, for judging the cut */
function partMap(parts: Part[], size: { width: number; height: number }): Rgba {
  const out = blank(size.width, size.height);
  parts.forEach((part, i) => {
    const [r, g, b] = hue((i * 137.5) % 360);
    const flat = { ...part, image: { ...part.image, data: Buffer.from(part.image.data) } };
    for (let p = 0; p < flat.image.data.length; p += 4) {
      if (!flat.image.data[p + 3]) continue;
      flat.image.data[p] = r;
      flat.image.data[p + 1] = g;
      flat.image.data[p + 2] = b;
      flat.image.data[p + 3] = 255;
    }
    drawPart(out, flat, restMove(flat));
  });
  return out;
}

function hue(h: number): [number, number, number] {
  const f = (n: number) => {
    const k = (n + h / 30) % 12;
    return Math.round(255 * (0.55 - 0.45 * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
  };
  return [f(0), f(8), f(4)];
}

/** The pre-effect still: a part with a baked shadow or outline on it would carry them around */
function canvasStill(project: Project, asset: AssetRecord, animation: string, direction: string): string | undefined {
  return project.listFrameFiles(asset.id, 'base', animation, direction)[0] ?? project.listFrameFiles(asset.id, 'frames', animation, direction)[0];
}

export async function buildCutout(project: Project, asset: AssetRecord, opts: Omit<CutoutOptions, 'assetId'>): Promise<CutoutBuild> {
  const skeleton = resolveSkeleton(project, asset);
  const names = opts.animations ?? Object.keys(skeleton.animations);
  // a name that isn't the skeleton's is a 3D motion (Phase 8)
  const missing = names.filter(n => !skeleton.animations[n] && !hasMotion(project, n));
  if (missing.length) throw new Error(`Skeleton "${skeleton.id}" has no animation ${missing.join(', ')}, and there's no 3D motion of that name.`);
  if (!names.length) throw new Error(`Skeleton "${skeleton.id}" has no animations. Add one with skeleton_animate.`);
  const resolved = Object.fromEntries(
    names.map(n => [n, skeleton.animations[n] ? resolveMotion(project, asset, { skeletonId: skeleton.id, animation: n }) : resolveMotion(project, asset, { motion: n })])
  );
  const pitch = cameraPitch(project, asset);
  const samples = opts.samples ?? 2;
  const overlap = opts.overlap ?? Math.max(1, Math.round(asset.canvas.height / 32));
  const origin = asset.pivot;
  const wanted = opts.directions ?? asset.directions;
  const drawn = directionsToGenerate(asset, [...new Set(wanted.map(d => asset.mirror[d] ?? d))]);
  const warnings: string[] = [];
  const notes: string[] = [];

  const directions: CutoutRig['directions'] = {};
  const animations: CutoutRig['animations'] = Object.fromEntries(
    names.map(name => {
      const m = resolved[name];
      return [name, { duration: m.duration, mode: m.mode, contacts: m.contactsFor(m.frames), frames: m.frames, directions: {} }];
    })
  );
  const packed: { name: string; image: Rgba }[] = [];
  const packedNormals: { name: string; image: Rgba }[] = [];
  const rows: ContactRow[] = [];
  const atlasName = `${asset.id}-cutout-atlas`;
  const normalsAtlas = `${asset.id}-cutout-normals-atlas`;
  // part normals (Phase 19): cut from the still's normal map, when the asset has them (or asked)
  const withNormals = opts.normals ?? !!asset.normalMap;
  const boneNames = new Set(skeleton.bones.map(b => b.name));
  for (const p of [...(opts.points ?? []), ...(opts.held ?? [])]) if (!boneNames.has(p.bone)) throw new Error(`"${p.name}" is on bone "${p.bone}", which skeleton "${skeleton.id}" doesn't have (${[...boneNames].join(', ')}).`);
  const pointSpecs = (opts.points ?? []).map(p => ({ name: p.name, bone: p.bone, along: p.along ?? 1 }));

  for (const direction of drawn) {
    const rest = asset.rig?.rest[direction];
    if (!rest) {
      warnings.push(`${direction}: no rest pose, so no cut-out. Run skeleton_estimate or human_pose.`);
      continue;
    }
    const file = canvasStill(project, asset, rest.animation, direction);
    if (!file) throw new Error(`No normalised ${rest.animation}/${direction}. Run normalise_frames first.`);
    const still = await decode(file);
    const joints = onCanvas(project, rest, await decode(stillOf(project, asset, rest.animation, direction)), still);
    const bones = layoutBones(skeleton, joints, direction);
    const normalFile = withNormals ? project.listFrameFiles(asset.id, 'normals', rest.animation, direction)[0] : undefined;
    if (withNormals && !normalFile) warnings.push(`${direction}: no normal map for ${rest.animation}, so its parts have none. Run normal_map first.`);
    const cut = cutParts(still, skeleton, joints, direction, overlap, normalFile ? await decode(normalFile) : undefined);
    if (!cut.length) throw new Error(`${direction}: nothing to cut: is the still empty?`);
    const parts = borrowHidden(skeleton, cut, bones);
    // held items (Phase 19): one more part each, on a point of their bone, just in front of it (or behind)
    const restEnds = boneEnds(skeleton, joints);
    for (const h of opts.held ?? []) {
      const ends = restEnds[h.bone];
      if (!ends) {
        warnings.push(`${direction}: ${h.bone} isn't in the rest pose, so ${h.name} isn't held.`);
        continue;
      }
      const along = h.along ?? 1;
      const { image, grip } = await heldImage(project, asset, h, direction);
      const at = pointOn(ends, along);
      const parent = parts.findIndex(p => p.bone === h.bone);
      const order = (parts[parent]?.order ?? 0) + (h.behind ? -0.001 : 0.001);
      // right beside its own bone in the draw order (both forearms can share one order, facing the camera)
      parts.splice(parent < 0 ? parts.length : h.behind ? parent : parent + 1, 0, {
        bone: `held:${h.name}`,
        order,
        ends: { start: at, end: { x: at.x + Math.cos(angleOf(ends.start, ends.end)), y: at.y + Math.sin(angleOf(ends.start, ends.end)) } },
        radius: 0,
        image,
        ...(withNormals && normalFile ? { normals: flatNormals(image) } : {}),
        left: at.x - grip.x,
        top: at.y - grip.y,
        pixels: 0,
        held: { bone: h.bone, along },
      });
    }

    const borrowed = parts.filter(p => p.borrowed);
    if (borrowed.length) notes.push(`${direction}: ${borrowed.map(p => `${p.bone} is hidden in the still, so it borrows ${p.borrowed}`).join('; ')}.`);
    const skipped = bones.filter(b => !parts.some(p => p.bone === b.bone));
    if (skipped.length) warnings.push(`${direction}: ${skipped.map(b => b.bone).join(', ')} can't be seen in the still, so no part moves there.`);
    // a held item isn't in the still: the check is on the body's parts
    const off = restMismatch(still, parts.filter(p => !p.held));
    if (off > 0.02) warnings.push(`${direction}: at rest the parts differ from the still in ${Math.round(off * 100)}% of its pixels.`);

    const points = Object.fromEntries(
      pointSpecs.flatMap(p => {
        const ends = restEnds[p.bone];
        if (!ends) return [];
        const at = pointOn(ends, p.along);
        return [[p.name, { x: round(at.x - origin.x), y: round(at.y - origin.y), rotation: round(angleOf(ends.start, ends.end)) }]];
      })
    );
    directions[direction] = {
      parts: parts.map(p => {
        const name = `${direction}_${p.bone.replace(':', '_')}`;
        packed.push({ name, image: p.image });
        if (p.normals) packedNormals.push({ name, image: p.normals });
        return {
          bone: p.bone,
          image: `${atlasName}_${name}`,
          ...(p.normals ? { normals: `${normalsAtlas}_${name}` } : {}),
          // a held item sits at a fraction of a pixel: the runtime draws at it, as for the bones
          offset: { x: round(p.left - origin.x), y: round(p.top - origin.y) },
          joint: { x: round(p.ends.start.x - origin.x), y: round(p.ends.start.y - origin.y) },
          angle: round(angleOf(p.ends.start, p.ends.end)),
        };
      }),
      ...(Object.keys(points).length ? { points } : {}),
    };
    const camera = { pitch, direction };
    const live = pointSpecs.filter(p => restEnds[p.bone]);
    for (const name of names) animations[name].directions[direction] = bakeMotion(skeleton, resolved[name], joints, camera, parts, origin, samples, live);

    const first = resolved[names[0]];
    const shown = Array.from({ length: first.frames }, (_, i) => {
      const progress = first.mode === 'repeat' ? i / first.frames : i / Math.max(1, first.frames - 1);
      const ends = boneEnds(skeleton, first.at(joints, camera, progress));
      return compose(parts, asset.canvas, part => moveOf(part, ends));
    });
    rows.push({
      label: direction,
      note: `${parts.length} parts`,
      frames: await Promise.all([partMap(parts, asset.canvas), compose(parts, asset.canvas, restMove), ...shown].map(encode)),
      captions: ['parts', 'rest', ...shown.map((_, i) => `${names[0]} ${i}`)],
    });
  }
  if (!Object.keys(directions).length) throw new Error(`"${asset.id}" has no rest poses to cut up. Run skeleton_estimate or human_pose first.`);

  // a flipped direction plays its source
  for (const direction of wanted) {
    const source = asset.mirror[direction];
    if (source && directions[source]) directions[direction] = { mirror: source };
  }

  const { png, atlas } = await pack(packed);
  const smooth = !project.isPixelArt(asset);
  return {
    sheet: png,
    ...(packedNormals.length ? { normalsSheet: await packAt(atlas.regions, atlas, packedNormals) } : {}),
    atlas,
    rig: { type: 'atelier-cutout', version: 1, size: { x: asset.canvas.width, y: asset.canvas.height }, origin, directions, animations },
    review: await contactSheet(rows, { title: `${asset.id}: cut-out`, smooth }),
    warnings,
    notes,
  };
}

/** Choose how an asset is cut up, or stop exporting a cut-out */
export function setCutout(project: Project, opts: CutoutOptions & { remove?: boolean }) {
  const { assetId, remove, ...config } = opts;
  if (!remove) {
    const asset = project.asset(assetId);
    if (!asset.rig || !Object.keys(asset.rig.rest).length) throw new Error(`"${assetId}" has no rest poses to cut up. Run skeleton_estimate or human_pose first.`);
  }
  return project.replaceAsset(
    assetId,
    asset => {
      if (remove) delete asset.cutout;
      // through the schema, so a point or held item without `along` gets its default
      else asset.cutout = CutoutConfig.parse({ ...config, samples: config.samples ?? 2 });
    },
    'export_cutout'
  ).asset;
}
