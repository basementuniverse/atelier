import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { dirSetting, xdgDir } from './env.js';
import type { Project } from './project.js';
import { Motion, MotionHistory, type MotionEditStep, type Skeleton, type SkeletonAnimation } from './schema.js';
import { frameProgress, poseAt } from './skeleton.js';
import { BONE_NAMES, PARENT, STAND, defaultBody, fk, mirrorName } from '../../web/render/humanoid.js';
import { IDENTITY, conj, mul, normalize, rotX, rotY, rotate, slerp, type Quat } from '../../web/render/quat.js';

/**
 * 3D motions (SPEC §6.8, Phase 8): a game's own in art/motions/, and a
 * library shared by every game on the machine. A project looks an id up in
 * its own folder first, then the library; using a library motion copies it
 * in, so the game repo is reproducible on its own.
 */

/** $ATELIER_LIBRARY_DIR, else $XDG_DATA_HOME/atelier/library, else ~/.local/share/atelier/library */
export function libraryDir(): string {
  return dirSetting('ATELIER_LIBRARY_DIR') ?? path.join(xdgDir('XDG_DATA_HOME', '.local/share'), 'atelier', 'library');
}

export const projectMotionsDir = (project: Project) => path.join(project.art, 'motions');
const libraryMotionsDir = () => path.join(libraryDir(), 'motions');

export type Where = 'project' | 'library';

function dirOf(project: Project | undefined, where: Where): string {
  if (where === 'project') {
    if (!project) throw new Error('A project motion needs a project');
    return projectMotionsDir(project);
  }
  return libraryMotionsDir();
}

function readMotion(file: string): Motion {
  const motion = Motion.parse(JSON.parse(fs.readFileSync(file, 'utf8')));
  const unknown = Object.keys(motion.rotations).filter(b => !BONE_NAMES.includes(b));
  if (unknown.length) throw new Error(`${path.basename(file)}: not VRM humanoid bones: ${unknown.join(', ')}`);
  return motion;
}

/** Rounded to 4 decimals: a second of body motion is then about 25 KB */
function compact(motion: Motion): Motion {
  const r = (v: number) => Math.round(v * 1e4) / 1e4 || 0;
  return {
    ...motion,
    root: { ...motion.root, translation: motion.root.translation.map(t => t.map(r) as [number, number, number]), ...(motion.root.travel ? { travel: motion.root.travel.map(r) as [number, number, number] } : {}) },
    rotations: Object.fromEntries(
      Object.entries(motion.rotations)
        // a bone that never turns is identity: leave it out
        .filter(([, list]) => list.some(q => Math.abs(q[3]) < 0.99999))
        .map(([bone, list]) => [bone, list.map(q => normalize(q).map(r) as [number, number, number, number])])
    ),
  };
}

function writeAtomic(file: string, text: string) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}

/** The motion as saveMotion stores it */
const stored = (motion: Motion) => Motion.parse(compact(motion));

/**
 * Write a motion file. This doesn't touch its edit history: importers start
 * a new one with forgetHistory, and a history whose file changed some other
 * way is dropped when it's next read.
 */
export function saveMotion(project: Project | undefined, motion: Motion, where: Where): string {
  return writeStored(project, stored(motion), where);
}

/** Write a motion that's already compact (rounding it again can move a value by its last decimal) */
function writeStored(project: Project | undefined, motion: Motion, where: Where): string {
  const file = path.join(dirOf(project, where), `${motion.id}.json`);
  writeAtomic(file, JSON.stringify(motion) + '\n');
  return file;
}

export function motionFile(project: Project | undefined, id: string, where: Where): string {
  return path.join(dirOf(project, where), `${id}.json`);
}

export function hasMotion(project: Project | undefined, id: string): Where | undefined {
  if (project && fs.existsSync(motionFile(project, id, 'project'))) return 'project';
  if (fs.existsSync(motionFile(undefined, id, 'library'))) return 'library';
  return undefined;
}

/** An import whose id is taken where it's going; `free` is the next id that isn't */
export class MotionExistsError extends Error {
  constructor(
    readonly id: string,
    readonly where: Where,
    readonly free: string
  ) {
    super(`A motion "${id}" is already in the ${where}. Pass another id, or overwrite: true.`);
  }
}

