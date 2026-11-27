import fs from 'node:fs';
import path from 'node:path';
import type { Project } from './project.js';
import { affectsExport, changedPaths, newId } from './project.js';
import type { HumanRequest } from './db.js';
import { listCandidates, primaryDirection, selectCandidate } from './generate.js';
import { DEFAULT_STAND_ANIMATION, normaliseAsset } from './ops.js';
import { directionsToGenerate } from './directions.js';
import { cameraPitch, resolveMotion, resolveSkeleton, stillOf } from './rig.js';
import { hasMotion, listMotions } from './motions.js';
import { JOINTS, fitRest, fitRestQuadruped, jointLabels, motionJoints, type Joints } from './skeleton.js';
import { Annotation, SkeletonAnimation, Vec2, type AssetRecord, type RestPose } from './schema.js';
import { alphaBBox, decode, imageSize } from '../image/raw.js';
import { normaliseMask } from '../image/markup.js';
export { normaliseMask } from '../image/markup.js';
import { z } from 'zod';
import { taskFromReview } from './tasks.js';
import { modelOf } from './models.js';

/**
 * Human-in-the-loop steps. A human_* tool writes a pending request and returns
 * its URL in the companion web app; the person submits there, the web server
 * applies the result (promote a candidate, approve an asset, move the pivot),
 * and job_wait sees the request finish.
 */

export const PickResult = z.object({
  /** 1-based candidate index */
  index: z.number().int().positive(),
  note: z.string().optional(),
});

export const ReviewResult = z.object({
  decision: z.enum(['approved', 'rejected', 'changes']),
  notes: z.string().optional(),
  pivot: Vec2.optional(),
  baselineY: z.number().int().nonnegative().optional(),
  attachmentPoints: z.record(z.string(), Vec2).optional(),
});

export const MaskResult = z.object({
  /** PNG as a data URL, the size of the frame: painted (opaque, light) pixels = area to change */
  mask: z.string().regex(/^data:image\/png;base64,/, 'a PNG data URL'),
  note: z.string().optional(),
});

const Point = z.object({ x: z.number(), y: z.number() });

export const PoseResult = z.object({
  /** direction → joint label → position in the still's pixels */
  poses: z.record(z.string(), z.record(z.string(), Point)),
  note: z.string().optional(),
});

/** The task this session is working on for the asset, stored on the request so the task's result can list it */
const taskOf = (project: Project, assetId: string) => {
  const task = project.taskFor(assetId);
  return task ? { task } : {};
};

/** How long a job_wait poll counts as someone waiting: a little longer than one poll */
const WATCH_MS = 5000;

/** Whether a conversation is still waiting for this request (a job_wait polled it within the last few seconds) */
export function isWatched(req: HumanRequest, at = Date.now()): boolean {
  return !!req.watchedUntil && Date.parse(req.watchedUntil) > at;
}

export function requestUrl(baseUrl: string, req: { id: string }): string {
  return `${baseUrl.replace(/\/$/, '')}/#/request/${req.id}`;
}

export function createPickRequest(project: Project, opts: { assetId: string; genId?: string; title?: string; prompt?: string }): HumanRequest {
  const sets = listCandidates(project, opts.assetId);
  const set = opts.genId ? sets.find(s => s.genId === opts.genId) : sets[sets.length - 1];
  if (!set) {
    throw new Error(
      opts.genId
        ? `No candidates ${opts.genId} for "${opts.assetId}"`
        : `"${opts.assetId}" has no candidates yet. Run generate_variations first.`
    );
  }
  return project.db().addRequest({
    id: newId('hum'),
    kind: 'pick',
    assetId: opts.assetId,
    title: opts.title ?? `Pick a ${set.target.animation ?? 'pose'}${set.target.direction ? ` (${set.target.direction})` : ''} for ${opts.assetId}`,
    payload: {
      genId: set.genId,
      candidates: set.files.map(f => project.rel(f)),
      target: set.target,
      prompt: opts.prompt,
      ...taskOf(project, opts.assetId),
    },
  });
}

