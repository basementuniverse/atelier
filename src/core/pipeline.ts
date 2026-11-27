import fs from 'node:fs';
import path from 'node:path';
import { Project, newId, type FrameStage } from './project.js';
import type { JobKind, JobTarget, PendingOp } from './db.js';
import type { AssetRecord } from './schema.js';
import { assertBudget, recordCost, type Usage } from './costs.js';
import { fromProviderDirection, generatedDirections } from './directions.js';
import { log } from './env.js';
import type { Providers } from '../providers/registry.js';
import { describeError, type JobState, type Provider, type ResultImage, type Submitted } from '../providers/provider.js';
import {
  PixelLabClient,
  animationImages,
  detailAnimationFrames,
  detailRotations,
  imagesByDirection,
  parseCharacterZip,
} from '../providers/pixellab.js';
import { redactImages } from '../providers/images.js';
import { alphaBBox, decode, encode, flipAroundColumn, flipHorizontal, imageSize, resize, type Rgba } from '../image/raw.js';
import sharp from 'sharp';
import { fitSequence, fitToCanvas, sharedFitScale } from '../image/fit.js';
import { sliceGrid } from '../image/sheet.js';
import { restoreDetail } from '../image/detail.js';
import { mirrorWarning } from './mirror.js';
import { importTilesetOp } from './tiles.js';
import { importEstimate } from './rig.js';
import { importProxyStep, sha256 } from './proxy.js';
import { readFrameRef } from './references.js';
import { importDepth } from './normals.js';
import { importReferenceOp } from './refsheets.js';
import { importModel, importRedraw } from './models.js';
import { importBodyOp, importMeshyOp } from './motionImport.js';
import { importVideoOp } from './videoMotion.js';
import { importClips, importRig } from './rigmodel.js';
import { promptNotes } from './direction.js';

/**
 * How provider work is tracked and how results land on disk. Every generation:
 * 1. checks the session budget,
 * 2. submits, saving request/response under sources/<genId>/,
 * 3. records provenance and (when known) cost,
 * 4. either imports a synchronous result or writes a pending job and waits,
 * 5. on completion imports images into raw/ or candidates/ and mirrors.
 * Timeouts never lose work: pending jobs stay in the DB for job_wait.
 */

export const DEFAULT_STAND_ANIMATION = 'stand';

/** sources/<genId>/job-<id>.json: provider job ids can hold slashes (fal's are "<owner>/<app>/requests/<id>") */
export function jobFileName(jobId: string): string {
  return `job-${jobId.replace(/[^\w.-]+/g, '_')}.json`;
}

export type OpResult = {
  assetId: string;
  done: string[];
  pending: PendingOp[];
  warnings: string[];
};

export function mergeResults(assetId: string, results: OpResult[]): OpResult {
  return {
    assetId,
    done: results.flatMap(r => r.done),
    pending: results.flatMap(r => r.pending),
    warnings: [...new Set(results.flatMap(r => r.warnings))],
  };
}

// -----------------------------------------------------------------------------
// Prompts, sources, mirroring
// -----------------------------------------------------------------------------

/**
 * Subject first, then the style: models weight the start of a prompt most, and
 * a long style prefix in front of the subject can drown it out (QA: "cozy
 * pixel art, stardew valley…, a steampunk dwarven battle mage" came back as a
 * gunslinger in a cowboy hat, twice).
 */
/**
 * The prompt for an asset: its description (and any extra words), the
 * standing direction notes for it (Phase 16: the style guide's for every
 * asset or its kind, then its own), the style, and what to avoid.
 */
export function buildPrompt(project: Project, asset: Pick<AssetRecord, 'description'> & Partial<Pick<AssetRecord, 'kind' | 'directionNotes'>>, extra?: string): string {
  const style = project.styleGuide();
  const subject = [asset.description, extra].map(s => s?.trim()).filter(Boolean).join(', ');
  const prefix = style.promptPrefix.trim();
  const notes = promptNotes(project, asset);
  let prompt = notes ? `${subject}. Always: ${notes}` : subject;
  if (prefix) prompt += `. Style: ${prefix}`;
  if (style.negative.length) prompt += `. Avoid: ${style.negative.join(', ')}`;
  return prompt;
}

export function saveSource(project: Project, assetId: string, genId: string, name: string, value: unknown) {
  const dir = project.sourcesDir(assetId, genId);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name);
  if (Buffer.isBuffer(value)) fs.writeFileSync(file, value);
  else fs.writeFileSync(file, JSON.stringify(value, null, 2));
  return file;
}

/** Write mirror targets for one animation at a stage from their source direction. */
export async function applyMirror(
  project: Project,
  asset: AssetRecord,
  stage: FrameStage,
  animation: string
): Promise<string[]> {
  const written: string[] = [];
  for (const [target, source] of Object.entries(asset.mirror)) {
    if (!asset.directions.includes(target)) continue;
    const files = project.listFrameFiles(asset.id, stage, animation, source);
    if (!files.length) continue;
    const flipped: Buffer[] = [];
    for (const f of files) {
      const img = await decode(f);
      flipped.push(
        await encode(stage === 'frames' ? flipAroundColumn(img, asset.pivot.x) : flipHorizontal(img))
      );
    }
    project.writeFrames(asset.id, stage, animation, target, flipped);
    written.push(target);
  }
  return written;
}

/** Canvas size providers should draw at: the asset canvas × the style guide's workingScale */
export function workingSize(project: Project, asset: AssetRecord) {
  const scale = project.styleGuide().resolution.workingScale;
  return { width: Math.round(asset.canvas.width * scale), height: Math.round(asset.canvas.height * scale) };
}

/**
 * Fit a provider image onto the working canvas, standing on the (scaled) pivot
 * and baseline. Tiles fill the whole cell instead: they're scaled to it
 * (cropping the longer side), never trimmed or padded.
 */
