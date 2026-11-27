import crypto from 'node:crypto';
import { NeedsConfirmation } from './confirm.js';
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
  notes?: string;
  /** made by motion_edit { saveAs } from this motion */
  from?: string;
  /** a loop's seam, in typical steps (above 1.5 it visibly jumps) */
  seamSteps?: number;
  /** a loop that holds part of a stride too many or too few (strideReport) */
  strideSkips?: string;
};

export function summarise(motion: Motion, where: MotionSummary['where']): MotionSummary {
  return {
    id: motion.id,
    name: motion.name,
    where,
    frames: motion.frames,
    fps: Math.round(motion.fps * 1000) / 1000,
    seconds: Math.round(motionSeconds(motion) * 100) / 100,
    loop: motion.loop,
    tags: motion.tags,
    source: motion.source,
    ...(motion.notes ? { notes: motion.notes } : {}),
    ...(motion.loop && motion.frames > 2 ? { seamSteps: round2(seamReport(motion).steps) } : {}),
    ...(() => {
      const stride = strideReport(motion);
      return stride?.skips ? { strideSkips: stride.why } : {};
    })(),
  };
}

const round2 = (v: number) => Math.round(v * 100) / 100;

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
        const from = readHistory(project, m.id, where)?.from;
        out.set(m.id, { ...summarise(m, out.has(m.id) ? 'both' : where), ...(from ? { from } : {}) });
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

/**
 * The frames a motion's time runs over: a loop's n, a one-shot's n − 1. A loop
 * whose last frame repeats its first (seen live: Mixamo's 32-frame walk is a
 * 31-frame cycle with frame 31 a copy of frame 0) runs over n − 1, so the copy
 * isn't shown twice.
 */
export function loopSpan(motion: Motion): number {
  if (!motion.loop) return Math.max(1, motion.frames - 1);
  return duplicateEnd(motion) ? motion.frames - 1 : motion.frames;
}

/** A motion's length in seconds, as it plays */
export function motionSeconds(motion: Motion): number {
  return loopSpan(motion) / motion.fps;
}

/** The motion frame a sprite frame stands for: evenly spaced, a loop not repeating its first */
export function spriteFrameTime(motion: Motion, i: number, frames: number): number {
  const mode = motion.loop ? 'repeat' : 'play-once-and-stop';
  return frameProgress(i, frames, mode) * loopSpan(motion);
}

/** A sprite's frame count for a motion at a frame rate, within limits */
export function spriteFrames(motion: Motion, fps = 10, min = 4, max = 16): number {
  return Math.max(min, Math.min(max, Math.round((motion.frames / motion.fps) * fps)));
}

/** The sprite frames where a foot comes down: a contact range's first frame, in sprite frames */
export function spriteContacts(motion: Motion, frames: number): number[] {
  const span = loopSpan(motion);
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
  /** keep one whole cycle: the best one found (true), or frames start … start + period − 1; what's left of the seam is spread across it */
  cycle?: true | { start: number; period: number };
  /** make it loop: cross-fade this many frames of its end into its start (0: only mark it a loop) */
  loop?: number | boolean;
  /** swap left and right */
  mirror?: boolean;
  /** degrees about +Y; 'front' turns its first frame to face +Z */
  turn?: number | 'front';
  /** bone → how much of its constant (mean) turn to keep, 0–1; its swing is kept */
  neutralise?: Record<string, number>;
  /** play faster (2) or slower (0.5): the fps changes, not the samples */
  speed?: number;
  /** seconds it should last (a loop: one cycle): the fps changes, not the samples */
  duration?: number;
  /** resample to exactly this many frames, keeping the length */
  frames?: number;
  /** a new sample rate, keeping the duration */
  fps?: number;
  inPlace?: boolean;
  id?: string;
  name?: string;
  notes?: string;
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
  for (const list of Object.values(motion.rotations)) worst = Math.max(worst, angleBetween(list[list.length - 1], list[0]));
  return Math.round(((worst * 180) / Math.PI) * 10) / 10;
}

// -----------------------------------------------------------------------------
// Measuring a motion: steps, seams, cycles and drift (QA round, 22 Nov 2026)
// -----------------------------------------------------------------------------

/** The angle between two rotations, radians */
function angleBetween(a: Quat, b: Quat): number {
  const d = Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3]);
  return 2 * Math.acos(Math.min(1, d));
}