export function createReviewRequest(project: Project, opts: { assetId: string; title?: string; focus?: string }): HumanRequest {
  const asset = project.asset(opts.assetId);
  return project.db().addRequest({
    id: newId('hum'),
    kind: 'review',
    assetId: asset.id,
    title: opts.title ?? `Review ${asset.id}`,
    payload: { focus: opts.focus, statusBefore: asset.status, ...taskOf(project, asset.id) },
  });
}

/**
 * Ask the user to paint the area of one raw frame that edit_image may change.
 * The mask is saved as assets/<id>/masks/<hum id>.png (white = change), to
 * pass to edit_image as `mask`.
 */
export async function createMaskRequest(
  project: Project,
  opts: { assetId: string; animation?: string; direction?: string; frame?: number; title?: string; focus?: string }
): Promise<HumanRequest> {
  const asset = project.asset(opts.assetId);
  const animation = opts.animation ?? asset.defaultAnimation ?? DEFAULT_STAND_ANIMATION;
  const direction = opts.direction ?? primaryDirection(asset);
  const frame = opts.frame ?? 1;
  const file = project.listFrameFiles(asset.id, 'raw', animation, direction)[frame - 1];
  if (!file) throw new Error(`No raw frame ${frame} at ${animation}/${direction} to paint a mask on`);
  const size = await imageSize(file);
  return project.db().addRequest({
    id: newId('hum'),
    kind: 'mask',
    assetId: asset.id,
    title: opts.title ?? `Paint the area to change on ${asset.id} (${animation}/${direction}${frame > 1 ? ` #${frame}` : ''})`,
    payload: { image: project.rel(file), animation, direction, frame, width: size.width, height: size.height, focus: opts.focus, ...taskOf(project, asset.id) },
  });
}

/** What a pose request hands the editor for one direction: the still, and joints to start from */
export type PoseStart = { image: string; animation: string; size: { width: number; height: number }; joints: Joints; source: RestPose['source'] | 'new' };

/**
 * Ask the user to place a character's joints on each direction's still. A
 * direction with no rest pose yet starts from a typical body fitted to the
 * sprite, so the request works before any skeleton_estimate.
 */
/**
 * Where each direction's joints start in the skeleton editor: the rest pose,
 * or for a direction with none yet a typical body fitted to the sprite.
 */
export async function poseStarts(
  project: Project,
  opts: { assetId: string; skeletonId?: string; animation?: string; directions?: string[]; skipMissing?: boolean }
): Promise<{ skeleton: string; poses: Record<string, PoseStart>; missing: string[] }> {
  const asset = project.asset(opts.assetId);
  const skeleton = resolveSkeleton(project, asset, opts.skeletonId);
  const directions = directionsToGenerate(asset, opts.directions);
  if (!directions.length) throw new Error(`None of those directions belong to "${asset.id}" (${asset.directions.join(', ')}).`);
  const pitch = cameraPitch(project, asset);
  const poses: Record<string, PoseStart> = {};
  const missing: string[] = [];
  for (const direction of directions) {
    const rest = asset.rig?.rest[direction];
    const animation = rest?.animation ?? opts.animation ?? asset.defaultAnimation ?? DEFAULT_STAND_ANIMATION;
    let file: string;
    try {
      file = stillOf(project, asset, animation, direction);
    } catch (e) {
      // the web app's editor poses what it can, and says what's missing
      if (!opts.skipMissing) throw e;
      missing.push(direction);
      continue;
    }
    if (rest) {
      poses[direction] = { image: project.rel(file), animation, size: rest.size, joints: rest.joints, source: rest.source };
      continue;
    }
    const box = alphaBBox(await decode(file));
    if (!box) throw new Error(`${project.rel(file)} is empty.`);
    poses[direction] = { image: project.rel(file), animation, size: await imageSize(file), joints: skeleton.body === 'quadruped' ? fitRestQuadruped(box, direction, pitch) : fitRest(box, direction, pitch), source: 'new' };
  }
  if (!Object.keys(poses).length) throw new Error(`"${asset.id}" has no still to pose in any direction (${missing.join(', ')}): generate its still poses first.`);
  return { skeleton: skeleton.id, poses, missing };
}