/** Throw MotionExistsError unless the id is free where the motion is going (or it may be overwritten) */
export function claimMotionId(project: Project | undefined, id: string, where: Where, overwrite?: boolean) {
  if (overwrite || !fs.existsSync(motionFile(project, id, where))) return;
  let i = 2;
  while (fs.existsSync(motionFile(project, `${id}-${i}`, where))) i++;
  throw new MotionExistsError(id, where, `${id}-${i}`);
}

/** A motion by id: the project's, else the library's */
export function getMotion(project: Project | undefined, id: string): { motion: Motion; where: Where } {
  const where = hasMotion(project, id);
  if (!where) {
    const known = listMotions(project).map(m => m.id);
    throw new Error(`No motion "${id}" in ${project ? 'art/motions/ or ' : ''}the library (${libraryMotionsDir()}). ${known.length ? `Known: ${known.join(', ')}.` : 'Import one with motion_import.'}`);
  }
  return { motion: readMotion(motionFile(project, id, where)), where };
}

/** A motion for a game to draw from: a library one is copied into art/motions/ first, keeping its source */
export function useMotion(project: Project, id: string): Motion {
  const { motion, where } = getMotion(project, id);
  if (where === 'library') {
    saveMotion(project, motion, 'project');
    // the game's copy keeps the library's edits, so it can still be undone or reverted
    const history = readHistory(undefined, id, 'library');
    if (history) writeHistory(project, id, 'project', history);
    project.record({ op: 'motion_use', note: `${id} copied from the library${motion.source.redistributable ? '' : ' (not redistributable: keep it out of public repos)'}`, affectsExport: false });
  }
  return motion;
}

export type MotionSummary = {
  id: string;
  name: string;
  where: Where | 'both';
  frames: number;
  fps: number;
  seconds: number;
  loop: boolean;
  tags: string[];
  source: Motion['source'];
};

export function summarise(motion: Motion, where: MotionSummary['where']): MotionSummary {
  return {
    id: motion.id,
    name: motion.name,
    where,
    frames: motion.frames,
    fps: motion.fps,
    seconds: Math.round((motion.frames / motion.fps) * 100) / 100,
    loop: motion.loop,
    tags: motion.tags,
    source: motion.source,
  };
}

/** Every motion the project can see: its own and the library's */
export function listMotions(project: Project | undefined, opts: { where?: Where; tag?: string; search?: string } = {}): MotionSummary[] {
  const out = new Map<string, MotionSummary>();
  for (const where of ['library', 'project'] as const) {
    if (opts.where && opts.where !== where) continue;
    if (where === 'project' && !project) continue;
    const dir = dirOf(project, where);
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir).filter(f => f.endsWith('.json')).sort()) {
      try {
        const m = readMotion(path.join(dir, f));
        out.set(m.id, summarise(m, out.has(m.id) ? 'both' : where));
      } catch {
        // a broken file shouldn't hide the rest
      }
    }
  }
  const q = opts.search?.toLowerCase();
  return [...out.values()].filter(m => (!opts.tag || m.tags.includes(opts.tag)) && (!q || `${m.id} ${m.name} ${m.tags.join(' ')}`.toLowerCase().includes(q)));
}

// -----------------------------------------------------------------------------
// Sampling
// -----------------------------------------------------------------------------

export type MotionPose = { rotations: Record<string, Quat>; translation: [number, number, number] };

/** The pose at a (fractional) frame, slerped between samples; a loop wraps */
export function poseAtFrame(motion: Motion, frame: number): MotionPose {
  const n = motion.frames;
  const f = motion.loop ? ((frame % n) + n) % n : Math.max(0, Math.min(n - 1, frame));
  const a = Math.floor(f);
  const b = motion.loop ? (a + 1) % n : Math.min(n - 1, a + 1);
  const t = f - a;
  const rotations: Record<string, Quat> = {};
  for (const [bone, list] of Object.entries(motion.rotations)) rotations[bone] = t ? slerp(list[a], list[b], t) : list[a];
  const ta = motion.root.translation[a];
  const tb = motion.root.translation[b];
  return { rotations, translation: [ta[0] + (tb[0] - ta[0]) * t, ta[1] + (tb[1] - ta[1]) * t, ta[2] + (tb[2] - ta[2]) * t] };
}