/** A hip height of root movement weighs as much as this many radians of bone turn (5 worked in the QA round) */
export const ROOT_WEIGHT = 5;

/**
 * How unlike two frames' poses are: every bone's turn between them (radians,
 * summed) plus the hips' move (hip heights × ROOT_WEIGHT). In place, the hips
 * count on every axis; with travel left in, only their height.
 */
export function poseDistance(motion: Motion, i: number, j: number): number {
  return turnDistance(motion, i, j) + ROOT_WEIGHT * rootDistance(motion, i, j);
}

/** Every bone's turn between two frames, radians, summed */
export function turnDistance(motion: Motion, i: number, j: number): number {
  let d = 0;
  for (const list of Object.values(motion.rotations)) d += angleBetween(list[i], list[j]);
  return d;
}

/** The hips' move between two frames, hip heights: every axis in place, else height only */
export function rootDistance(motion: Motion, i: number, j: number): number {
  const a = motion.root.translation[i];
  const b = motion.root.translation[j];
  return motion.root.inPlace ? Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) : Math.abs(a[1] - b[1]);
}

/** A hips' step smaller than this (hip heights) is still a step when judging a seam: an idle's hips barely move, and a 1 cm jump isn't a hitch */
const MIN_ROOT_STEP = 0.015;

type Step = { step: number; turn: number; root: number; degrees: number };
const stepCache = new WeakMap<Motion, Step>();

/** A typical step between neighbouring frames (medians): the whole pose distance, its turn and hips parts, and the largest bone turn in degrees */
export function typicalStep(motion: Motion): Step {
  const hit = stepCache.get(motion);
  if (hit) return hit;
  const steps: number[] = [];
  const turns: number[] = [];
  const roots: number[] = [];
  const degrees: number[] = [];
  for (let i = 0; i + 1 < motion.frames; i++) {
    steps.push(poseDistance(motion, i, i + 1));
    turns.push(turnDistance(motion, i, i + 1));
    roots.push(rootDistance(motion, i, i + 1));
    let worst = 0;
    for (const list of Object.values(motion.rotations)) worst = Math.max(worst, angleBetween(list[i], list[i + 1]));
    degrees.push((worst * 180) / Math.PI);
  }
  const out = { step: median(steps), turn: median(turns), root: median(roots), degrees: median(degrees) };
  stepCache.set(motion, out);
  return out;
}

const median = (xs: number[]) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/** The last frame repeats the first (within a quarter of a step): a loop over every frame shows that pose twice */
export function duplicateEnd(motion: Motion): boolean {
  if (motion.frames < 4) return false;
  // by the bones alone: the hips may drift on top (QA: Mixamo's walk repeats its first pose within 1.6°, while the hips sink 0.09)
  const { turn } = typicalStep(motion);
  return turn > 0 && turnDistance(motion, motion.frames - 1, 0) < 0.25 * turn;
}

export type SeamReport = {
  /** the largest bone turn from the last frame to the first, degrees */
  degrees: number;
  /** how far the hips' height jumps there, hip heights */
  height: number;
  /** the jump against a typical step, the bones' and the hips' each against their own (the worse of the two): about 1 is seamless, above 1.5 it shows */
  steps: number;
  /** a typical step's largest bone turn, degrees */
  stepDegrees: number;
  /** the last frame repeats the first */
  duplicate: boolean;
};

/** How a loop's seam compares with its own steps (QA: 14° is two steps of a slow carry and less than one of a run) */
export function seamReport(motion: Motion): SeamReport {
  const n = motion.frames;
  const { turn, root, degrees } = typicalStep(motion);
  const duplicate = duplicateEnd(motion);
  // with its last frame a copy of the first, the loop plays to the frame before it (loopSpan)
  const last = duplicate ? n - 2 : n - 1;
  const t = turnDistance(motion, last, 0);
  // the hips against their own step: summed with the bones, a 0.09 hip-height jump looked like half a step, and it was the hitch
  const r = rootDistance(motion, last, 0) / Math.max(root, MIN_ROOT_STEP);
  return {
    degrees: seamError(motion),
    height: round3(Math.abs(motion.root.translation[last][1] - motion.root.translation[0][1])),
    steps: round2(Math.max(turn > 0 ? t / turn : t > 0 ? Infinity : 0, r)),
    stepDegrees: Math.round(degrees * 10) / 10,
    duplicate,
  };
}