/**
 * Ask the user to place a character's joints on each direction's still. A
 * direction with no rest pose yet starts from a typical body fitted to the
 * sprite, so the request works before any skeleton_estimate.
 */
export async function createPoseRequest(
  project: Project,
  opts: { assetId: string; skeletonId?: string; animation?: string; directions?: string[]; motion?: string; title?: string; focus?: string }
): Promise<HumanRequest> {
  const asset = project.asset(opts.assetId);
  const { skeleton, poses } = await poseStarts(project, opts);
  if (opts.motion && !project.skeleton(skeleton).animations[opts.motion]) throw new Error(`Skeleton "${skeleton}" has no animation "${opts.motion}"`);
  return project.db().addRequest({
    id: newId('hum'),
    kind: 'pose',
    assetId: asset.id,
    title: opts.title ?? `Place the joints of ${asset.id}`,
    payload: { skeleton, poses, motion: opts.motion, focus: opts.focus, ...taskOf(project, asset.id) },
  });
}

const PosePreview = z.object({
  direction: z.string(),
  joints: z.record(z.string(), Point),
  motion: z.string(),
  /** an edited motion that isn't saved yet (the keyframe strip), played instead of the saved one */
  draft: SkeletonAnimation.optional(),
});

/** A motion played on joints that haven't been saved yet: what the editor shows while dragging */
export function previewPose(project: Project, skeletonId: string, input: unknown, asset?: AssetRecord): { frames: Joints[]; fps: number } {
  const { direction, joints, motion: name, draft } = PosePreview.parse(input);
  const skeleton = project.skeleton(skeletonId);
  const motion = draft ?? skeleton.animations[name];
  const camera = { pitch: cameraPitch(project, asset), direction };
  if (!motion) {
    // a 3D motion (Phase 8), moved on a body fitted to these joints
    if (hasMotion(project, name)) {
      const m = resolveMotion(project, asset, { motion: name });
      return { frames: m.joints(joints, camera, m.frames), fps: m.frames / m.duration };
    }
    throw new Error(`Skeleton "${skeleton.id}" has no animation "${name}", and there's no 3D motion of that name`);
  }
  return { frames: motionJoints(skeleton, motion, joints, camera), fps: motion.frames / motion.duration };
}

/** The motions the skeleton editor offers: the skeleton's own, then (for a humanoid) the 3D motions */
export function poseMotions(project: Project, skeleton: { animations: Record<string, unknown>; body?: string }): string[] {
  const names = Object.keys(skeleton.animations);
  if (skeleton.body === 'quadruped') return names;
  return [...names, ...listMotions(project).map(m => m.id).filter(id => !names.includes(id))];
}

export function posePreview(project: Project, req: HumanRequest, input: unknown): { frames: Joints[]; fps: number } {
  return previewPose(project, String(req.payload.skeleton), input, req.assetId && project.hasAsset(req.assetId) ? project.asset(req.assetId) : undefined);
}

export type PoseEdit = { skeleton: string; changed: string[]; saved: string[]; redraw: string[]; note?: string };

/**
 * Save the poses that changed (and any that were new), as `source: human`.
 * Free: the joints move now; frames drawn from the old joints are listed in
 * `redraw`, since they don't move by themselves.
 */