/** The motion frame a sprite frame stands for: evenly spaced, a loop not repeating its first */
export function spriteFrameTime(motion: Motion, i: number, frames: number): number {
  const mode = motion.loop ? 'repeat' : 'play-once-and-stop';
  return frameProgress(i, frames, mode) * (motion.loop ? motion.frames : motion.frames - 1);
}

/** A sprite's frame count for a motion at a frame rate, within limits */
export function spriteFrames(motion: Motion, fps = 10, min = 4, max = 16): number {
  return Math.max(min, Math.min(max, Math.round((motion.frames / motion.fps) * fps)));
}

/** The sprite frames where a foot comes down: a contact range's first frame, in sprite frames */
export function spriteContacts(motion: Motion, frames: number): number[] {
  const span = motion.loop ? motion.frames : Math.max(1, motion.frames - 1);
  const out = new Set<number>();
  for (const ranges of [motion.contacts.leftFoot, motion.contacts.rightFoot]) {
    for (const [first] of ranges) out.add(Math.round((first / span) * frames) % frames);
  }
  return [...out].sort((a, b) => a - b);
}

/** Which feet are planted at a (fractional) motion frame */
export function plantedAt(motion: Motion, frame: number): ('leftFoot' | 'rightFoot')[] {
  const f = Math.round(frame) % motion.frames;
  return (['leftFoot', 'rightFoot'] as const).filter(foot => motion.contacts[foot].some(([a, b]) => f >= a && f <= b));
}

// -----------------------------------------------------------------------------
// Contacts, facing, in place
// -----------------------------------------------------------------------------

/** The hips' path with travel put back, in hip heights */
export function fullPath(motion: Motion): [number, number, number][] {
  const travel = motion.root.travel ?? [0, 0, 0];
  const n = motion.frames;
  return motion.root.translation.map((t, i) => {
    const k = n > 1 ? i / (n - 1) : 0;
    return [t[0] + travel[0] * k, t[1], t[2] + travel[2] * k];
  });
}

/**
 * Frame ranges with each foot planted, from the foot's height and speed on a
 * typical body: within 6% of a hip height of its lowest, moving slower than
 * half a hip height a second.
 */
export function detectContacts(motion: Motion): Motion['contacts'] {
  const body = defaultBody(1);
  const pathFull = fullPath(motion);
  const heights: Record<string, number[]> = { leftFoot: [], rightFoot: [] };
  const where: Record<string, number[][]> = { leftFoot: [], rightFoot: [] };
  for (let i = 0; i < motion.frames; i++) {
    const pose = poseAtFrame(motion, i);
    const f = fk(body, pose.rotations, pathFull[i]);
    for (const foot of ['leftFoot', 'rightFoot']) {
      const toes = foot === 'leftFoot' ? 'leftToes' : 'rightToes';
      const p = f.pos[foot];
      heights[foot].push(Math.min(p[1], f.pos[toes][1]));
      where[foot].push(p);
    }
  }
  const out: Motion['contacts'] = { leftFoot: [], rightFoot: [] };
  for (const foot of ['leftFoot', 'rightFoot'] as const) {
    const lowest = Math.min(...heights[foot]);
    const planted = heights[foot].map((h, i) => {
      const prev = where[foot][Math.max(0, i - 1)];
      const next = where[foot][Math.min(motion.frames - 1, i + 1)];
      const span = (Math.min(motion.frames - 1, i + 1) - Math.max(0, i - 1)) / motion.fps || 1 / motion.fps;
      const speed = Math.hypot(next[0] - prev[0], next[2] - prev[2]) / span;
      return h - lowest < 0.06 && speed < 0.5;
    });
    let start = -1;
    for (let i = 0; i <= planted.length; i++) {
      if (i < planted.length && planted[i]) {
        if (start < 0) start = i;
      } else if (start >= 0) {
        if (i - 1 - start >= 1) out[foot].push([start, i - 1]);
        start = -1;
      }
    }
  }
  return out;
}

/** Take out the straight-line travel from first to last frame (kept in root.travel), or put it back */
export function setInPlace(motion: Motion, inPlace: boolean): Motion {
  if (inPlace === motion.root.inPlace && (inPlace ? motion.root.travel : !motion.root.travel)) return motion;
  const n = motion.frames;
  const pathFull = fullPath(motion);
  if (!inPlace) return { ...motion, root: { inPlace: false, translation: pathFull } };
  const first = pathFull[0];
  const last = pathFull[n - 1];
  const travel: [number, number, number] = [last[0] - first[0], 0, last[2] - first[2]];
  const translation = pathFull.map((t, i) => {
    const k = n > 1 ? i / (n - 1) : 0;
    return [t[0] - first[0] - travel[0] * k, t[1], t[2] - first[2] - travel[2] * k] as [number, number, number];
  });
  return { ...motion, root: { inPlace: true, translation, travel } };
}