/**
 * Before drawing from a looping motion: a seam that jumps more than
 * SEAM_WARN_STEPS typical steps refuses a paid call unless it's accepted
 * (QA: two paid rounds went to motions with bad seams), and is a warning for
 * a free one.
 */
export function checkSeam(motion: Motion, opts: { paid: boolean; accept?: boolean }): string | undefined {
  if (!motion.loop || motion.frames < 4) return undefined;
  const r = seamReport(motion);
  const stride = strideReport(motion);
  if (r.steps <= SEAM_WARN_STEPS && !stride?.skips) return undefined;
  const message =
    r.steps > SEAM_WARN_STEPS
      ? `"${motion.id}" jumps at its loop seam: ${describeSeam(r)}. motion_edit { cycle: true } keeps one whole cycle and spreads what's left of the seam across it.`
      : `"${motion.id}" loops cleanly but skips part of a stride: ${stride!.why}. motion_edit { cycle: true } keeps one whole cycle.`;
  if (opts.paid && !opts.accept) throw new NeedsConfirmation(message, 'acceptSeam', `${message}\n\nSend it to the provider as it is anyway?`, 'Nothing was sent; pass acceptSeam: true to use it as it is.');
  return message;
}

const round3 = (v: number) => Math.round(v * 1000) / 1000;

/** The seam as words: "14° on the worst bone, hips jump 0.09: 2.1 steps (a step is about 7°)" */
export function describeSeam(r: SeamReport): string {
  if (r.duplicate) return `the last frame repeats the first, so it plays to the frame before (seam ${r.steps} typical steps); motion_edit { cycle: true } drops the copy`;
  return `${r.degrees}° on the worst bone${r.height >= 0.01 ? `, the hips jump ${r.height} hip heights` : ''}: ${r.steps} typical steps (a step is about ${r.stepDegrees}°)`;
}

/** Seams above this many typical steps show as a hitch */
export const SEAM_WARN_STEPS = 1.5;

export type Cycle = {
  start: number;
  period: number;
  /** how far frame start + period is from frame start, in typical steps (0: the pose comes back exactly) */
  score: number;
};

/**
 * Where the motion repeats itself: for each period, the start whose pose comes
 * back closest a period later, best first. A whole number of cycles of a walk
 * scores near 0, a frame off about 1. A period that's a multiple of a shorter
 * one scoring nearly as well gives way to the shorter.
 */
export function findCycles(motion: Motion, opts: { minPeriod?: number; maxPeriod?: number; limit?: number } = {}): Cycle[] {
  const n = motion.frames;
  const { step } = typicalStep(motion);
  if (n < 6 || !(step > 0)) return [];
  const minP = Math.max(4, opts.minPeriod ?? Math.ceil(n / 8));
  const maxP = Math.min(n - 1, opts.maxPeriod ?? n - 1);
  const best: Cycle[] = [];
  for (let P = minP; P <= maxP; P++) {
    let top: Cycle | undefined;
    for (let a = 0; a + P <= n - 1; a++) {
      const score = poseDistance(motion, a, a + P) / step;
      if (!top || score < top.score) top = { start: a, period: P, score };
    }
    if (top) best.push(top);
  }
  // a loop's own length: its frames can't show the wrap, but its seam can (about a step is seamless). Without
  // this, a clean 24-frame loop lost two frames to a near-miss at 22 (seen on the Motions page)
  if (motion.loop) best.push({ start: 0, period: n, score: Math.max(0, seamReport(motion).steps - 1) });
  // a local minimum per run of periods: P ± 1 around a true period only score about a step
  const minima = best.filter((c, i) => (i === 0 || c.score <= best[i - 1].score) && (i === best.length - 1 || c.score <= best[i + 1].score));
  minima.sort((a, b) => a.score - b.score);
  const top = minima[0];
  if (top) {
    // two cycles score like one, or a little better when the hips drift: prefer the shorter (QA: walking-carrying's 43-frame stride over 86)
    const shorter = minima.filter(c => c.period <= top.period * 0.6 && c.score <= Math.max(top.score * 1.5 + 0.25, top.score + 0.75)).sort((a, b) => a.period - b.period)[0];
    if (shorter) minima.splice(minima.indexOf(shorter), 1), minima.unshift(shorter);
  }
  return minima.slice(0, opts.limit ?? 5).map(c => ({ ...c, score: round2(c.score) }));
}

