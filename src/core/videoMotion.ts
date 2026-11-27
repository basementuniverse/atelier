import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import sharp from 'sharp';
import type { Project } from './project.js';
import type { Providers } from '../providers/registry.js';
import type { JobState, Provider } from '../providers/provider.js';
import type { PendingOp } from './db.js';
import { Motion } from './schema.js';
import { claimMotionId, finishImport, forgetHistory, saveMotion, type Where } from './motions.js';
import { ensureMannequin, SAM3D_BODY_ENDPOINT, SAM3D_BODY_USD } from './motionImport.js';
import { ffmpegPath } from './mannequin.js';
import { runOp, saveSource, submitEach, type OpResult } from './pipeline.js';
import { FalClient } from '../providers/fal.js';
import { BONES, BONE_NAMES, defaultBody } from '../../web/render/humanoid.js';
import { IDENTITY, add3, conj, cross, dot3, fromFrames, fromTo, len3, mul, norm3, normalize, rotate, scale3, slerp, sub3, type Quat, type V3 } from '../../web/render/quat.js';

/**
 * Video → motion (SPEC §12 Phase 18 step 2). No hosted video pose tracker
 * (GVHMR, WHAM) was found on fal or Replicate (27 Nov 2026), so each frame
 * goes to SAM 3D Body (fal, about $0.02 a frame) and its 3D keypoints become
 * a motion here: the body's own up and left set the frame (the keypoints'
 * axes aren't documented), each bone is swung from its parent to where its
 * joints point, and the hips are kept in hip heights. A tracker's own SMPL
 * output (.npz) still comes in through motion_import { file }.
 */

/** The joints a motion is built from, by side and name */
export const VIDEO_JOINTS = ['lHip', 'rHip', 'lKnee', 'rKnee', 'lAnkle', 'rAnkle', 'lToe', 'rToe', 'lShoulder', 'rShoulder', 'lElbow', 'rElbow', 'lWrist', 'rWrist', 'neck', 'nose', 'lEar', 'rEar', 'lEye', 'rEye'] as const;
export type VideoJoint = (typeof VIDEO_JOINTS)[number];
export type JointFrame = Partial<Record<VideoJoint, V3>>;

const REQUIRED: VideoJoint[] = ['lHip', 'rHip', 'lKnee', 'rKnee', 'lAnkle', 'rAnkle', 'lShoulder', 'rShoulder', 'lElbow', 'rElbow', 'lWrist', 'rWrist'];

/** Words that find each joint among a tracker's keypoint names (SAM 3D Body's MHR70: left_hip, left_big_toe…) */
const WORDS: Record<VideoJoint, string[][]> = {
  lHip: [['left', 'hip']],
  rHip: [['right', 'hip']],
  lKnee: [['left', 'knee']],
  rKnee: [['right', 'knee']],
  lAnkle: [['left', 'ankle']],
  rAnkle: [['right', 'ankle']],
  lToe: [['left', 'big', 'toe'], ['left', 'toe']],
  rToe: [['right', 'big', 'toe'], ['right', 'toe']],
  lShoulder: [['left', 'shoulder']],
  rShoulder: [['right', 'shoulder']],
  lElbow: [['left', 'elbow']],
  rElbow: [['right', 'elbow']],
  lWrist: [['left', 'wrist']],
  rWrist: [['right', 'wrist']],
  neck: [['neck']],
  nose: [['nose']],
  lEar: [['left', 'ear']],
  rEar: [['right', 'ear']],
  lEye: [['left', 'eye']],
  rEye: [['right', 'eye']],
};

/** A tracker's named keypoints as our joints (first match by words; a hand's "left_wrist_…" points lose to the wrist itself) */
export function namedJoints(names: string[], points: number[][]): JointFrame {
  const lower = names.map(n => n.toLowerCase());
  const out: JointFrame = {};
  for (const joint of VIDEO_JOINTS) {
    for (const want of WORDS[joint]) {
      // the shortest name holding every word: "left_wrist" before "left_wrist_thumb"
      const hits = lower.map((n, i) => [n, i] as const).filter(([n]) => want.every(w => n.includes(w))).sort((a, b) => a[0].length - b[0].length);
      const i = hits[0]?.[1];
      if (i !== undefined && points[i]?.length >= 3) {
        out[joint] = [points[i][0], points[i][1], points[i][2]];
        break;
      }
    }
  }
  return out;
}