export async function fitForAsset(project: Project, asset: AssetRecord, png: Buffer, fitScale?: number): Promise<Buffer> {
  const style = project.styleGuide();
  const scale = style.resolution.workingScale;
  if (asset.kind === 'tileset') {
    const size = workingSize(project, asset);
    const { width, height } = await imageSize(png);
    if (width === size.width && height === size.height) return png;
    return sharp(png).resize(size.width, size.height, { fit: 'cover', kernel: style.render === 'pixel' ? 'nearest' : 'lanczos3' }).png().toBuffer();
  }
  return fitToCanvas(png, workingSize(project, asset), {
    kernel: style.resolution.downscaleKernel,
    pivotX: (asset.pivot.x + 0.5) * scale,
    baselineY: Math.round((asset.baselineY + 1) * scale) - 1,
    scale: fitScale,
  });
}

/** Make sure an animation exists on the record (and becomes the default if there is none). */
export function ensureAnimation(project: Project, assetId: string, animation: string, frames: number) {
  let asset = project.asset(assetId);
  const existing = asset.animations[animation];
  if (!existing) {
    asset = project.updateAsset(assetId, {
      animations: { [animation]: { frames, fps: frames > 1 ? 10 : 1, mode: 'repeat' } },
    });
  } else if (existing.frames !== frames) {
    asset = project.updateAsset(assetId, { animations: { [animation]: { frames } } });
  }
  if (!asset.defaultAnimation) asset = project.updateAsset(assetId, { defaultAnimation: animation });
  return asset;
}

// -----------------------------------------------------------------------------
// Running an op
// -----------------------------------------------------------------------------

export type RunOpOptions = {
  asset: AssetRecord;
  provider: Provider;
  /** provenance op name, e.g. generate_image */
  op: string;
  kind: JobKind;
  /** one or more provider calls that make up this op */
  submit: () => Promise<Submitted | Submitted[]>;
  target?: JobTarget;
  estimate?: Usage;
  note?: string;
  timeoutSec: number;
  /** extra fields stored on the pending op (a function can read the submit response) */
  extra?: Partial<PendingOp> | ((sub: Submitted) => Partial<PendingOp>);
  /** false when the result leaves the export as it was (see ProvenanceEntry) */
  affectsExport?: boolean;
  /** called with the submit result before waiting (e.g. to store a character id) */
  onSubmitted?: (sub: Submitted, genId: string) => void;
};

/**
 * Send several requests that make up one op, one after another. If a later one
 * fails, the ones already sent (and paid for) are kept and the failure becomes
 * a warning; only a failure of the very first request is thrown.
 */
export async function submitEach<T>(
  items: T[],
  send: (item: T) => Promise<Submitted>,
  label: (item: T) => string
): Promise<Submitted[]> {
  const subs: Submitted[] = [];
  for (const [i, item] of items.entries()) {
    try {
      subs.push(await send(item));
    } catch (e) {
      if (!subs.length) throw e;
      const rest = items.slice(i).map(label).join(', ');
      subs[subs.length - 1].warnings = [
        ...(subs[subs.length - 1].warnings ?? []),
        `Request for ${label(item)} failed, so ${rest} ${items.length - i > 1 ? 'were' : 'was'} not sent: ${describeError(e)}`,
      ];
      break;
    }
  }
  return subs;
}

function combine(list: Submitted[]): Submitted & { syncPayloads: unknown[] } {
  const usages = list.map(s => s.usage).filter((u): u is Usage => !!u);
  return {
    endpoint: list[0]?.endpoint ?? '',
    body: list.length === 1 ? list[0].body : list.map(s => s.body),
    response: list.length === 1 ? list[0].response : list.map(s => s.response),
    jobs: list.flatMap(s => s.jobs),
    usage: usages.length
      ? {
          amount: usages.reduce((t, u) => t + u.amount, 0),
          unit: usages[0].unit,
          usd: usages.every(u => u.usd != null) ? usages.reduce((t, u) => t + (u.usd ?? 0), 0) : undefined,
          note: usages.map(u => u.note).filter(Boolean).join('; ') || undefined,
        }
      : undefined,
    syncPayloads: list.filter(s => !s.jobs.length).map(s => s.response),
    warnings: list.flatMap(s => s.warnings ?? []),
  };
}

export async function runOp(project: Project, providers: Providers, o: RunOpOptions): Promise<OpResult> {
  project.spendGate?.({ provider: o.provider.name, kind: o.kind, op: o.op, assetId: o.asset.id, estimate: o.estimate });
  assertBudget(project, o.provider.name, o.estimate, o.asset.id);
  const genId = newId('gen');
  const task = project.taskFor(o.asset.id);
  const raw = await o.submit();
  const sub = combine(Array.isArray(raw) ? raw : [raw]);
  const request = redactImages(sub.body);
  saveSource(project, o.asset.id, genId, 'request.json', request);
  saveSource(project, o.asset.id, genId, 'response.json', sub.response);
  project.record({
    id: genId,
    assetId: o.asset.id,
    op: o.op,
    provider: o.provider.name,
    endpoint: sub.endpoint,
    request,
    note: o.note,
    cost: sub.usage,
    affectsExport: o.affectsExport,
  });
  const costRecorded = !!recordCost(project, { provider: o.provider.name, op: o.op, genId, assetId: o.asset.id, usage: sub.usage });
  o.onSubmitted?.(sub, genId);

  const op: PendingOp = {
    id: genId,
    kind: o.kind,
    provider: o.provider.name,
    createdAt: new Date().toISOString(),
    jobs: sub.jobs,
    request,
    target: o.target,
    costRecorded,
    ...(task ? { task } : {}),
    ...(typeof o.extra === 'function' ? o.extra(sub) : o.extra),
  };

  if (!sub.jobs.length) {
    project.db().putJob(o.asset.id, op, 'done');
    const synthetic: JobState[] = sub.syncPayloads.map((p, i) => ({ id: `${genId}-${i}`, status: 'completed', raw: p }));
    const warnings = await importOp(project, providers, o.asset.id, op, synthetic, true);
    return { assetId: o.asset.id, done: [genId], pending: [], warnings: [...(sub.warnings ?? []), ...warnings] };
  }
  project.addPending(o.asset.id, op);
  const collected = await collectPending(project, providers, o.asset.id, o.timeoutSec, [genId]);
  return { ...collected, warnings: [...(sub.warnings ?? []), ...collected.warnings] };
}