export type MotionFacts = {
  seam?: SeamReport;
  /** the best cycle found, if one scores under a step */
  cycle?: Cycle;
  /** per cycle: how far the hips' height drifts (hip heights), and the bone whose pose drifts most (degrees) */
  drift?: { height: number; bone?: { name: string; degrees: number } };
  /** a loop: whether it holds whole strides */
  stride?: StrideReport;
};

/** What motion_get and motion_list say about a motion's timing: its seam, its cycle and its drift */
export function motionFacts(motion: Motion): MotionFacts {
  const out: MotionFacts = {};
  if (motion.loop && motion.frames > 2) out.seam = seamReport(motion);
  const stride = strideReport(motion);
  if (stride) out.stride = stride;
  const cycle = findCycles(motion, { limit: 1 })[0];
  if (cycle && cycle.score < 1) {
    out.cycle = cycle;
    const P = cycle.period;
    if (P >= motion.frames) return out;
    const pairs = motion.frames - P;
    let height = 0;
    for (let a = 0; a < pairs; a++) height += motion.root.translation[a + P][1] - motion.root.translation[a][1];
    let worst: { name: string; degrees: number } | undefined;
    for (const [name, list] of Object.entries(motion.rotations)) {
      let sum = 0;
      for (let a = 0; a < pairs; a++) sum += angleBetween(list[a], list[a + P]);
      const degrees = ((sum / pairs) * 180) / Math.PI;
      if (!worst || degrees > worst.degrees) worst = { name, degrees: Math.round(degrees * 10) / 10 };
    }
    out.drift = { height: round3(height / pairs), ...(worst ? { bone: worst } : {}) };
  }
  return out;
}

// -----------------------------------------------------------------------------
// Loops that skip part of a stride (Phase 18 step 7)
// -----------------------------------------------------------------------------

export type StrideReport = {
  /** the cycles the loop holds, when it repeats inside itself (a whole number is right) */
  cycles?: number;
  period?: number;
  /** part of a stride is missing or doubled: the seam can be clean and the walk still limp */
  skips: boolean;
  why?: string;
};

/**
 * Whether a loop holds a whole number of strides. A cross-faded loop can have
 * a clean seam and still drop part of a cycle (QA, 22 Nov 2026: cw-a held 1.4
 * steps). Two checks: the loop's length against the period it repeats on
 * inside itself, and its foot-downs, which in a whole stride alternate left
 * and right at an even beat, the one across the seam included.
 */
export function strideReport(motion: Motion): StrideReport | undefined {
  if (!motion.loop || motion.frames < 8) return undefined;
  const n = loopSpan(motion);
  const inner = findCycles(motion, { limit: 5 }).find(c => c.period < n - 1 && c.score < 1);
  if (inner && inner.period <= n * 0.8) {
    const cycles = round2(n / inner.period);
    const off = Math.abs(cycles - Math.round(cycles));
    if (off > 0.15) {
      return { cycles, period: inner.period, skips: true, why: `it repeats every ${inner.period} frames and the loop is ${n}: ${cycles} cycles, so ${Math.round(off * 100)}% of a cycle is ${cycles % 1 < 0.5 ? 'doubled' : 'missing'}` };
    }
  }
  // foot-downs, a plant running through the seam counted once
  const events: { foot: 'L' | 'R'; at: number }[] = [];
  for (const [foot, ranges] of [['L', motion.contacts.leftFoot], ['R', motion.contacts.rightFoot]] as const) {
    const ends = ranges.map(r => r[1]);
    for (const [a] of ranges) {
      if (a === 0 && ends.some(e => e >= n - 1)) continue;
      // a plant running through the seam starts in the tail: its head at frame 0 is skipped
      events.push({ foot, at: a });
    }
  }
  events.sort((x, y) => x.at - y.at);
  const feet = new Set(events.map(e => e.foot));
  const base = inner && inner.period <= n * 0.8 ? { cycles: round2(n / inner.period), period: inner.period } : {};
  if (feet.size < 2 || events.length < 3) return { ...base, skips: false };
  for (let i = 0; i < events.length; i++) {
    const a = events[i];
    const b = events[(i + 1) % events.length];
    if (a.foot === b.foot) {
      const where = i === events.length - 1 ? 'across the seam' : `at frames ${a.at} and ${b.at}`;
      return { ...base, skips: true, why: `the ${a.foot === 'L' ? 'left' : 'right'} foot comes down twice in a row ${where}` };
    }
  }
  const gaps = events.map((e, i) => (i + 1 < events.length ? events[i + 1].at - e.at : events[0].at + n - e.at));
  const seam = gaps[gaps.length - 1];
  const typical = median(gaps.slice(0, -1));
  if (typical > 0 && (seam < typical * 0.6 || seam > typical * 1.6)) {
    return { ...base, skips: true, why: `the step across the seam is ${seam} frames and the others about ${Math.round(typical)}` };
  }
  return { ...base, skips: false };
}