/** Turn the whole motion about +Y by degrees (its hips and path) */
export function turn(motion: Motion, degrees: number): Motion {
  if (!degrees) return motion;
  const q = rotY(degrees);
  const hips = motion.rotations.hips ?? Array.from({ length: motion.frames }, () => [...IDENTITY]);
  const r = (v: [number, number, number]) => rotate(q, v) as [number, number, number];
  return {
    ...motion,
    rotations: { ...motion.rotations, hips: hips.map(h => mul(q, h) as [number, number, number, number]) },
    root: { ...motion.root, translation: motion.root.translation.map(t => r(t)), ...(motion.root.travel ? { travel: r(motion.root.travel) } : {}) },
  };
}

/** Which way the hips face at a frame, degrees from +Z towards +X */
export function facingAt(motion: Motion, frame = 0): number {
  const q = motion.rotations.hips?.[frame] ?? IDENTITY;
  const f = rotate(q, [0, 0, 1]);
  return (Math.atan2(f[0], f[2]) * 180) / Math.PI;
}

// -----------------------------------------------------------------------------
// Editing (motion_edit)
// -----------------------------------------------------------------------------

export type MotionEdit = {
  /** keep frames first..last (0-based, inclusive) */
  trim?: [number, number];
  /** make it loop: cross-fade this many frames of its end into its start (0: only mark it a loop) */
  loop?: number | boolean;
  /** swap left and right */
  mirror?: boolean;
  /** play faster (2) or slower (0.5): the fps changes, not the samples */
  speed?: number;
  /** a new sample rate, keeping the duration */
  fps?: number;
  inPlace?: boolean;
  /** degrees about +Y; 'front' turns its first frame to face +Z */
  turn?: number | 'front';
  id?: string;
  name?: string;
  tags?: string[];
  addTags?: string[];
  removeTags?: string[];
};

function sliceMotion(motion: Motion, first: number, last: number): Motion {
  const keep = <T,>(list: T[]) => list.slice(first, last + 1);
  const pathFull = fullPath(motion);
  const sliced: Motion = {
    ...motion,
    frames: last - first + 1,
    loop: false,
    rotations: Object.fromEntries(Object.entries(motion.rotations).map(([b, l]) => [b, keep(l)])),
    root: { inPlace: false, translation: keep(pathFull) },
    contacts: { leftFoot: [], rightFoot: [] },
  };
  return motion.root.inPlace ? setInPlace(sliced, true) : sliced;
}

/** Cross-fade the last k frames over the first k: n − k frames that run into themselves */
function crossfadeLoop(motion: Motion, k: number): Motion {
  const n = motion.frames;
  if (k <= 0) return { ...motion, loop: true };
  if (k * 2 >= n) throw new Error(`A ${k}-frame cross-fade needs more than ${k * 2} frames; this motion has ${n}.`);
  const m = n - k;
  const rotations: Record<string, [number, number, number, number][]> = {};
  for (const [bone, list] of Object.entries(motion.rotations)) {
    rotations[bone] = Array.from({ length: m }, (_, i) => (i < k ? (slerp(list[m + i], list[i], (i + 0.5) / k) as [number, number, number, number]) : list[i]));
  }
  const pathFull = fullPath(motion);
  // the path's straight travel continues through the seam; only its wobble is blended
  const translation = Array.from({ length: m }, (_, i) => {
    if (i >= k) return pathFull[i];
    const w = (i + 0.5) / k;
    const tail = pathFull[m + i];
    const head = pathFull[i];
    const shift = [pathFull[m][0] - pathFull[0][0], 0, pathFull[m][2] - pathFull[0][2]];
    return [tail[0] - shift[0] + (head[0] - tail[0] + shift[0]) * w, tail[1] + (head[1] - tail[1]) * w, tail[2] - shift[2] + (head[2] - tail[2] + shift[2]) * w] as [number, number, number];
  });
  const looped: Motion = { ...motion, frames: m, loop: true, rotations, root: { inPlace: false, translation } };
  return motion.root.inPlace ? setInPlace(looped, true) : looped;
}