const T_POSE = defaultBody(1);
const ANKLE_SHARE = 1 + T_POSE.offsets.leftUpperLeg[1] + T_POSE.offsets.leftLowerLeg[1] + T_POSE.offsets.leftFoot[1];
const LEG_IN_HIP_HEIGHTS = -(T_POSE.offsets.leftLowerLeg[1] + T_POSE.offsets.leftFoot[1]);
const mid = (a: V3, b: V3): V3 => scale3(add3(a, b), 0.5);
const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/** Each joint's track with gaps filled (linearly; held at the ends) and a centred moving average of 2r + 1 frames */
function cleanTracks(frames: (JointFrame | undefined)[], radius: number): { tracks: Partial<Record<VideoJoint, V3[]>>; missing: number } {
  const n = frames.length;
  const usable = frames.map(f => !!f && REQUIRED.every(j => f[j]));
  const missing = usable.filter(u => !u).length;
  const tracks: Partial<Record<VideoJoint, V3[]>> = {};
  for (const joint of VIDEO_JOINTS) {
    const raw = frames.map((f, i) => (usable[i] ? f?.[joint] : undefined));
    const known = raw.map((v, i) => (v ? i : -1)).filter(i => i >= 0);
    if (!known.length) continue;
    const filled = raw.map((v, i) => {
      if (v) return v;
      const before = [...known].reverse().find(k => k < i);
      const after = known.find(k => k > i);
      if (before === undefined) return raw[after!]!;
      if (after === undefined) return raw[before]!;
      const t = (i - before) / (after - before);
      return add3(raw[before]!, scale3(sub3(raw[after]!, raw[before]!), t));
    });
    tracks[joint] = filled.map((_, i) => {
      let sum: V3 = [0, 0, 0];
      let count = 0;
      for (let k = Math.max(0, i - radius); k <= Math.min(n - 1, i + radius); k++) (sum = add3(sum, filled[k])), count++;
      return scale3(sum, 1 / count);
    });
  }
  return { tracks, missing };
}

export type FromJointsOptions = { id: string; name?: string; source: Motion['source']; tags?: string[]; smooth?: number; inPlace?: boolean; face?: boolean };

/**
 * Joint positions per frame as a motion. The body's own frame sets the axes:
 * up from the hips to the neck, its left from the right hip to the left; a
 * capture whose nose ends up behind the head is mirrored (left-handed axes,
 * as a camera's y-down ones are) and flipped back. Each bone is swung from
 * its parent to point where its joints do (no twist about itself, which
 * keypoints can't show); the head turns by its ears and nose.
 */