// -----------------------------------------------------------------------------
// Blending one motion into the next (Phase 18 step 1)
// -----------------------------------------------------------------------------

/** How unlike two sampled poses are: every bone's turn between them, radians, summed */
function poseGap(a: MotionPose, b: MotionPose): number {
  let d = 0;
  for (const bone of new Set([...Object.keys(a.rotations), ...Object.keys(b.rotations)])) d += angleBetween((a.rotations[bone] ?? IDENTITY) as Quat, (b.rotations[bone] ?? IDENTITY) as Quat);
  return d;
}

export type BlendOptions = {
  /** frames the cross-fade lasts, at the first motion's fps (default about a third of a second) */
  frames?: number;
  /** the first motion's frame where the fade starts (a one-shot's default: its last `frames` frames; a loop's: 0, a cycle on) */
  at?: number;
  /** the second motion's frame the fade runs into; default: a loop's frame whose pose is closest to the first's (so the feet agree), a one-shot's first */
  toFrame?: number;
  /** 'transition' (default): the fade alone; 'all': the first motion up to the fade, the fade, then the second to its end */
  include?: 'transition' | 'all';
  id: string;
  name?: string;
};

export type BlendResult = { motion: Motion; notes: string[]; /** the second motion's frame the game plays on from */ continueAt: number };

/**
 * A transition from one motion into another (walk into carry-walk): over n
 * frames, each bone slerps from the first motion's pose to the second's with a
 * smooth weight, both still playing (a one-shot is held at its end or start).
 * Into a loop, it lands on the phase closest to the first motion's, so the
 * stride carries on; the result says which frame of the second to go on from.
 */