/** Wait for (some of) an asset's pending jobs and import whatever has finished. */
export async function collectPending(
  project: Project,
  providers: Providers,
  assetId: string,
  timeoutSec: number,
  only?: string[]
): Promise<OpResult> {
  const deadline = Date.now() + timeoutSec * 1000;
  const result: OpResult = { assetId, done: [], pending: [], warnings: [] };
  for (const op of project.pending(assetId)) {
    if (only && !only.includes(op.id)) continue;
    // Once a job is submitted, nothing here may throw: a poll that fails leaves
    // the op pending (it's paid for), with the reason, for job_wait to resume.
    let polled: Awaited<ReturnType<Provider['waitForJobs']>>;
    try {
      const provider = providers.configure(project, providers.get(op.provider));
      polled = await provider.waitForJobs(
        op.jobs.map(j => j.jobId),
        Math.max(0, deadline - Date.now()),
        (d, t) => log(`${op.id}: ${d}/${t} jobs finished`)
      );
    } catch (e) {
      result.pending.push(op);
      result.warnings.push(`${op.id}: couldn't check the job (${describeError(e)}); it is still pending.`);
      continue;
    }
    const { finished, pending, error } = polled;
    if (pending.length) {
      result.pending.push(op);
      if (error) result.warnings.push(`${op.id}: ${op.provider} couldn't be polled (${error}); the job is still pending.`);
      continue;
    }
    if (!op.costRecorded) {
      const usages = finished.map(j => j.usage).filter((u): u is Usage => !!u);
      if (usages.length) {
        recordCost(project, {
          provider: op.provider,
          op: op.kind,
          genId: op.id,
          assetId,
          task: op.task,
          usage: {
            amount: usages.reduce((t, u) => t + u.amount, 0),
            unit: usages[0].unit,
            usd: usages.every(u => u.usd != null) ? usages.reduce((t, u) => t + (u.usd ?? 0), 0) : undefined,
            estimated: usages.some(u => u.estimated) || undefined,
            note: usages.map(u => u.note).filter(Boolean).join('; ') || undefined,
          },
        });
      }
    }
    try {
      result.warnings.push(...(await importOp(project, providers, assetId, op, finished, false)));
      const failed = finished.every(j => j.status === 'failed');
      project.finishPending(op, failed ? 'failed' : 'done', failed ? finished.map(j => j.error).filter(Boolean).join('; ') : undefined);
      result.done.push(op.id);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      project.finishPending(op, 'failed', message);
      result.warnings.push(`${op.id}: import failed: ${message}`);
    }
  }
  return result;
}

/** Cancel a pending provider op (best effort at the provider) */
export async function cancelPending(project: Project, providers: Providers, jobId: string): Promise<string> {
  const row = project.db().job(jobId);
  if (!row) throw new Error(`No job ${jobId}`);
  if (row.status !== 'pending') return `${jobId} is already ${row.status}`;
  const provider = providers.get(row.op.provider);
  const errors: string[] = [];
  for (const j of row.op.jobs) {
    try {
      await provider.cancelJob(j.jobId);
    } catch (e) {
      errors.push(e instanceof Error ? e.message : String(e));
    }
  }
  project.finishPending(row.op, 'cancelled');
  return `Cancelled ${jobId}${errors.length ? ` (provider said: ${errors.join('; ')})` : ''}`;
}

// -----------------------------------------------------------------------------
// Importing results
// -----------------------------------------------------------------------------

async function importOp(
  project: Project,
  providers: Providers,
  assetId: string,
  op: PendingOp,
  finished: JobState[],
  sync: boolean
): Promise<string[]> {
  const provider = providers.get(op.provider);
  const warnings: string[] = [];
  const ok: JobState[] = [];
  for (const job of finished) {
    if (job.status === 'failed') {
      warnings.push(`Job ${job.id} failed: ${job.error ?? JSON.stringify(redactImages(job.raw)).slice(0, 400)}`);
    } else {
      ok.push(job);
      if (!sync) saveSource(project, assetId, op.id, jobFileName(job.id), provider.jobPayload(job));
    }
  }
  if (!ok.length) return warnings;

  if (provider instanceof PixelLabClient && op.kind === 'character') {
    return [...warnings, ...(await importCharacterImages(project, provider, assetId, op, ok))];
  }
  if (provider instanceof PixelLabClient && op.kind === 'animation' && op.interpolation) {
    return [...warnings, ...(await importInterpolation(project, provider, assetId, op, ok))];
  }
  if (provider instanceof PixelLabClient && op.kind === 'animation') {
    return [...warnings, ...(await importPixelLabAnimation(project, provider, assetId, op, ok))];
  }
  if (op.kind === 'animation') {
    return [...warnings, ...(await importSheetAnimation(project, provider, assetId, op, ok))];
  }
  if (op.kind === 'tileset') {
    return [...warnings, ...(await importTilesetOp(project, provider, assetId, op, ok))];
  }
  if (op.kind === 'layers') {
    return [...warnings, ...(await importLayers(project, provider, assetId, op, ok))];
  }
  if (op.kind === 'skeleton') {
    return [...warnings, ...(await importEstimate(project, provider, assetId, op, ok))];
  }
  if (op.kind === 'proxy') {
    return [...warnings, ...(await importProxyStep(project, provider, assetId, op, ok))];
  }
  if (op.kind === 'depth') {
    return [...warnings, ...(await importDepth(project, provider, assetId, op, ok))];
  }
  if (op.kind === 'reference') {
    return [...warnings, ...(await importReferenceOp(project, provider, assetId, op, ok))];
  }
  if (op.kind === 'model') {
    return [...warnings, ...(await importModel(project, provider, assetId, op, ok))];
  }
  if (op.kind === 'redraw') {
    return [...warnings, ...(await importRedraw(project, provider, assetId, op, ok))];
  }
  if (op.kind === 'rig') {
    return [...warnings, ...(await importRig(project, provider, assetId, op, ok))];
  }
  if (op.kind === 'clip') {
    return [...warnings, ...(await importClips(project, provider, assetId, op, ok))];
  }
  if (op.kind === 'upscale') {
    // Phase 21: kept in sources/ as the larger picture behind the still; nothing in raw/ changes
    const [r] = await resultsOf(provider, op, ok);
    if (!r) return [...warnings, 'The upscale came back without an image.'];
    const png = await asPng(r.png);
    saveSource(project, assetId, op.id, 'upscaled.png', png);
    const size = await imageSize(png);
    return [...warnings, `Upscaled to ${size.width}×${size.height}: ${project.rel(path.join(project.sourcesDir(assetId, op.id), 'upscaled.png'))}. Rotations, 3D models and transfers from that still now start from it.`];
  }
  if (op.kind === 'motion' && op.video) {
    return [...warnings, ...(await importVideoOp(project, provider, assetId, op, ok))];
  }
  if (op.kind === 'motion') {
    return [...warnings, ...(await importMeshyOp(project, provider, assetId, op, ok))];
  }
  if (op.kind === 'body') {
    return [...warnings, ...(await importBodyOp(project, provider, assetId, op, ok))];
  }
  if (op.pose) {
    // a named pose (Phase 18): its still, and Ludo's suggested motion prompt kept as the animation's action
    const placed = await importImages(project, provider, assetId, op, ok);
    const payload = provider.jobPayload(ok[0]);
    const prompt = Array.isArray(payload) ? (payload[0] as { motion_prompt?: unknown })?.motion_prompt : undefined;
    const anim = op.target?.animation;
    if (typeof prompt === 'string' && prompt && anim && op.target?.stage === 'raw' && project.asset(assetId).animations[anim]) project.updateAsset(assetId, { animations: { [anim]: { ...project.asset(assetId).animations[anim], action: prompt } } });
    return [...warnings, ...placed, ...(typeof prompt === 'string' && prompt ? [`Ludo's motion prompt for it: "${prompt}"`] : [])];
  }
  return [...warnings, ...(await importImages(project, provider, assetId, op, ok))];
}

