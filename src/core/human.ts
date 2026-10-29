import fs from 'node:fs';
import path from 'node:path';
import type { Project } from './project.js';
import { affectsExport, changedPaths, newId } from './project.js';
import type { HumanRequest } from './db.js';
import { listCandidates, primaryDirection, selectCandidate } from './generate.js';
import { DEFAULT_STAND_ANIMATION, normaliseAsset } from './ops.js';
import { Vec2 } from './schema.js';
import { blank, decode, encode, imageSize } from '../image/raw.js';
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

export const MaskResult = z.object({
  /** PNG as a data URL, the size of the frame: painted (opaque, light) pixels = area to change */
  mask: z.string().regex(/^data:image\/png;base64,/, 'a PNG data URL'),
  note: z.string().optional(),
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
    payload: { image: project.rel(file), animation, direction, frame, width: size.width, height: size.height, focus: opts.focus },
  });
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