export function blendMotions(from: Motion, to: Motion, opts: BlendOptions): BlendResult {
  const k = Math.max(2, Math.round(opts.frames ?? from.fps / 3));
  const ratio = to.fps / from.fps;
  const spanA = loopSpan(from);
  if (!from.loop && k > from.frames) throw new Error(`A ${k}-frame blend is longer than "${from.id}" (${from.frames} frames).`);
  const a0 = opts.at ?? (from.loop ? 0 : from.frames - k);
  if (a0 < 0 || (!from.loop && a0 > from.frames - 1)) throw new Error(`at: ${a0} is outside "${from.id}"'s frames 0–${from.frames - 1}`);
  const sampleA = (i: number) => poseAtFrame(from, from.loop ? (a0 + i) % spanA : Math.min(from.frames - 1, a0 + i));
  const spanB = loopSpan(to);
  const notes: string[] = [];
  let b0: number;
  if (opts.toFrame !== undefined) {
    if (opts.toFrame < 0 || opts.toFrame > to.frames - 1) throw new Error(`toFrame: ${opts.toFrame} is outside "${to.id}"'s frames 0–${to.frames - 1}`);
    b0 = opts.toFrame;
  } else if (to.loop) {
    // the phase whose pose at the fade's end is closest to where the first motion is heading
    const end = sampleA(k - 1);
    let best = 0;
    let bestGap = Infinity;
    for (let b = 0; b < spanB; b++) {
      const gap = poseGap(end, poseAtFrame(to, b));
      if (gap < bestGap) (bestGap = gap), (best = b);
    }
    // land there at the fade's end: start that much earlier
    b0 = (((best - (k - 1) * ratio) % spanB) + spanB) % spanB;
    notes.push(`lands on ${to.id}'s frame ${best}, the pose closest to ${from.id}'s`);
  } else b0 = 0;
  // into a one-shot, its first pose is held through the fade
  const sampleB = (i: number) => poseAtFrame(to, to.loop ? (b0 + i * ratio) % spanB : b0);
  const smooth = (t: number) => t * t * t * (t * (t * 6 - 15) + 10);
  const bones = [...new Set([...Object.keys(from.rotations), ...Object.keys(to.rotations)])];
  const fade = Array.from({ length: k }, (_, i) => {
    const w = smooth((i + 1) / (k + 1));
    const A = sampleA(i);
    const B = sampleB(i);
    const rotations: Record<string, [number, number, number, number]> = {};
    for (const bone of bones) rotations[bone] = normalize(slerp((A.rotations[bone] ?? IDENTITY) as Quat, (B.rotations[bone] ?? IDENTITY) as Quat, w)) as [number, number, number, number];
    const translation = A.translation.map((v, c) => v + (B.translation[c] - v) * w) as [number, number, number];
    return { rotations, translation };
  });
  const continueAt = to.loop ? Math.round((b0 + k * ratio) % spanB) : b0;
  let frames = fade;
  if (opts.include === 'all') {
    const head = Array.from({ length: from.loop ? Math.round(a0) : a0 }, (_, i) => poseAtFrame(from, i));
    const tailEnd = to.loop ? continueAt + spanB : to.frames;
    const tail: MotionPose[] = [];
    for (let t = continueAt; t < tailEnd; t += ratio) tail.push(poseAtFrame(to, to.loop ? t % spanB : t));
    frames = [...head, ...fade, ...tail].map(p => ({ rotations: Object.fromEntries(bones.map(b => [b, (p.rotations[b] ?? IDENTITY) as [number, number, number, number]])), translation: p.translation as [number, number, number] }));
    notes.push(`${from.id} frames 0–${Math.max(0, head.length - 1)}, a ${k}-frame fade, then ${to.id} from frame ${continueAt}`);
  } else notes.push(`a ${k}-frame fade from ${from.id}${from.loop ? '' : `'s last ${k} frames`} into ${to.id}; then play ${to.id} from frame ${continueAt}`);
  const motion: Motion = Motion.parse({
    id: opts.id,
    name: opts.name ?? `${from.name || from.id} into ${to.name || to.id}`,
    fps: from.fps,
    frames: frames.length,
    loop: false,
    root: { inPlace: true, translation: frames.map(f => f.translation) },
    rotations: Object.fromEntries(bones.map(b => [b, frames.map(f => f.rotations[b])])),
    source: { kind: 'blend', note: `${from.id} into ${to.id}: continue ${to.id} at frame ${continueAt}`, redistributable: from.source.redistributable && to.source.redistributable, ...(from.source.license || to.source.license ? { license: [from.source.license, to.source.license].filter(Boolean).join('; ') } : {}) },
    tags: ['transition'],
    notes: `From ${from.id} into ${to.id}: play ${to.id} on from its frame ${continueAt}.`,
  });
  return { motion: { ...motion, contacts: detectContacts(motion) }, notes, continueAt };
}

/** motion_blend: blend two stored motions and save the result where the first one is (or `into`) */
export function blendStoredMotions(project: Project | undefined, opts: Omit<BlendOptions, 'id'> & { from: string; to: string; id?: string; into?: Where; overwrite?: boolean }): BlendResult & { where: Where } {
  const a = getMotion(project, opts.from);
  const b = getMotion(project, opts.to);
  const id = opts.id ?? `${opts.from}-to-${opts.to}`.slice(0, 80);
  const into = opts.into ?? (project && (a.where === 'project' || b.where === 'project') ? 'project' : 'library');
  claimMotionId(project, id, into, opts.overwrite);
  const r = blendMotions(a.motion, b.motion, { ...opts, id });
  saveMotion(project, r.motion, into);
  forgetHistory(project, id, into);
  if (project) project.record({ op: 'motion_blend', note: `${id}: ${r.notes.join('; ')}`, affectsExport: false });
  return { ...r, motion: getMotion(project, id).motion, where: into };
}

/**
 * One cycle, frames a … a + P − 1, looping: the error between frame a + P and
 * frame a is spread linearly across it (each bone turned back by its share,
 * the hips moved back by theirs), so nothing is blended between different
 * phases and no frames are lost. The QA round's loopfix.py.
 */
function cycleMotion(motion: Motion, a: number, P: number): Motion {
  if (a < 0 || P < 2 || a + P > motion.frames - 1) throw new Error(`cycle { start: ${a}, period: ${P} } needs frame ${a + P}, and the motion ends at ${motion.frames - 1}.`);
  const rotations: Record<string, [number, number, number, number][]> = {};
  for (const [bone, list] of Object.entries(motion.rotations)) {
    const back = conj(mul(list[a + P], conj(list[a])));
    rotations[bone] = Array.from({ length: P }, (_, k) => normalize(mul(slerp(IDENTITY, back, k / P), list[a + k])) as [number, number, number, number]);
  }
  const T = motion.root.translation;
  const drift = [0, 1, 2].map(c => T[a + P][c] - T[a][c]);
  const keep = motion.root.inPlace ? [1, 1, 1] : [0, 1, 0];
  const translation = Array.from({ length: P }, (_, k) => [0, 1, 2].map(c => T[a + k][c] - keep[c] * drift[c] * (k / P)) as [number, number, number]);
  const travel = motion.root.travel ? (motion.root.travel.map(v => (v * P) / Math.max(1, motion.frames - 1)) as [number, number, number]) : undefined;
  return {
    ...motion,
    frames: P,
    loop: true,
    rotations,
    root: { ...motion.root, translation, ...(travel ? { travel } : {}) },
    contacts: { leftFoot: [], rightFoot: [] },
  };
}

/** Take away part of each bone's constant (mean) turn, keeping its swing: q' = q · slerp(I, mean⁻¹, 1 − keep). The QA round's chibi.py. */
function neutraliseMotion(motion: Motion, keep: Record<string, number>): { motion: Motion; notes: string[] } {
  const unknown = Object.keys(keep).filter(b => !BONE_NAMES.includes(b));
  if (unknown.length) throw new Error(`neutralise: not VRM humanoid bones: ${unknown.join(', ')}`);
  const rotations = { ...motion.rotations };
  const notes: string[] = [];
  for (const [bone, k] of Object.entries(keep)) {
    const list = rotations[bone];
    if (!list) {
      notes.push(`${bone} doesn't turn`);
      continue;
    }
    const sum = [0, 0, 0, 0];
    for (const q of list) {
      const s = q[0] * list[0][0] + q[1] * list[0][1] + q[2] * list[0][2] + q[3] * list[0][3] < 0 ? -1 : 1;
      for (let c = 0; c < 4; c++) sum[c] += s * q[c];
    }
    const mean = normalize(sum);
    const corr = slerp(IDENTITY, conj(mean), 1 - k);
    rotations[bone] = list.map(q => normalize(mul(q, corr)) as [number, number, number, number]);
    notes.push(`${bone}'s constant ${Math.round((angleBetween(mean, IDENTITY) * 180) / Math.PI)}° turn ${k ? `cut to ${Math.round(k * 100)}%` : 'taken out'}`);
  }
  return { motion: { ...motion, rotations }, notes };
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

function resample(motion: Motion, fps: number, count?: number): Motion {
  const seconds = (motion.loop ? motion.frames : motion.frames - 1) / motion.fps;
  const frames = count ?? Math.max(2, Math.round(seconds * fps) + (motion.loop ? 0 : 1));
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

/** Apply edits in a fixed order: trim, cycle, loop, mirror, turn, neutralise, speed, duration, frames, fps, in place, then names, notes and tags */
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
  if (edit.cycle) {
    const found = edit.cycle === true ? findCycles(m) : [];
    if (found[0] && found[0].score > 3) found.length = 0;
    const pick = edit.cycle === true ? found[0] : { ...edit.cycle, score: poseDistance(m, edit.cycle.start, Math.min(m.frames - 1, edit.cycle.start + edit.cycle.period)) / (typicalStep(m).step || 1) };
    if (!pick) throw new Error(`No cycle found in ${m.frames} frames: give cycle { start, period }.`);
    const others = found.slice(1, 4).map(c => `start ${c.start} period ${c.period} (${c.score})`);
    if (m.loop && pick.start === 0 && pick.period === m.frames) {
      notes.push(`already one whole cycle (seam ${seamReport(m).steps} steps): unchanged${others.length ? `; other cycles: ${others.join(', ')}` : ''}`);
    } else {
      m = cycleMotion(m, pick.start, pick.period);
      m = { ...m, contacts: detectContacts(m) };
      notes.push(`one cycle: frames ${pick.start}–${pick.start + pick.period - 1} (${pick.period} frames; the pose came back within ${round2(pick.score)} steps, now spread across it); seam ${seamReport(m).steps} steps${others.length ? `; other cycles: ${others.join(', ')}` : ''}`);
    }
  }
  if (edit.loop !== undefined && edit.loop !== false) {
    const before = seamReport({ ...m, loop: true });
    const k = edit.loop === true ? 0 : edit.loop;
    const cycle = findCycles(m, { limit: 1 })[0];
    m = crossfadeLoop(m, k);
    m = { ...m, contacts: detectContacts(m) };
    const after = seamReport(m);
    notes.push(`loops (seam ${before.degrees}° before, ${after.degrees}° after: ${after.steps} typical steps)`);
    // a cross-fade only joins up a clip about one cycle long (QA: 44 frames of a 43-frame stride cut to 38 made the seam worse)
    if (cycle && cycle.score < 1 && Math.abs(m.frames - cycle.period) > Math.max(1, cycle.period * 0.08)) {
      notes.push(`warning: it repeats every ${cycle.period} frames (from frame ${cycle.start}), and the loop is ${m.frames}: cycle: true keeps one whole cycle instead`);
    } else if (after.steps > SEAM_WARN_STEPS) notes.push(`warning: the seam is still ${after.steps} typical steps: cycle: true finds the best whole cycle`);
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
  if (edit.neutralise && Object.keys(edit.neutralise).length) {
    const r = neutraliseMotion(m, edit.neutralise);
    m = r.motion;
    notes.push(...r.notes);
  }
  if (edit.speed) {
    m = { ...m, fps: m.fps * edit.speed };
    notes.push(`${edit.speed}× speed`);
  }
  if (edit.duration) {
    const seconds = (m.loop ? m.frames : m.frames - 1) / m.fps;
    m = { ...m, fps: (m.fps * seconds) / edit.duration };
    notes.push(`lasts ${edit.duration} s (${round2(seconds / edit.duration)}× speed)`);
  }
  if (edit.frames && edit.frames !== m.frames) {
    const span = m.loop ? m.frames : m.frames - 1;
    const fps = (m.fps * (m.loop ? edit.frames : edit.frames - 1)) / span;
    m = resample(m, fps, edit.frames);
    notes.push(`resampled to ${edit.frames} frames (${round2(fps)} fps, same length)`);
  }
  if (edit.fps && edit.fps !== m.fps) {
    m = resample(m, edit.fps);
    notes.push(`resampled at ${edit.fps} fps`);
  }
  if (edit.inPlace !== undefined) m = setInPlace(m, edit.inPlace);
  if (edit.id) m = { ...m, id: edit.id };
  if (edit.name !== undefined) m = { ...m, name: edit.name };
  if (edit.notes !== undefined) m = edit.notes ? { ...m, notes: edit.notes } : (({ notes: _n, ...rest }) => rest)(m);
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
  /** made by motion_edit { saveAs } from this motion */
  from?: string;
  /** applied edits, oldest first */
  steps: string[];
  /** undone edits, the next to redo first */
  undone: string[];
};

const describe = (entry: MotionHistory['steps'][number]) => entry.notes.join('; ');

/** What can be undone and redone */
export function historySummary(project: Project | undefined, id: string, where: Where): MotionHistorySummary {
  const history = readHistory(project, id, where);
  return { ...(history?.from ? { from: history.from } : {}), steps: history?.steps.map(describe) ?? [], undone: history ? [...history.undone].reverse().map(describe) : [] };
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
  const tagsOnly = step.tags === undefined && !step.addTags && !step.removeTags;
  const notes = r.notes.length ? r.notes : [step.name !== undefined && tagsOnly ? `named "${step.name}"` : step.notes !== undefined && tagsOnly ? 'notes changed' : 'tags changed'];
  const edited = changed ? { ...history, steps: [...history.steps, { edit: step, notes, at: new Date().toISOString() }], undone: [] } : history;
  // a copy keeps what it was made from (motion_get and motion_list show it); its edits are its steps
  const next: Omit<MotionHistory, 'head'> = saveAs && saveAs !== opts.id ? { ...edited, from: opts.id } : edited;
  saveMotion(project, { ...r.motion, id }, where);
  if (newId && newId !== opts.id && !saveAs) {
    fs.rmSync(motionFile(project, opts.id, where));
    forgetHistory(project, opts.id, where);
  }
  if (changed || before || next.from) writeHistory(project, id, where, next);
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