/** Results of finished jobs, each tagged with the job's direction when the image itself has none */
export async function resultsOf(provider: Provider, op: PendingOp, jobs: JobState[]): Promise<ResultImage[]> {
  const out: ResultImage[] = [];
  for (const job of jobs) {
    const jobDir = op.jobs.find(j => j.jobId === job.id)?.direction;
    for (const r of await provider.resultImages(provider.jobPayload(job))) {
      const direction = r.direction ?? jobDir;
      out.push({ ...r, direction: (direction && op.proxy?.turned?.[direction]) ?? direction });
    }
  }
  return out;
}

/** Fallback order for an unkeyed list of 8 rotations (unverified; check the contact sheet) */
const ROTATION_FALLBACK_ORDER = ['south', 'south-east', 'east', 'north-east', 'north', 'north-west', 'west', 'south-west'];

/** Generic images: generate/edit/remove-background/rotation → raw or candidates */
async function importImages(project: Project, provider: Provider, assetId: string, op: PendingOp, jobs: JobState[]): Promise<string[]> {
  const results = await resultsOf(provider, op, jobs);
  if (!results.length) return [`${op.id}: ${provider.name} returned no images`];
  results.forEach((r, i) => saveSource(project, assetId, op.id, `${r.direction ?? 'image'}-${String(i + 1).padStart(2, '0')}.png`, r.png));
  return placeImages(project, assetId, op, results);
}

/** A generation's images, where it aimed them. asset_revert replays this from sources/. */
export async function placeImages(project: Project, assetId: string, op: PendingOp, results: Pick<ResultImage, 'png' | 'direction'>[]): Promise<string[]> {
  const warnings: string[] = [];
  const asset = project.asset(assetId);
  const target: JobTarget = op.target ?? { stage: 'raw' };
  const inputFrame = op.kind === 'edit' ? path.join(project.sourcesDir(assetId, op.id), 'input-frame.png') : undefined;
  if (inputFrame && fs.existsSync(inputFrame)) return placeEdits(project, assetId, op, results, inputFrame);

  // renders of one model share a scale: fitting each alone would lose it
  const stills = op.proxy?.step === 'stills';
  const style = project.styleGuide();
  const sharedScale = stills
    ? await sharedFitScale(results.map(r => r.png), workingSize(project, asset), { kernel: style.resolution.downscaleKernel })
    : undefined;
  const fitted: Buffer[] = [];
  for (const r of results) fitted.push(await fitForAsset(project, asset, r.png, sharedScale));

  if (target.stage === 'candidates') {
    const dir = project.candidatesDir(assetId, op.id);
    fs.mkdirSync(dir, { recursive: true });
    fitted.forEach((buf, i) => fs.writeFileSync(path.join(dir, `${String(i + 1).padStart(2, '0')}.png`), buf));
    fs.writeFileSync(path.join(dir, 'target.json'), JSON.stringify({ provider: op.provider, kind: op.kind, ...target }, null, 2));
    return warnings;
  }

  const anim = target.animation ?? DEFAULT_STAND_ANIMATION;
  if (op.kind === 'rotation') {
    const unkeyed = results.every(r => !r.direction);
    if (unkeyed && results.length === 8) {
      warnings.push('Rotations came back without direction keys; assigned in the documented order. Check the contact sheet.');
    }
    const wanted = new Set(generatedDirections(asset.directions, asset.mirror));
    const written: string[] = [];
    results.forEach((r, i) => {
      const pDir = r.direction ?? (unkeyed && results.length === 8 ? ROTATION_FALLBACK_ORDER[i] : undefined);
      const ours = pDir ? fromProviderDirection(pDir, asset.directions) : undefined;
      if (!ours || (ours === target.direction && !stills) || written.includes(ours)) return;
      // a free real view of a flipped direction: kept for the mirror check
      if (ours in asset.mirror) {
        project.writeFrames(assetId, 'unmirrored', anim, ours, [fitted[i]]);
        return;
      }
      if (!wanted.has(ours)) return;
      project.writeFrames(assetId, 'raw', anim, ours, [fitted[i]]);
      written.push(ours);
      // the source was asked for too and is now this render: the model still stands for it
      if (ours === target.direction) project.updateAsset(assetId, { proxy: { sourceHash: sha256(fitted[i]) } });
    });
    const requested = ((op.request as Record<string, unknown>)?.wanted as string[] | undefined) ?? [];
    const missing = requested.filter(d => !written.includes(d));
    if (missing.length) warnings.push(`No rotation returned for: ${missing.join(', ')}`);
    ensureAnimation(project, assetId, anim, 1);
    await applyMirror(project, project.asset(assetId), 'raw', anim);
    const mirror = await mirrorWarning(project, assetId, anim);
    return mirror ? [...warnings, mirror] : warnings;
  }

  const direction = target.direction ?? asset.directions[0];
  if (target.frame !== undefined) {
    const files = project.listFrameFiles(assetId, 'raw', anim, direction);
    const frames: Buffer[] = files.map(f => fs.readFileSync(f));
    frames[Math.min(target.frame, frames.length)] = fitted[0];
    project.writeFrames(assetId, 'raw', anim, direction, frames);
  } else {
    project.writeFrames(assetId, 'raw', anim, direction, [fitted[0]]);
  }
  if (results.length > 1) warnings.push(`${results.length} images returned; used the first (use generate_variations to pick).`);
  const frameCount = project.listFrameFiles(assetId, 'raw', anim, direction).length;
  ensureAnimation(project, assetId, anim, frameCount);
  await applyMirror(project, project.asset(assetId), 'raw', anim);
  if (frameCount === 1) {
    const mirror = await mirrorWarning(project, assetId, anim);
    if (mirror) warnings.push(mirror);
  }
  return warnings;
}