export function applyPoseEdit(
  project: Project,
  opts: { assetId: string; skeleton: string; starts: Record<string, PoseStart>; input: unknown; op: string }
): PoseEdit {
  const r = PoseResult.parse(opts.input);
  const { assetId, starts } = opts;
  // a quadruped's own joints (Phase 18), else PixelLab's 18
  const labels = project.hasSkeleton(opts.skeleton) ? jointLabels(project.skeleton(opts.skeleton)) : [...JOINTS];
  const moved = (a: Joints, b: Record<string, { x: number; y: number }>) => labels.some(j => Math.abs(a[j]?.x - b[j].x) > 0.01 || Math.abs(a[j]?.y - b[j].y) > 0.01);
  const rest: Record<string, RestPose> = {};
  const changed: string[] = [];
  for (const [direction, joints] of Object.entries(r.poses)) {
    const start = starts[direction];
    if (!start) throw new Error(`This pose edit doesn't cover direction "${direction}"`);
    const missing = labels.filter(j => !joints[j]);
    if (missing.length) throw new Error(`The ${direction} pose has no ${missing.join(', ')}`);
    const touched = moved(start.joints, joints);
    if (touched) changed.push(direction);
    else if (start.source !== 'new') continue;
    rest[direction] = {
      animation: start.animation,
      size: start.size,
      // the provider's draw order stays with the joint
      joints: Object.fromEntries(labels.map(j => [j, { ...start.joints[j], x: joints[j].x, y: joints[j].y }])),
      source: touched ? 'human' : 'fit',
    };
  }
  project.editAsset(assetId, { rig: { skeleton: opts.skeleton, rest } }, opts.op);
  const asset = project.asset(assetId);
  // a rig change leaves sprite sheets alone, but cut-out parts are cut along the joints
  if (asset.cutout && changed.length) project.record({ assetId, op: opts.op, note: 'the cut-out follows these joints' });
  // frames drawn from the old joints don't move by themselves
  const redraw = Object.entries(asset.animations).flatMap(([name, spec]) =>
    spec.skeleton ? changed.filter(d => project.listFrameFiles(assetId, 'raw', name, d).length).map(d => `${name}/${d}`) : []
  );
  return { skeleton: opts.skeleton, changed, saved: Object.keys(rest), redraw, note: r.note };
}

function applyPoses(project: Project, req: HumanRequest, input: unknown): Record<string, unknown> {
  return applyPoseEdit(project, {
    assetId: req.assetId!,
    skeleton: String(req.payload.skeleton),
    starts: req.payload.poses as Record<string, PoseStart>,
    input,
    op: 'human_pose',
  });
}

// -----------------------------------------------------------------------------
// Pointing at things: you for Claude (annotate), Claude for you (look)
// -----------------------------------------------------------------------------

export const AnnotateResult = z.object({
  annotations: z.array(Annotation),
  note: z.string().optional(),
});

/** Where a request about frames opens: the stage, animation, direction and frame to show first */
type FrameTarget = { stage: 'raw' | 'frames'; animation: string; direction: string; frame: number };

function frameTarget(project: Project, assetId: string, opts: { stage?: 'raw' | 'frames'; animation?: string; direction?: string; frame?: number }): FrameTarget {
  const asset = project.asset(assetId);
  const stage = opts.stage ?? (Object.keys(project.framesOnDisk(asset.id, 'frames')).length ? 'frames' : 'raw');
  const onDisk = project.framesOnDisk(asset.id, stage);
  const animation = opts.animation ?? (asset.defaultAnimation && onDisk[asset.defaultAnimation] ? asset.defaultAnimation : Object.keys(onDisk)[0]);
  if (!animation || !onDisk[animation]) throw new Error(`"${asset.id}" has no ${stage} frames${opts.animation ? ` for "${opts.animation}"` : ''}`);
  const direction = opts.direction ?? (asset.defaultDirection && onDisk[animation][asset.defaultDirection] ? asset.defaultDirection : asset.directions.find(d => onDisk[animation][d]));
  if (!direction || !onDisk[animation][direction]) throw new Error(`"${asset.id}" has no ${stage} frames at ${animation}/${opts.direction}`);
  const frame = opts.frame ?? 1;
  if (frame > onDisk[animation][direction].length) throw new Error(`${animation}/${direction} has ${onDisk[animation][direction].length} frame(s), not ${frame}`);
  return { stage, animation, direction, frame };
}

