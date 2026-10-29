import type { Project } from './project.js';
import { affectsExport, changedPaths, newId } from './project.js';
import type { HumanRequest } from './db.js';
import { listCandidates, selectCandidate } from './generate.js';
import { normaliseAsset } from './ops.js';
import { Vec2 } from './schema.js';
import { z } from 'zod';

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
    payload: { focus: opts.focus, statusBefore: asset.status },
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
    await new Promise(r => setTimeout(r, pollMs));
  }
}