/** How far a loop jumps at its seam: the largest bone turn between the last frame and the first, degrees */
export function seamError(motion: Motion): number {
  let worst = 0;
  for (const list of Object.values(motion.rotations)) {
    const d = mul(conj(list[list.length - 1]), list[0]);
    worst = Math.max(worst, (2 * Math.acos(Math.min(1, Math.abs(d[3]))) * 180) / Math.PI);
  }
  return Math.round(worst * 10) / 10;
}

function mirrorMotion(motion: Motion): Motion {
  // a mirror across the x = 0 plane: (x, y, z, w) → (x, −y, −z, w), and left ↔ right
  const flip = (q: number[]) => [q[0], -q[1], -q[2], q[3]] as [number, number, number, number];
  const rotations: Record<string, [number, number, number, number][]> = {};
  for (const [bone, list] of Object.entries(motion.rotations)) rotations[mirrorName(bone)] = list.map(flip);
  const neg = (t: [number, number, number]) => [-t[0], t[1], t[2]] as [number, number, number];
  return {
    ...motion,
    rotations,
    root: { ...motion.root, translation: motion.root.translation.map(neg), ...(motion.root.travel ? { travel: neg(motion.root.travel) } : {}) },
    contacts: { leftFoot: motion.contacts.rightFoot, rightFoot: motion.contacts.leftFoot },
  };
}

function resample(motion: Motion, fps: number): Motion {
  const seconds = (motion.loop ? motion.frames : motion.frames - 1) / motion.fps;
  const frames = Math.max(2, Math.round(seconds * fps) + (motion.loop ? 0 : 1));
  const span = motion.loop ? motion.frames : motion.frames - 1;
  const poses = Array.from({ length: frames }, (_, i) => poseAtFrame(motion, (i / (motion.loop ? frames : frames - 1)) * span));
  const pathFull = fullPath(motion);
  const translation = Array.from({ length: frames }, (_, i) => {
    const t = (i / (motion.loop ? frames : frames - 1)) * span;
    const a = Math.min(Math.floor(t), motion.frames - 1);
    const b = Math.min(a + 1, motion.frames - 1);
    const k = t - a;
    return [0, 1, 2].map(c => pathFull[a][c] + (pathFull[b][c] - pathFull[a][c]) * k) as [number, number, number];
  });
  const out: Motion = {
    ...motion,
    fps,
    frames,
    rotations: Object.fromEntries(Object.keys(motion.rotations).map(b => [b, poses.map(p => p.rotations[b] as [number, number, number, number])])),
    root: { inPlace: false, translation },
  };
  const placed = motion.root.inPlace ? setInPlace(out, true) : out;
  return { ...placed, contacts: detectContacts(placed) };
}

/** Apply edits in a fixed order: trim, loop, mirror, turn, speed, fps, in place, then names and tags */
export function editMotion(motion: Motion, edit: MotionEdit): { motion: Motion; notes: string[] } {
  const notes: string[] = [];
  let m = motion;
  if (edit.trim) {
    const [a, b] = edit.trim;
    if (a < 0 || b >= m.frames || a >= b) throw new Error(`trim [${a}, ${b}] is outside frames 0–${m.frames - 1}`);
    m = sliceMotion(m, a, b);
    m = { ...m, contacts: detectContacts(m) };
    notes.push(`trimmed to frames ${a}–${b}`);
  }
  if (edit.loop !== undefined && edit.loop !== false) {
    const before = seamError(m);
    m = crossfadeLoop(m, edit.loop === true ? 0 : edit.loop);
    m = { ...m, contacts: detectContacts(m) };
    notes.push(`loops (seam ${before}° before, ${seamError(m)}° after)`);
  } else if (edit.loop === false && m.loop) {
    m = { ...m, loop: false };
    notes.push('no longer loops');
  }
  if (edit.mirror) {
    m = mirrorMotion(m);
    notes.push('mirrored');
  }
  if (edit.turn !== undefined) {
    const by = edit.turn === 'front' ? -facingAt(m, 0) : edit.turn;
    m = turn(m, by);
    notes.push(`turned ${Math.round(by)}°`);
  }
  if (edit.speed) {
    m = { ...m, fps: m.fps * edit.speed };
    notes.push(`${edit.speed}× speed`);
  }
  if (edit.fps && edit.fps !== m.fps) {
    m = resample(m, edit.fps);
    notes.push(`resampled at ${edit.fps} fps`);
  }
  if (edit.inPlace !== undefined) m = setInPlace(m, edit.inPlace);
  if (edit.id) m = { ...m, id: edit.id };
  if (edit.name !== undefined) m = { ...m, name: edit.name };
  let tags = edit.tags ?? m.tags;
  if (edit.addTags) tags = [...new Set([...tags, ...edit.addTags])];
  if (edit.removeTags) tags = tags.filter(t => !edit.removeTags!.includes(t));
  return { motion: { ...m, tags }, notes };
}