/**
 * Ask the user to point at something on the frames (pins, boxes, arrows, each
 * with a note): "which part looks wrong?", "where should the hand be?".
 */
export function createAnnotateRequest(
  project: Project,
  opts: { assetId: string; question: string; stage?: 'raw' | 'frames'; animation?: string; direction?: string; frame?: number; title?: string }
): HumanRequest {
  const asset = project.asset(opts.assetId);
  const at = frameTarget(project, asset.id, opts);
  return project.db().addRequest({
    id: newId('hum'),
    kind: 'annotate',
    assetId: asset.id,
    title: opts.title ?? `Point it out on ${asset.id}`,
    payload: { ...at, focus: opts.question, ...taskOf(project, asset.id) },
  });
}

/**
 * Claude's marks on frames, to show the user (annotate_frames). The request
 * page shows them over the frames; the user closes it, with a note if they like.
 */
export function createLookRequest(
  project: Project,
  opts: { assetId: string; annotations: Annotation[]; message?: string; stage?: 'raw' | 'frames'; title?: string }
): HumanRequest {
  const asset = project.asset(opts.assetId);
  const first = opts.annotations[0]?.at.split('/');
  const at = frameTarget(project, asset.id, { stage: opts.stage, animation: first?.[0], direction: first?.[1], frame: first ? Number(first[2]) : undefined });
  return project.db().addRequest({
    id: newId('hum'),
    kind: 'look',
    assetId: asset.id,
    title: opts.title ?? `Look at ${asset.id}`,
    payload: { ...at, focus: opts.message, annotations: opts.annotations, ...taskOf(project, asset.id) },
  });
}

/**
 * Open the Model page on an asset (human_model): check the fit, set the front,
 * build a model from boxes. Its edits are saved as they're made; submitting
 * says it's done, and job_wait returns the model as saved.
 */
export function createModelRequest(project: Project, opts: { assetId: string; focus?: string; title?: string }): HumanRequest {
  const asset = project.asset(opts.assetId);
  return project.db().addRequest({
    id: newId('hum'),
    kind: 'model',
    assetId: asset.id,
    title: opts.title ?? `The model of ${asset.id}`,
    payload: { focus: opts.focus, hadModel: !!modelOf(project, asset), ...taskOf(project, asset.id) },
  });
}

