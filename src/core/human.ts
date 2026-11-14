import fs from 'node:fs';
import path from 'node:path';
import type { Project } from './project.js';
import { affectsExport, changedPaths, newId } from './project.js';
import type { HumanRequest } from './db.js';
import { listCandidates, primaryDirection, selectCandidate } from './generate.js';
import { DEFAULT_STAND_ANIMATION, normaliseAsset } from './ops.js';
import { directionsToGenerate } from './directions.js';
import { cameraPitch, resolveSkeleton, stillOf } from './rig.js';
import { JOINTS, fitRest, motionJoints, type Joints } from './skeleton.js';
import { Vec2, type RestPose } from './schema.js';
import { alphaBBox, blank, decode, encode, imageSize } from '../image/raw.js';
import { z } from 'zod';
import { taskFromReview } from './tasks.js';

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

const PosePreview = z.object({
  direction: z.string(),
  joints: z.record(z.string(), Point),
  motion: z.string(),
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
export async function createPoseRequest(
  project: Project,
  opts: { assetId: string; skeletonId?: string; animation?: string; directions?: string[]; motion?: string; title?: string; focus?: string }
): Promise<HumanRequest> {
  const asset = project.asset(opts.assetId);
  const skeleton = resolveSkeleton(project, asset, opts.skeletonId);
  const directions = directionsToGenerate(asset, opts.directions);
  if (!directions.length) throw new Error(`None of those directions belong to "${asset.id}" (${asset.directions.join(', ')}).`);
  if (opts.motion && !skeleton.animations[opts.motion]) throw new Error(`Skeleton "${skeleton.id}" has no animation "${opts.motion}"`);
  const pitch = cameraPitch(project);
  const poses: Record<string, PoseStart> = {};
  for (const direction of directions) {
    const rest = asset.rig?.rest[direction];
    const animation = rest?.animation ?? opts.animation ?? asset.defaultAnimation ?? DEFAULT_STAND_ANIMATION;
    const file = stillOf(project, asset, animation, direction);
    if (rest) {
      poses[direction] = { image: project.rel(file), animation, size: rest.size, joints: rest.joints, source: rest.source };
      continue;
    }
    const box = alphaBBox(await decode(file));
    if (!box) throw new Error(`${project.rel(file)} is empty.`);
    poses[direction] = { image: project.rel(file), animation, size: await imageSize(file), joints: fitRest(box, direction, pitch), source: 'new' };
  }
  return project.db().addRequest({
    id: newId('hum'),
    kind: 'pose',
    assetId: asset.id,
    title: opts.title ?? `Place the joints of ${asset.id}`,
    payload: { skeleton: skeleton.id, poses, motion: opts.motion, focus: opts.focus, ...taskOf(project, asset.id) },
  });
}

/** A motion played on joints that haven't been saved yet: what the editor shows while dragging */
export function posePreview(project: Project, req: HumanRequest, input: unknown): { frames: Joints[]; fps: number } {
  const { direction, joints, motion: name } = PosePreview.parse(input);
  const skeleton = project.skeleton(String(req.payload.skeleton));
  const motion = skeleton.animations[name];
  if (!motion) throw new Error(`Skeleton "${skeleton.id}" has no animation "${name}"`);
  return { frames: motionJoints(skeleton, motion, joints, { pitch: cameraPitch(project), direction }), fps: motion.frames / motion.duration };
}

/** Save the poses that changed (and any that were new), as `source: human` */
function applyPoses(project: Project, req: HumanRequest, input: unknown): Record<string, unknown> {
  const r = PoseResult.parse(input);
  const starts = req.payload.poses as Record<string, PoseStart>;
  const assetId = req.assetId!;
  const moved = (a: Joints, b: Record<string, { x: number; y: number }>) => JOINTS.some(j => Math.abs(a[j]?.x - b[j].x) > 0.01 || Math.abs(a[j]?.y - b[j].y) > 0.01);
  const rest: Record<string, RestPose> = {};
  const changed: string[] = [];
  for (const [direction, joints] of Object.entries(r.poses)) {
    const start = starts[direction];
    if (!start) throw new Error(`This request doesn't cover direction "${direction}"`);
    const missing = JOINTS.filter(j => !joints[j]);
    if (missing.length) throw new Error(`The ${direction} pose has no ${missing.join(', ')}`);
    const touched = moved(start.joints, joints);
    if (touched) changed.push(direction);
    else if (start.source !== 'new') continue;
    rest[direction] = {
      animation: start.animation,
      size: start.size,
      // the provider's draw order stays with the joint
      joints: Object.fromEntries(JOINTS.map(j => [j, { ...start.joints[j], x: joints[j].x, y: joints[j].y }])),
      source: touched ? 'human' : 'fit',
    };
  }
  project.editAsset(assetId, { rig: { skeleton: String(req.payload.skeleton), rest } }, 'human_pose');
  const asset = project.asset(assetId);
  // a rig change leaves sprite sheets alone, but cut-out parts are cut along the joints
  if (asset.cutout && changed.length) project.record({ assetId, op: 'human_pose', note: 'the cut-out follows these joints' });
  // frames drawn from the old joints don't move by themselves
  const redraw = Object.entries(asset.animations).flatMap(([name, spec]) =>
    spec.skeleton ? changed.filter(d => project.listFrameFiles(assetId, 'raw', name, d).length).map(d => `${name}/${d}`) : []
  );
  return { skeleton: req.payload.skeleton, changed, saved: Object.keys(rest), redraw, note: r.note };
}

/** A painted mask as an opaque black/white PNG (white = change), with the share of the frame it covers */
export async function normaliseMask(png: Buffer, size: { width: number; height: number }): Promise<{ png: Buffer; coverage: number }> {
  const img = await decode(png);
  if (img.width !== size.width || img.height !== size.height) {
    throw new Error(`The mask is ${img.width}×${img.height}; the frame is ${size.width}×${size.height}`);
  }
  const out = blank(img.width, img.height);
  let painted = 0;
  for (let i = 0; i < img.data.length; i += 4) {
    const on = img.data[i + 3] > 127 && (img.data[i] + img.data[i + 1] + img.data[i + 2]) / 3 > 40;
    if (on) painted++;
    out.data.fill(on ? 255 : 0, i, i + 3);
    out.data[i + 3] = 255;
  }
  return { png: await encode(out), coverage: painted / (img.width * img.height) };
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