/**
 * Clean an imported motion: face +Z on its first frame, travel taken out,
 * contacts found. Called by every importer.
 */
export function finishImport(motion: Motion, opts: { face?: boolean; inPlace?: boolean } = {}): Motion {
  let m = motion;
  if (opts.face !== false) m = turn(m, -facingAt(m, 0));
  m = setInPlace({ ...m, root: { ...m.root, inPlace: false } }, opts.inPlace ?? true);
  return { ...m, contacts: detectContacts(m) };
}

// -----------------------------------------------------------------------------
// Phase 3's side-view motions as 3D ones
// -----------------------------------------------------------------------------

/** 2D bones on the humanoid skeleton → the VRM bone whose world turn they set, and which way it points at rest */
const FROM_2D: Record<string, { bone: string; rest: number; hang?: string }> = {
  torso: { bone: 'spine', rest: -90 },
  head: { bone: 'neck', rest: -90 },
  upperarm_l: { bone: 'leftUpperArm', rest: 90, hang: 'leftUpperArm' },
  forearm_l: { bone: 'leftLowerArm', rest: 90, hang: 'leftUpperArm' },
  upperarm_r: { bone: 'rightUpperArm', rest: 90, hang: 'rightUpperArm' },
  forearm_r: { bone: 'rightLowerArm', rest: 90, hang: 'rightUpperArm' },
  thigh_l: { bone: 'leftUpperLeg', rest: 90 },
  shin_l: { bone: 'leftLowerLeg', rest: 90 },
  thigh_r: { bone: 'rightUpperLeg', rest: 90 },
  shin_r: { bone: 'rightLowerLeg', rest: 90 },
};

/** Leg length (hip joint to ankle) in hip heights, on the default body: root.x and root.y are in leg lengths */
const LEG_IN_HIP_HEIGHTS = 0.89;

/**
 * A side-view skeleton motion (§6.6) as a 3D one: a side-view angle is a turn
 * about the body's left–right axis (x), measured from where the bone points at
 * rest. Arms hang as in STAND. The skeleton must be the humanoid template's.
 */
export function motionFrom2D(skeleton: Skeleton, name: string, animation: SkeletonAnimation, fps = 30): Motion {
  const missing = Object.keys(FROM_2D).filter(b => !skeleton.bones.some(x => x.name === b));
  if (missing.length) throw new Error(`Skeleton "${skeleton.id}" isn't the humanoid template (no ${missing.join(', ')}), so its motions can't become 3D ones.`);
  const loops = animation.mode === 'repeat';
  const frames = Math.max(2, Math.round(animation.duration * fps));
  const rotations: Record<string, [number, number, number, number][]> = Object.fromEntries(BONE_NAMES.map(b => [b, []]));
  const translation: [number, number, number][] = [];
  for (let i = 0; i < frames; i++) {
    const pose = poseAt(skeleton, animation, loops ? i / frames : i / (frames - 1));
    // world angles in the side view, as forward kinematics adds them
    const world: Record<string, number> = {};
    for (const b of skeleton.bones) world[b.name] = (b.parent ? world[b.parent] : 0) + (pose.angles[b.name] ?? b.angle);
    const W: Record<string, Quat> = {};
    for (const [b2, { bone, rest, hang }] of Object.entries(FROM_2D)) {
      const turnX = rotX(world[b2] - rest);
      // arms hang as in STAND, then swing forward and back about x
      W[bone] = hang ? mul(turnX, STAND[hang]) : turnX;
    }
    // bones the side view doesn't move follow their parent
    for (const [bone, parent] of Object.entries(PARENT)) {
      if (!W[bone]) W[bone] = parent ? W[parent] ?? IDENTITY : IDENTITY;
    }
    for (const bone of BONE_NAMES) {
      const parent = PARENT[bone];
      const local = parent ? mul(conj(W[parent]), W[bone]) : W[bone];
      rotations[bone].push(normalize(local) as [number, number, number, number]);
    }
    // root.x forward, root.y down, in leg lengths
    translation.push([0, 1 - pose.rootY * LEG_IN_HIP_HEIGHTS, pose.rootX * LEG_IN_HIP_HEIGHTS]);
  }
  const motion: Motion = Motion.parse({
    id: name,
    name: `${skeleton.id}/${name}`,
    fps,
    frames,
    loop: loops,
    root: { inPlace: true, translation },
    rotations,
    source: { kind: 'skeleton', note: `side-view motion ${name} of skeleton ${skeleton.id}`, redistributable: true },
    tags: ['skeleton'],
  });
  return { ...motion, contacts: detectContacts(motion) };
}