export function motionFromJoints(frames: (JointFrame | undefined)[], fps: number, opts: FromJointsOptions): { motion: Motion; notes: string[] } {
  const notes: string[] = [];
  const { tracks, missing } = cleanTracks(frames, opts.smooth ?? 1);
  if (REQUIRED.some(j => !tracks[j])) throw new Error(`No frame had a whole body (hips, knees, ankles, shoulders, elbows and wrists): ${frames.filter(Boolean).length} of ${frames.length} frames had a person.`);
  if (missing) notes.push(`${missing} of ${frames.length} frames had no whole body; they were filled in from their neighbours.`);
  const n = frames.length;
  const T = tracks as Record<VideoJoint, V3[]> & Partial<Record<VideoJoint, V3[]>>;
  const neckAt = (i: number) => T.neck?.[i] ?? mid(T.lShoulder[i], T.rShoulder[i]);

  // the body's frame, averaged over the clip (a still camera)
  let up: V3 = [0, 0, 0];
  let left: V3 = [0, 0, 0];
  for (let i = 0; i < n; i++) {
    up = add3(up, norm3(sub3(neckAt(i), mid(T.lHip[i], T.rHip[i]))));
    left = add3(left, norm3(sub3(T.lHip[i], T.rHip[i])));
  }
  // forward is left × up in a right-handed frame; a nose (or toes) behind says the axes are mirrored
  const forward = cross(norm3(left), norm3(up));
  let ahead = 0;
  for (let i = 0; i < n; i++) {
    if (T.nose) ahead += dot3(sub3(T.nose[i], neckAt(i)), forward);
    if (T.lToe) ahead += dot3(sub3(T.lToe[i], T.lAnkle[i]), forward) + dot3(sub3(T.rToe?.[i] ?? T.rAnkle[i], T.rAnkle[i]), forward);
  }
  const mirror = ahead < 0;
  if (mirror) notes.push('The keypoints were mirrored (left-handed axes) and were flipped back.');
  const flip = (v: V3): V3 => (mirror ? [-v[0], v[1], v[2]] : v);
  if (mirror) (up = flip(up)), (left = flip(left));
  const G = fromFrames(up, left, [0, 1, 0], [1, 0, 0]);

  // hip heights, from the legs' median length
  const legs: number[] = [];
  for (let i = 0; i < n; i++) {
    for (const s of ['l', 'r'] as const) legs.push(len3(sub3(T[`${s}Hip`][i], T[`${s}Knee`][i])) + len3(sub3(T[`${s}Knee`][i], T[`${s}Ankle`][i])));
  }
  const H = median(legs) / LEG_IN_HIP_HEIGHTS;
  if (!(H > 0)) throw new Error('The legs have no length: the keypoints are all in one place.');
  const P: Partial<Record<VideoJoint, V3[]>> = {};
  for (const [joint, list] of Object.entries(T) as [VideoJoint, V3[]][]) P[joint] = list.map(v => scale3(rotate(G, flip(v)), 1 / H));
  const J = P as Record<VideoJoint, V3[]> & Partial<Record<VideoJoint, V3[]>>;
  const neck = (i: number) => J.neck?.[i] ?? mid(J.lShoulder[i], J.rShoulder[i]);

  const rotations: Record<string, [number, number, number, number][]> = Object.fromEntries(BONE_NAMES.map(b => [b, []]));
  const translation: [number, number, number][] = [];
  let ground = Infinity;
  for (let i = 0; i < n; i++) ground = Math.min(ground, J.lAnkle[i][1], J.rAnkle[i][1]);
  ground -= ANKLE_SHARE;
  const hips0 = mid(J.lHip[0], J.rHip[0]);
  const Y: V3 = [0, 1, 0];
  const X: V3 = [1, 0, 0];
  const Z: V3 = [0, 0, 1];
  for (let i = 0; i < n; i++) {
    const W: Record<string, Quat> = {};
    const hips = mid(J.lHip[i], J.rHip[i]);
    W.hips = fromFrames(Y, X, sub3(neck(i), hips), sub3(J.lHip[i], J.rHip[i]));
    W.upperChest = fromFrames(Y, X, sub3(neck(i), hips), sub3(J.lShoulder[i], J.rShoulder[i]));
    W.spine = slerp(W.hips, W.upperChest, 1 / 3);
    W.chest = slerp(W.hips, W.upperChest, 2 / 3);
    const ears = J.lEar && J.rEar ? [J.lEar[i], J.rEar[i]] : J.lEye && J.rEye ? [J.lEye[i], J.rEye[i]] : undefined;
    W.head = ears && J.nose ? fromFrames(Z, X, sub3(J.nose[i], mid(ears[0], ears[1])), sub3(ears[0], ears[1])) : W.upperChest;
    W.neck = slerp(W.upperChest, W.head, 0.5);
    W.leftShoulder = W.rightShoulder = W.upperChest;
    const swing = (bone: string, parent: string, child: string, from: V3, to: V3) => {
      W[bone] = mul(fromTo(rotate(W[parent], T_POSE.offsets[child]), sub3(to, from)), W[parent]);
    };
    for (const [s, side] of [['l', 'left'], ['r', 'right']] as const) {
      swing(`${side}UpperArm`, `${side}Shoulder`, `${side}LowerArm`, J[`${s}Shoulder`][i], J[`${s}Elbow`][i]);
      swing(`${side}LowerArm`, `${side}UpperArm`, `${side}Hand`, J[`${s}Elbow`][i], J[`${s}Wrist`][i]);
      W[`${side}Hand`] = W[`${side}LowerArm`];
      swing(`${side}UpperLeg`, 'hips', `${side}LowerLeg`, J[`${s}Hip`][i], J[`${s}Knee`][i]);
      swing(`${side}LowerLeg`, `${side}UpperLeg`, `${side}Foot`, J[`${s}Knee`][i], J[`${s}Ankle`][i]);
      const toe = J[`${s}Toe`]?.[i];
      if (toe) swing(`${side}Foot`, `${side}LowerLeg`, `${side}Toes`, J[`${s}Ankle`][i], toe);
      else W[`${side}Foot`] = W[`${side}LowerLeg`];
      W[`${side}Toes`] = W[`${side}Foot`];
    }
    for (const [bone, parent] of BONES) {
      const w = W[bone] ?? (parent ? W[parent] : IDENTITY);
      W[bone] = w;
      rotations[bone].push(normalize(parent ? mul(conj(W[parent]), w) : w) as [number, number, number, number]);
    }
    translation.push([hips[0] - hips0[0], hips[1] - ground, hips[2] - hips0[2]]);
  }
  const motion = Motion.parse({
    id: opts.id,
    name: opts.name ?? opts.id,
    fps,
    frames: n,
    loop: false,
    root: { inPlace: false, translation },
    rotations,
    source: opts.source,
    tags: opts.tags ?? [],
  });
  return { motion: finishImport(motion, { face: opts.face, inPlace: opts.inPlace }), notes };
}