/** Apply a submitted result and close the request. Called by the web app. */
export async function submitRequest(project: Project, id: string, input: unknown): Promise<HumanRequest> {
  const req = project.db().request(id);
  if (!req) throw new Error(`No request ${id}`);
  if (req.status !== 'pending') throw new Error(`Request ${id} is already ${req.status}`);
  let result: Record<string, unknown>;

  if (req.kind === 'pick') {
    const r = PickResult.parse(input);
    const target = req.payload.target as { animation?: string; direction?: string };
    const picked = await selectCandidate(project, {
      assetId: req.assetId!,
      genId: String(req.payload.genId),
      index: r.index,
      animation: target?.animation,
      direction: target?.direction,
      note: r.note ? `picked by human: ${r.note}` : 'picked by human',
    });
    result = { ...r, file: project.rel(picked.file), animation: picked.animation, direction: picked.direction };
  } else if (req.kind === 'mask') {
    const r = MaskResult.parse(input);
    const p = req.payload as { width: number; height: number; animation: string; direction: string; frame: number };
    const mask = await normaliseMask(Buffer.from(r.mask.slice(r.mask.indexOf(',') + 1), 'base64'), p);
    if (mask.coverage === 0) throw new Error('The mask is empty: paint the area to change first');
    const dir = project.masksDir(req.assetId!);
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${req.id}.png`);
    fs.writeFileSync(file, mask.png);
    project.record({
      assetId: req.assetId,
      op: 'human_mask',
      note: `${p.animation}/${p.direction}#${p.frame}: ${Math.round(mask.coverage * 100)}% painted${r.note ? ` — ${r.note}` : ''}`,
      outputs: [project.rel(file)],
      affectsExport: false,
    });
    result = { mask: project.rel(file), coverage: Math.round(mask.coverage * 1000) / 1000, animation: p.animation, direction: p.direction, frame: p.frame, note: r.note };
  } else if (req.kind === 'pose') {
    result = applyPoses(project, req, input);
  } else if (req.kind === 'annotate') {
    const r = AnnotateResult.parse(input);
    if (!r.annotations.length && !r.note?.trim()) throw new Error('Point at something, or write a note');
    const ids = r.annotations.map(a => a.id);
    if (new Set(ids).size !== ids.length) throw new Error('Two annotations have the same number');
    result = { annotations: r.annotations, note: r.note, stage: req.payload.stage };
  } else if (req.kind === 'model') {
    const note = z.object({ note: z.string().optional() }).parse(input ?? {}).note;
    const model = modelOf(project, project.asset(req.assetId!));
    result = { note, model: model ?? null };
  } else if (req.kind === 'look') {
    result = { seen: true, note: z.object({ note: z.string().optional() }).parse(input ?? {}).note };
  } else {
    const r = ReviewResult.parse(input);
    const asset = project.asset(req.assetId!);
    const geometryChanged =
      (r.pivot && (r.pivot.x !== asset.pivot.x || r.pivot.y !== asset.pivot.y)) ||
      (r.baselineY !== undefined && r.baselineY !== asset.baselineY);
    const updated = project.updateAsset(asset.id, {
      status: r.decision === 'changes' ? 'draft' : r.decision,
      reviewNotes: r.notes ?? null,
      pivot: r.pivot,
      baselineY: r.baselineY,
      attachmentPoints: r.attachmentPoints,
    });
    let renormalised = false;
    if (geometryChanged && Object.keys(project.framesOnDisk(asset.id, 'frames')).length) {
      // pivot/baseline define the normalised frames, so rebuild them (local and free)
      await normaliseAsset(project, { assetId: asset.id });
      renormalised = true;
    }
    project.record({
      assetId: asset.id,
      op: 'human_review',
      note: `${r.decision}${r.notes ? `: ${r.notes}` : ''}`,
      affectsExport: affectsExport(changedPaths(asset, updated)),
    });
    result = { ...r, renormalised };
    // nobody is waiting for these notes any more: queue them as a task so the next run picks them up
    if (r.decision === 'changes' && r.notes?.trim() && !isWatched(req)) {
      const task = taskFromReview(project, { assetId: asset.id, notes: r.notes.trim(), requestId: req.id });
      result.task = task.id;
    }
  }

  project.db().finishRequest(id, 'done', result);
  return project.db().request(id)!;
}

export function cancelRequest(project: Project, id: string): boolean {
  return project.db().finishRequest(id, 'cancelled');
}

/** Wait until a request is no longer pending, or the timeout passes. */
export async function waitForRequest(project: Project, id: string, timeoutSec: number, pollMs = 500): Promise<HumanRequest> {
  const deadline = Date.now() + timeoutSec * 1000;
  for (;;) {
    const req = project.db().request(id);
    if (!req) throw new Error(`No request ${id}`);
    if (req.status !== 'pending' || Date.now() + pollMs > deadline) return req;
    // a conversation is waiting: Request changes goes to it rather than to the task queue
    project.db().watchRequest(id, new Date(Date.now() + pollMs + WATCH_MS).toISOString());
    await new Promise(r => setTimeout(r, pollMs));
  }
}