// -----------------------------------------------------------------------------
// Edit history (motions/.history/<id>.json): undo, redo and revert
// -----------------------------------------------------------------------------

const historyFile = (project: Project | undefined, id: string, where: Where) => path.join(dirOf(project, where), '.history', `${id}.json`);
const fileHash = (file: string) => crypto.createHash('sha1').update(fs.readFileSync(file)).digest('hex');

/** A motion's edit history; undefined when it has none, or its file has changed since (imported again, or edited by hand) */
export function readHistory(project: Project | undefined, id: string, where: Where): MotionHistory | undefined {
  const file = historyFile(project, id, where);
  const motion = motionFile(project, id, where);
  if (!fs.existsSync(file) || !fs.existsSync(motion)) return undefined;
  try {
    const history = MotionHistory.parse(JSON.parse(fs.readFileSync(file, 'utf8')));
    return history.head === fileHash(motion) ? history : undefined;
  } catch {
    return undefined;
  }
}

/** Save a history for the motion file as it is now */
function writeHistory(project: Project | undefined, id: string, where: Where, history: Omit<MotionHistory, 'head'>) {
  writeAtomic(historyFile(project, id, where), JSON.stringify({ ...history, head: fileHash(motionFile(project, id, where)) }) + '\n');
}

/** Drop a motion's history: it was imported again, or deleted */
export function forgetHistory(project: Project | undefined, id: string, where: Where) {
  fs.rmSync(historyFile(project, id, where), { force: true });
}

/** The original with these steps replayed, each compacted as editStoredMotion saved it: the file the last step wrote */
function replay(original: Motion, steps: MotionHistory['steps'], id: string): Motion {
  let m = original;
  for (const s of steps) m = stored(editMotion(m, s.edit).motion);
  return { ...m, id };
}

export type MotionHistorySummary = {
  /** applied edits, oldest first */
  steps: string[];
  /** undone edits, the next to redo first */
  undone: string[];
};

const describe = (entry: MotionHistory['steps'][number]) => entry.notes.join('; ');

/** What can be undone and redone */
export function historySummary(project: Project | undefined, id: string, where: Where): MotionHistorySummary {
  const history = readHistory(project, id, where);
  return { steps: history?.steps.map(describe) ?? [], undone: history ? [...history.undone].reverse().map(describe) : [] };
}