// -----------------------------------------------------------------------------
// Frames from a video, and SAM 3D Body on each
// -----------------------------------------------------------------------------

/** A video's frames as PNGs through ffmpeg: fps a second from start, for duration, at most maxSide px */
export function videoFrames(file: string, opts: { fps: number; start?: number; duration?: number; maxFrames: number; maxSide?: number }): Buffer[] {
  const ffmpeg = ffmpegPath();
  if (!ffmpeg) throw new Error('Reading a video needs ffmpeg (on the PATH, or ATELIER_FFMPEG).');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atelier-frames-'));
  try {
    const side = opts.maxSide ?? 768;
    const args = ['-y', '-loglevel', 'error', ...(opts.start ? ['-ss', String(opts.start)] : []), '-i', file, ...(opts.duration ? ['-t', String(opts.duration)] : []), '-vf', `fps=${opts.fps},scale='min(${side},iw)':-2`, '-frames:v', String(opts.maxFrames), path.join(dir, '%04d.png')];
    const r = spawnSync(ffmpeg, args, { stdio: ['ignore', 'ignore', 'pipe'], timeout: 120000 });
    if (r.status !== 0) throw new Error(`ffmpeg couldn't read ${path.basename(file)}: ${String(r.stderr ?? '').trim().slice(0, 300)}`);
    return fs
      .readdirSync(dir)
      .filter(f => f.endsWith('.png'))
      .sort()
      .map(f => fs.readFileSync(path.join(dir, f)));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

export type VideoMotionOptions = {
  /** a video file, relative to the project root (or absolute) */
  video: string;
  id?: string;
  name?: string;
  into?: Where;
  /** frames a second taken from the video (default 15) */
  fps?: number;
  /** seconds into the video to start */
  start?: number;
  /** seconds to read (default: to the end, up to maxFrames) */
  duration?: number;
  /** the most frames sent, one paid call each (default 60; 2–150) */
  maxFrames?: number;
  /** frames either side averaged to steady the keypoints (default 1; 0 for none) */
  smooth?: number;
  tags?: string[];
  overwrite?: boolean;
  timeoutSec?: number;
};

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'video';

/** motion_from_video: a video's frames to SAM 3D Body (paid, one call a frame); the motion is built when they're all back */
export async function motionFromVideo(project: Project, providers: Providers, opts: VideoMotionOptions): Promise<OpResult> {
  const fal = providers.get('fal');
  if (!(fal instanceof FalClient)) throw new Error('Video motion runs SAM 3D Body on fal: set FAL_KEY.');
  providers.configure(project, fal);
  const file = path.resolve(project.root, opts.video);
  if (!fs.existsSync(file)) throw new Error(`No video at ${opts.video}.`);
  const fps = opts.fps ?? 15;
  const maxFrames = Math.max(2, Math.min(150, opts.maxFrames ?? 60));
  const id = opts.id ?? slug(path.basename(file, path.extname(file)));
  const into = opts.into ?? 'library';
  claimMotionId(project, id, into, opts.overwrite);
  const frames = videoFrames(file, { fps, start: opts.start, duration: opts.duration, maxFrames });
  if (frames.length < 2) throw new Error(`${path.basename(file)} gave ${frames.length} frame(s) at ${fps} fps: give a longer stretch (duration) or a higher fps.`);
  const asset = ensureMannequin(project);
  const usd = SAM3D_BODY_USD * frames.length;
  const flat = await Promise.all(frames.map(f => sharp(f).flatten({ background: '#ffffff' }).png().toBuffer()));
  return runOp(project, providers, {
    asset,
    provider: fal,
    op: 'motion_from_video',
    kind: 'motion',
    estimate: { amount: usd, unit: 'usd', usd, estimated: true, note: `${SAM3D_BODY_ENDPOINT}: list price, ${frames.length} frames` },
    timeoutSec: opts.timeoutSec ?? 900,
    affectsExport: false,
    note: `${id} from ${path.basename(file)}: ${frames.length} frames at ${fps} fps (SAM 3D Body on each)`,
    extra: { video: { id, into, fps, frames: frames.length, file: path.basename(file), name: opts.name, smooth: opts.smooth, tags: opts.tags } },
    onSubmitted: (_sub, genId) => frames.forEach((f, i) => void saveSource(project, asset.id, genId, `frame-${String(i + 1).padStart(3, '0')}.png`, f)),
    submit: () =>
      submitEach(
        flat.map((png, i) => ({ png, i })),
        async ({ png, i }) => {
          const sub = await fal.run(SAM3D_BODY_ENDPOINT, { image_url: `data:image/png;base64,${png.toString('base64')}`, include_mhr_params: false, export_meshes: false });
          const usage = { amount: SAM3D_BODY_USD, unit: 'usd' as const, usd: SAM3D_BODY_USD, estimated: true };
          return { ...sub, usage, jobs: sub.jobs.map(j => ({ ...j, direction: `frame-${i}` })) };
        },
        ({ i }) => `frame ${i + 1}`
      ),
  });
}

type Person = { keypoints_3d?: number[][]; keypoints_2d?: number[][]; bbox?: number[] };

/** A finished video op: each frame's first person (the one nearest the last frame's, when several), as a motion */
export async function importVideoOp(project: Project, provider: Provider, _assetId: string, op: PendingOp, jobs: JobState[]): Promise<string[]> {
  const info = op.video!;
  const frames: (JointFrame | undefined)[] = Array.from({ length: info.frames }, () => undefined);
  const warnings: string[] = [];
  let last: V3 | undefined;
  const order = jobs
    .map(job => ({ job, at: Number(op.jobs.find(j => j.jobId === job.id)?.direction?.replace('frame-', '')) }))
    .filter(x => Number.isInteger(x.at))
    .sort((a, b) => a.at - b.at);
  for (const { job, at } of order) {
    const payload = provider.jobPayload(job) as { metadata?: { keypoint_names?: string[]; people?: Person[] } };
    const names = payload?.metadata?.keypoint_names ?? [];
    const people = (payload?.metadata?.people ?? []).filter(p => p.keypoints_3d?.length);
    if (!people.length || !names.length) continue;
    const candidates = people.map(p => namedJoints(names, p.keypoints_3d!));
    // several people: follow the one whose hips stay closest
    const hipsOf = (j: JointFrame) => (j.lHip && j.rHip ? mid(j.lHip, j.rHip) : undefined);
    const pick = last ? candidates.reduce((best, c) => (len3(sub3(hipsOf(c) ?? [1e9, 0, 0], last!)) < len3(sub3(hipsOf(best) ?? [1e9, 0, 0], last!)) ? c : best)) : candidates[0];
    frames[at] = pick;
    last = hipsOf(pick) ?? last;
  }
  const source: Motion['source'] = { kind: 'video', file: info.file, note: `SAM 3D Body on ${info.frames} frames at ${info.fps} fps`, redistributable: true };
  const { motion, notes } = motionFromJoints(frames, info.fps, { id: info.id, name: info.name, source, tags: ['video', ...(info.tags ?? [])], smooth: info.smooth });
  saveMotion(project, motion, info.into);
  forgetHistory(project, info.id, info.into);
  project.record({ op: 'motion_import', note: `${info.id} from the video ${info.file} (${info.frames} frames) into the ${info.into}`, affectsExport: false });
  warnings.push(...notes.map(n => `${info.id}: ${n}`), `${info.id}: built from SAM 3D Body's keypoints, frame by frame (untested live): check it with motion_get, its contacts above all, and trim it with motion_edit.`);
  return warnings;
}