/**
 * An edit, put back on the frame it was made from (QA round, 22 Nov 2026): the
 * provider's image is brought to the frame's own size rather than refitted (an
 * edit keeps the framing), and with a mask only the masked area is taken from
 * it. An edit that moved, rescaled or cropped the figure isn't applied: it's
 * kept as a candidate to look at, and the frame stays as it was.
 */
async function placeEdits(project: Project, assetId: string, op: PendingOp, results: Pick<ResultImage, 'png' | 'direction'>[], inputFrame: string): Promise<string[]> {
  const { checkEdit, compositeEdit, toFrameSize } = await import('../image/composite.js');
  const warnings: string[] = [];
  const target: JobTarget = op.target ?? { stage: 'raw' };
  const original = await decode(inputFrame);
  const maskFile = path.join(project.sourcesDir(assetId, op.id), 'input-mask.png');
  const mask = fs.existsSync(maskFile) ? await toFrameSize(await decode(maskFile), original.width, original.height) : undefined;
  const placed: { png: Buffer; moved: boolean; what: string }[] = [];
  for (const [i, r] of results.entries()) {
    const edited = await toFrameSize(await decode(r.png), original.width, original.height);
    const check = checkEdit(original, edited, mask);
    const f = check.figure;
    const what = [
      mask ? `outside the mask its outline matches the frame's by ${Math.round(check.outsideIoU * 100)}%` : '',
      f ? `its figure is ${f.height}× as tall${f.shift > 0.05 ? `, moved ${Math.round(f.shift * 100)}% of its height` : ''}${f.cropped ? ', and cut off at the edge' : ''}` : 'it has no figure',
    ].filter(Boolean).join('; ');
    placed.push({ png: await encode(mask && !check.moved ? compositeEdit(original, edited, mask) : edited), moved: check.moved, what: `${results.length > 1 ? `#${i + 1}: ` : ''}${what}` });
  }
  if (target.stage === 'candidates') {
    const dir = project.candidatesDir(assetId, op.id);
    fs.mkdirSync(dir, { recursive: true });
    placed.forEach((p, i) => fs.writeFileSync(path.join(dir, `${String(i + 1).padStart(2, '0')}.png`), p.png));
    fs.writeFileSync(path.join(dir, 'target.json'), JSON.stringify({ provider: op.provider, kind: op.kind, ...target }, null, 2));
    const moved = placed.filter(p => p.moved);
    if (moved.length) warnings.push(`${moved.length} of ${placed.length} candidates redrew the figure instead of editing it (${moved.map(p => p.what).join('; ')}): ${mask ? 'those are kept as the provider drew them, not pasted into the mask' : 'check them'}.`);
    return warnings;
  }
  const anim = target.animation ?? DEFAULT_STAND_ANIMATION;
  const direction = target.direction ?? project.asset(assetId).directions[0];
  const first = placed[0];
  if (first.moved) {
    // not half-pasted: the frame stays, and the edit waits as a candidate
    const dir = project.candidatesDir(assetId, op.id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, '01.png'), first.png);
    fs.writeFileSync(path.join(dir, 'target.json'), JSON.stringify({ provider: op.provider, kind: op.kind, ...target }, null, 2));
    warnings.push(`${op.provider} redrew the figure instead of editing it (${first.what}), so the frame wasn't changed. The edit is candidate 1 of ${op.id}: look at it, and candidate_select it if it's wanted after all; or edit again (OpenAI treats a mask as a hint; Ludo keeps more of the figure).`);
    return warnings;
  }
  const files = project.listFrameFiles(assetId, 'raw', anim, direction);
  const frames: Buffer[] = files.map(f => fs.readFileSync(f));
  frames[Math.min(target.frame ?? 0, frames.length)] = first.png;
  project.writeFrames(assetId, 'raw', anim, direction, frames);
  if (mask) warnings.push(`Kept the frame outside the mask; ${first.what}.`);
  if (results.length > 1) warnings.push(`${results.length} images returned; used the first (use generate_variations to pick).`);
  ensureAnimation(project, assetId, anim, project.listFrameFiles(assetId, 'raw', anim, direction).length);
  await applyMirror(project, project.asset(assetId), 'raw', anim);
  return warnings;
}

/** PNG bytes: providers sometimes send WebP (or JPEG) as a sheet, which would be saved under a .png name */
export async function asPng(bytes: Buffer): Promise<Buffer> {
  const png = bytes.length > 8 && bytes.readUInt32BE(0) === 0x89504e47;
  return png ? bytes : sharp(bytes).png().toBuffer();
}

/** Image-to-animation providers (Ludo) return one sprite sheet per direction */
async function importSheetAnimation(project: Project, provider: Provider, assetId: string, op: PendingOp, jobs: JobState[]): Promise<string[]> {
  const warnings: string[] = [];
  const asset = project.asset(assetId);
  const anim = op.animation ?? op.target?.animation ?? 'anim';
  for (const job of jobs) {
    const flags = provider.jobPayload(job) as { bad_loop?: unknown; out_of_frame?: unknown } | undefined;
    const label = op.jobs.find(j => j.jobId === job.id)?.direction ?? job.id;
    if (flags?.bad_loop) warnings.push(`${provider.name} says ${anim} (${label}) doesn't loop cleanly: check the seam.`);
    if (flags?.out_of_frame) warnings.push(`${provider.name} says ${anim} (${label}) leaves the frame.`);
  }
  for (const r of await resultsOf(provider, op, jobs)) {
    // a turned rig's views come back under the view's name (Phase 21)
    const seen = r.direction ? op.viewOf?.[r.direction] ?? r.direction : undefined;
    const ours = seen ? fromProviderDirection(seen, asset.directions) ?? (asset.directions.includes(seen) ? seen : undefined) : op.target?.direction;
    if (!ours) {
      warnings.push(`A sheet came back without a direction; skipped.`);
      continue;
    }
    // Ludo sends WebP: saved as what its name says
    const png = await asPng(r.png);
    saveSource(project, assetId, op.id, `${ours}-sheet.png`, png);
    warnings.push(...(await placeSheet(project, asset, op, anim, ours, png, r.sheet)));
  }
  const counts = Object.values(project.framesOnDisk(assetId, 'raw')[anim] ?? {}).map(f => f.length);
  if (counts.length) ensureAnimation(project, assetId, anim, Math.max(...counts));
  if (op.fpsFromResult && counts.length) {
    const lengths = jobs.flatMap(j => Number((provider.jobPayload(j) as { duration?: unknown } | undefined)?.duration) || []).sort((a, b) => a - b);
    const length = lengths[Math.floor(lengths.length / 2)];
    // a model's sheets (createDirectionalSprites) carry their own fps instead of a length
    const rates = jobs.flatMap(j => ((provider.jobPayload(j) as { sheets?: { fps?: unknown }[] } | undefined)?.sheets ?? []).map(s => Number(s.fps)).filter(f => f > 0)).sort((a, b) => a - b);
    const fps = length ? Math.max(1, Math.round(Math.max(...counts) / length)) : rates.length ? Math.round(rates[Math.floor(rates.length / 2)]) : undefined;
    if (fps) project.updateAsset(assetId, { animations: { [anim]: { fps } } });
  }
  await applyMirror(project, project.asset(assetId), 'raw', anim);
  return warnings;
}

/** One direction's sprite sheet, cut up and fitted into raw/. asset_revert replays this from sources/. */
export async function placeSheet(project: Project, asset: AssetRecord, op: PendingOp, anim: string, direction: string, png: Buffer, sheet?: ResultImage['sheet']): Promise<string[]> {
  const warnings: string[] = [];
  const style = project.styleGuide();
  const ws = style.resolution.workingScale;
  const cells = sheet ? await sliceGrid(png, { columns: sheet.columns, rows: sheet.rows }, { count: sheet.count }) : [png];
  // the character's still sets the scale, so a motion doesn't change its size
  const still = op.fromAnimation ? project.listFrameFiles(asset.id, 'raw', op.fromAnimation, direction)[0] : undefined;
  const stillImage = still ? await decode(still) : undefined;
  const box = stillImage ? alphaBBox(stillImage) : undefined;
  // seen live: a walk came back as a black silhouette, with a good motion, and Ludo reported no failure
  if (stillImage && brightness(await decode(cells[0])) < brightness(stillImage) / 4) {
    warnings.push(`${anim} (${direction}) came back far darker than its still, probably a black silhouette. Run this direction again, from a clean still.`);
  }
  const frames = await fitSequence(cells, workingSize(project, asset), {
    kernel: style.resolution.downscaleKernel,
    pivotX: (asset.pivot.x + 0.5) * ws,
    baselineY: Math.round((asset.baselineY + 1) * ws) - 1,
    heightOf: box ? box.bottom - box.top + 1 : undefined,
  });
  project.writeFrames(asset.id, 'raw', anim, direction, frames);
  return warnings;
}

/** Mean brightness of an image's opaque pixels */
function brightness(img: Rgba): number {
  let sum = 0;
  let n = 0;
  for (let i = 0; i < img.data.length; i += 4) {
    if (img.data[i + 3] <= 128) continue;
    sum += (img.data[i] + img.data[i + 1] + img.data[i + 2]) / 3;
    n++;
  }
  return n ? sum / n : 0;
}

/** One layer of a decomposition, as listed in layers/<genId>/layers.json */
export type LayerInfo = {
  /** 1-based, in the model's order */
  index: number;
  file: string;
  /** share of the image's pixels that are visible (alpha > 8) */
  coverage: number;
  bbox: { left: number; top: number; right: number; bottom: number } | null;
};

/**
 * Layer decomposition: every layer is kept full-size and aligned with the
 * source image, in layers/<genId>/, never fitted to the asset canvas. The model
 * works at a smaller size, so layers are scaled back up and take the source's
 * fine detail wherever they still show what it shows (image/detail.ts).
 */
async function importLayers(project: Project, provider: Provider, assetId: string, op: PendingOp, jobs: JobState[]): Promise<string[]> {
  const warnings: string[] = [];
  const results = await resultsOf(provider, op, jobs);
  if (!results.length) return [`${op.id}: ${provider.name} returned no layers`];
  const style = project.styleGuide();
  const kernel = style.render === 'pixel' ? 'nearest' : 'lanczos3';
  const dir = project.layersDir(assetId, op.id);
  fs.mkdirSync(dir, { recursive: true });
  const layers: LayerInfo[] = [];
  let returned: { width: number; height: number } | undefined;
  const restored: number[] = [];
  for (let i = 0; i < results.length; i++) {
    saveSource(project, assetId, op.id, `layer-${String(i + 1).padStart(2, '0')}.png`, results[i].png);
    let img = await decode(results[i].png);
    if (op.source && (img.width !== op.source.width || img.height !== op.source.height)) {
      const low = (returned = { width: img.width, height: img.height });
      img = await resize(img, op.source.width, op.source.height, kernel);
      const source = await decode(readFrameRef(project, project.asset(assetId), op.source.file));
      if (low.width < source.width && source.width === img.width && source.height === img.height) {
        const r = await restoreDetail(img, source, low.width, low.height, kernel);
        img = r.image;
        restored.push(r.restored);
      }
    }
    const file = path.join(dir, `${String(i + 1).padStart(2, '0')}.png`);
    fs.writeFileSync(file, await encode(img));
    let visible = 0;
    for (let p = 3; p < img.data.length; p += 4) if (img.data[p] > 8) visible++;
    layers.push({ index: i + 1, file: project.rel(file), coverage: Math.round((visible / (img.width * img.height)) * 1000) / 1000, bbox: alphaBBox(img) });
  }
  if (returned && op.source) {
    const share = Math.round((restored.reduce((a, b) => a + b, 0) / (restored.length || 1)) * 100);
    const detail = restored.length ? `, with the source's detail put back where they match it (${share}% of solid pixels)` : '';
    warnings.push(`Layers came back at ${returned.width}×${returned.height}; scaled up to the source's ${op.source.width}×${op.source.height}${detail}.`);
  }
  if (op.layerCount && results.length < op.layerCount) {
    warnings.push(`Asked for ${op.layerCount} layers and got ${results.length}. Replicate's safety filter drops layers it flags, even harmless ones (its logs are in sources/${op.id}/). If an object is missing, run it again with another seed.`);
  }
  const empty = layers.filter(l => !l.bbox).map(l => l.index);
  if (empty.length) warnings.push(`Layer(s) ${empty.join(', ')} are empty.`);
  fs.writeFileSync(
    path.join(dir, 'layers.json'),
    JSON.stringify({ genId: op.id, provider: op.provider, source: op.source, returned, createdAt: op.createdAt, ...(op.matte ? { matte: true } : {}), layers }, null, 2) + '\n'
  );
  return warnings;
}

// -----------------------------------------------------------------------------
// PixelLab characters
// -----------------------------------------------------------------------------

async function importCharacterImages(
  project: Project,
  client: PixelLabClient,
  assetId: string,
  op: PendingOp,
  jobs: JobState[]
): Promise<string[]> {
  const warnings: string[] = [];
  const asset = project.asset(assetId);
  const anim = op.animation ?? DEFAULT_STAND_ANIMATION;
  const byDir = new Map<string, Buffer>();

  for (const job of jobs) {
    for (const [dir, img] of imagesByDirection(client.jobPayload(job))) {
      if (!byDir.has(dir)) byDir.set(dir, await client.materialise(img));
    }
  }

  // Documented fallback: GET /characters/{id} → rotation_urls
  if (!byDir.size && op.characterId) {
    log('No direction images in job result; reading rotation_urls from the character');
    const detail = await client.getCharacter(op.characterId);
    saveSource(project, assetId, op.id, 'character.json', redactImages(detail));
    for (const [dir, url] of detailRotations(detail)) byDir.set(dir, await client.download(url));
  }

  if (!byDir.size && op.characterId) {
    log('No rotation_urls; falling back to the character ZIP');
    const zip = await client.exportZip(op.characterId);
    saveSource(project, assetId, op.id, 'character.zip', zip);
    const parsed = parseCharacterZip(zip);
    saveSource(project, assetId, op.id, 'zip-listing.json', { files: parsed.files, unmatched: parsed.unmatched });
    for (const [dir, buf] of parsed.rotations) byDir.set(dir, buf);
    if (!byDir.size) warnings.push(`ZIP contained no recognisable rotations (files: ${parsed.files.slice(0, 20).join(', ')})`);
  }

  for (const [providerDir, buf] of byDir) {
    if (fromProviderDirection(providerDir, asset.directions)) saveSource(project, assetId, op.id, `${providerDir}.png`, buf);
  }
  return [...warnings, ...(await placeCharacter(project, assetId, anim, byDir))];
}

/** A character's rotations, by provider direction, into raw/. asset_revert replays this from sources/. */
export async function placeCharacter(project: Project, assetId: string, anim: string, byDir: Map<string, Buffer>): Promise<string[]> {
  const warnings: string[] = [];
  const asset = project.asset(assetId);
  const written: string[] = [];
  for (const [providerDir, buf] of byDir) {
    const ours = fromProviderDirection(providerDir, asset.directions);
    if (!ours) continue;
    // PixelLab draws every rotation: keep the real views of flipped directions for the mirror check
    if (ours in asset.mirror) {
      project.writeFrames(assetId, 'unmirrored', anim, ours, [buf]);
      continue;
    }
    project.writeFrames(assetId, 'raw', anim, ours, [buf]);
    written.push(ours);
  }
  const missing = generatedDirections(asset.directions, asset.mirror).filter(d => !written.includes(d));
  if (missing.length) warnings.push(`No image returned for: ${missing.join(', ')}`);

  ensureAnimation(project, assetId, anim, 1);
  await applyMirror(project, project.asset(assetId), 'raw', anim);
  const mirror = await mirrorWarning(project, assetId, anim);
  if (mirror) warnings.push(mirror);
  return warnings;
}

function directionKeyInPath(p: string): string | undefined {
  // only trust a direction in the JSON path if it's a key, e.g. "images.south[2]"
  const m = p.match(/(?:^|\.)(north-east|north-west|south-east|south-west|north|south|east|west)(?:\[|\.|$)/);
  return m?.[1];
}

/**
 * PixelLab's in-betweens (Phase 18): each job holds one pair of keyframes'
 * frames, without the keyframes, so they're put back: k1, in-betweens, k2,
 * in-betweens, k3 (a loop's last keyframe dropped when it repeats the first).
 * Frames come back at the larger keyframe's size, so each is fitted to the first's.
 */
async function importInterpolation(project: Project, client: PixelLabClient, assetId: string, op: PendingOp, jobs: JobState[]): Promise<string[]> {
  const warnings: string[] = [];
  const asset = project.asset(assetId);
  const dir = project.sourcesDir(assetId, op.id);
  const keys = Array.from({ length: op.interpolation!.keyframes }, (_, i) => path.join(dir, `keyframe-${i + 1}.png`)).map(f => (fs.existsSync(f) ? fs.readFileSync(f) : undefined));
  if (keys.some(k => !k)) return [`${op.id}: the keyframes it was sent are missing from sources/${op.id}/`];
  const size = await sharp(keys[0]!).metadata();
  const fit = async (b: Buffer) => {
    const m = await sharp(b).metadata();
    if (m.width === size.width && m.height === size.height) return b;
    // the smaller keyframe is centred in the larger frame: centre-crop back
    return sharp(b).extract({ left: Math.max(0, Math.floor(((m.width ?? 0) - size.width!) / 2)), top: Math.max(0, Math.floor(((m.height ?? 0) - size.height!) / 2)), width: Math.min(m.width!, size.width!), height: Math.min(m.height!, size.height!) }).png().toBuffer();
  };
  const order = op.jobs.map(j => jobs.find(x => x.id === j.jobId));
  const frames: Buffer[] = [keys[0]!];
  for (const [i, job] of order.entries()) {
    const list = job ? animationImages(client.jobPayload(job)) : [];
    if (!list.length) warnings.push(`keyframes ${i + 1}–${i + 2}: no in-betweens came back`);
    for (const img of list) frames.push(await fit(await client.materialise(img)));
    frames.push(keys[i + 1]!);
  }
  if (op.interpolation!.dropLast) frames.pop();
  const direction = op.target?.direction ?? asset.directions[0];
  project.writeFrames(assetId, 'raw', op.animation!, direction, frames);
  frames.forEach((b, i) => saveSource(project, assetId, op.id, `${direction}-${String(i + 1).padStart(3, '0')}.png`, b));
  const spec = asset.animations[op.animation!];
  if (spec && spec.frames !== frames.length) project.updateAsset(assetId, { animations: { [op.animation!]: { ...spec, frames: frames.length } } });
  return warnings;
}

async function importPixelLabAnimation(
  project: Project,
  client: PixelLabClient,
  assetId: string,
  op: PendingOp,
  jobs: JobState[]
): Promise<string[]> {
  const warnings: string[] = [];
  const asset = project.asset(assetId);
  const anim = op.animation!;
  const singleDir = op.jobs.length === 1 ? op.jobs[0].direction : undefined;
  const keyed = new Map<string, Buffer[]>();
  const empty: string[] = [];

  for (const job of jobs) {
    const payload = client.jobPayload(job);
    const providerDir = op.jobs.find(j => j.jobId === job.id)?.direction ?? singleDir;
    // A payload may hold one direction (one job per direction) or several keyed by direction.
    let found = 0;
    for (const img of animationImages(payload)) {
      const d = directionKeyInPath(img.path) ?? providerDir;
      if (!d) continue;
      if (!keyed.has(d)) keyed.set(d, []);
      keyed.get(d)!.push(await client.materialise(img));
      found++;
    }
    if (!found && providerDir) empty.push(providerDir);
    // (a response with no jobs at all is reported below as a missing direction)
    else if (!found && op.jobs.some(j => j.jobId === job.id)) warnings.push(`Job ${job.id} finished but returned no images.`);
  }

  // Documented fallback: frame URLs under GET /characters/{id} → animations[]
  if (empty.length && op.characterId) {
    const detail = await client.getCharacter(op.characterId);
    saveSource(project, assetId, op.id, 'character.json', redactImages(detail));
    const name = (op.request as Record<string, unknown>)?.animation_name as string | undefined;
    const frames = detailAnimationFrames(detail, { groupId: op.animationGroupId, name });
    for (const d of empty) {
      const urls = frames.get(d);
      if (!urls?.length) {
        warnings.push(`Job for ${d} returned no images, and the character has no frames for it.`);
        continue;
      }
      keyed.set(d, await Promise.all(urls.map(u => client.download(u))));
    }
  }

  for (const [pDir, frames] of keyed) {
    const ours = fromProviderDirection(pDir, asset.directions);
    if (!ours) continue;
    let list = frames;
    // v3 includes the reference frame before the generated ones, even with keep_first_frame: false
    if (!op.keepFirstFrame && op.frameCount && list.length === op.frameCount + 1) list = list.slice(1);
    if (op.frameCount && list.length !== op.frameCount && list.length !== op.frameCount + 1) {
      warnings.push(`${ours}: asked for ${op.frameCount} frames, got ${list.length}.`);
    }
    project.writeFrames(assetId, 'raw', anim, ours, list);
    list.forEach((b, i) => saveSource(project, assetId, op.id, `${pDir}-${String(i + 1).padStart(3, '0')}.png`, b));
  }

  // Directions asked for (over one request or several) that got no job at all
  const requested = [op.request]
    .flat()
    .flatMap(b => ((b as Record<string, unknown> | undefined)?.directions as string[] | undefined) ?? []);
  const missing = requested.filter(d => !keyed.has(d) && !empty.includes(d));
  if (missing.length) {
    warnings.push(`No animation returned for: ${missing.map(d => fromProviderDirection(d, asset.directions) ?? d).join(', ')}`);
  }

  const counts = Object.values(project.framesOnDisk(assetId, 'raw')[anim] ?? {}).map(f => f.length);
  if (counts.length) project.updateAsset(assetId, { animations: { [anim]: { frames: Math.max(...counts) } } });
  await applyMirror(project, project.asset(assetId), 'raw', anim);
  return warnings;
}