/** motion_edit: edit a stored motion in place (the game's copy first), or save the result under a new id. Each change is kept in its history. */
export function editStoredMotion(project: Project | undefined, opts: MotionEdit & { id: string; where?: Where; newId?: string; saveAs?: string }): { motion: Motion; where: Where; notes: string[] } {
  const where = opts.where ?? hasMotion(project, opts.id);
  if (!where) return { ...getMotion(project, opts.id), notes: [] };
  const motion = readMotion(motionFile(project, opts.id, where));
  const { id: _id, where: _w, newId, saveAs, ...rest } = opts;
  const step = Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined)) as MotionEditStep;
  const r = editMotion(motion, step);
  const id = saveAs ?? newId ?? opts.id;
  const changed = JSON.stringify(stored(r.motion)) !== JSON.stringify(stored(motion));
  const before = readHistory(project, opts.id, where);
  const history = before ?? { version: 1 as const, original: motion, steps: [], undone: [] };
  const notes = r.notes.length ? r.notes : [step.name !== undefined && step.tags === undefined && !step.addTags && !step.removeTags ? `named "${step.name}"` : 'tags changed'];
  const next = changed ? { ...history, steps: [...history.steps, { edit: step, notes, at: new Date().toISOString() }], undone: [] } : history;
  saveMotion(project, { ...r.motion, id }, where);
  if (newId && newId !== opts.id && !saveAs) {
    fs.rmSync(motionFile(project, opts.id, where));
    forgetHistory(project, opts.id, where);
  }
  if (changed || before) writeHistory(project, id, where, next);
  if (project) project.record({ op: 'motion_edit', note: `${opts.id}${saveAs ? ` → ${saveAs}` : newId ? ` → ${newId}` : ''} (${where}): ${r.notes.join('; ') || 'names and tags'}`, affectsExport: false });
  return { motion: readMotion(motionFile(project, id, where)), where, notes: [...r.notes, ...(saveAs ? [`saved as ${saveAs}`] : newId ? [`renamed ${newId}`] : [])] };
}

export type HistoryAction = 'undo' | 'redo' | 'revert';

/** Step a motion's edits back or forward, or revert it to its original (which redo then steps forward from) */
export function stepHistory(project: Project | undefined, id: string, action: HistoryAction, at?: Where): { motion: Motion; where: Where; notes: string[] } {
  const where = at ?? hasMotion(project, id) ?? getMotion(project, id).where;
  if (!fs.existsSync(motionFile(project, id, where))) throw new Error(`No motion "${id}" in the ${where}.`);
  const history = readHistory(project, id, where);
  let steps = history?.steps ?? [];
  let undone = history?.undone ?? [];
  let note: string;
  if (action === 'redo') {
    const next = undone.at(-1);
    if (!history || !next) throw new Error(`Nothing to redo on "${id}".`);
    undone = undone.slice(0, -1);
    steps = [...steps, next];
    note = `redid: ${describe(next)}`;
  } else {
    const last = steps.at(-1);
    if (!history || !last) throw new Error(`Nothing to ${action} on "${id}": it hasn't been edited since it was imported${history ? ', or every edit is undone' : ' (or since its file last changed)'}.`);
    if (action === 'undo') {
      steps = steps.slice(0, -1);
      undone = [...undone, last];
      note = `undid: ${describe(last)}`;
    } else {
      undone = [...undone, ...[...steps].reverse()];
      note = steps.length === 1 ? 'reverted to its original (1 edit undone; redo puts it back)' : `reverted to its original (${steps.length} edits undone; redo puts them back one at a time)`;
      steps = [];
    }
  }
  writeStored(project, replay(history.original, steps, id), where);
  writeHistory(project, id, where, { ...history, steps, undone });
  if (project) project.record({ op: 'motion_edit', note: `${id} (${where}): ${note}`, affectsExport: false });
  return { motion: readMotion(motionFile(project, id, where)), where, notes: [note] };
}

/** motion_delete: remove a motion (the game's copy first, unless where says) and its history */
export function deleteMotion(project: Project | undefined, id: string, at?: Where): { where: Where; notes: string[] } {
  const where = at ?? hasMotion(project, id);
  if (!where || !fs.existsSync(motionFile(project, id, where))) throw new Error(`No motion "${id}" in ${at ? `the ${at}` : `${project ? 'art/motions/ or ' : ''}the library`}.`);
  fs.rmSync(motionFile(project, id, where));
  forgetHistory(project, id, where);
  const notes: string[] = [];
  const still = hasMotion(project, id);
  if (still === 'library') notes.push("The library's copy is still there, and is what this game now sees.");
  else if (still === 'project') notes.push("This game's copy is still there.");
  if (project && !still) {
    const used = project.listAssets().flatMap(a =>
      Object.entries(a.animations)
        .filter(([, spec]) => spec.motion?.id === id || spec.rendered?.motion === id)
        .map(([name]) => `${a.id}/${name}`)
    );
    if (used.length) notes.push(`Drawn from it: ${used.join(', ')}. Their frames stay, but redrawing them needs the motion back.`);
  }
  if (project) project.record({ op: 'motion_delete', note: `${id} deleted from the ${where}`, affectsExport: false });
  return { where, notes };
}
