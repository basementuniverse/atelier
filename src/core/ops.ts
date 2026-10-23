import fs from 'node:fs';
import path from 'node:path';
import { Project, newId, type FrameStage, type PendingOp } from './project.js';
import type { AnimationSpec, AssetRecord } from './schema.js';
import { fromProviderDirection, generatedDirections, toProviderDirection } from './directions.js';
import { log } from './env.js';
import {
  PixelLabClient,
  extractCharacterId,
  extractJobs,
  imagesByDirection,
  jobPayload,
  parseCharacterZip,
  type JobState,
} from '../providers/pixellab.js';
import { collectImages, redactImages } from '../providers/images.js';
import { normaliseFrames, type NormaliseReport } from '../image/normalise.js';
import { decode, encode, flipAroundColumn, flipHorizontal } from '../image/raw.js';
import { contactSheet, sliceGrid, type ContactRow } from '../image/sheet.js';

export const DEFAULT_STAND_ANIMATION = 'stand';

// -----------------------------------------------------------------------------
// Prompt building
// -----------------------------------------------------------------------------

export function buildPrompt(project: Project, asset: AssetRecord, extra?: string): string {
  const style = project.styleGuide();
  const parts = [style.promptPrefix, asset.description, extra].map(s => s?.trim()).filter(Boolean);
  let prompt = parts.join(', ');
  if (style.negative.length) prompt += `. Avoid: ${style.negative.join(', ')}`;
  return prompt;
}

function readPaletteImage(project: Project): string | undefined {
  const file = project.styleGuide().providerStyle.pixellab.colorImage;
  if (!file) return undefined;
  const p = path.resolve(project.styleDir, file);
  if (!fs.existsSync(p)) throw new Error(`Palette image not found: ${project.rel(p)}`);
  return fs.readFileSync(p).toString('base64');
}

function saveSource(project: Project, assetId: string, genId: string, name: string, value: unknown) {
  const dir = project.sourcesDir(assetId, genId);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name);
  if (Buffer.isBuffer(value)) fs.writeFileSync(file, value);
  else fs.writeFileSync(file, JSON.stringify(value, null, 2));
  return file;
}

// -----------------------------------------------------------------------------
// Mirroring
// -----------------------------------------------------------------------------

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

// -----------------------------------------------------------------------------
// PixelLab: characters
// -----------------------------------------------------------------------------

export type OpResult = {
  assetId: string;
  done: string[];
  pending: PendingOp[];
  warnings: string[];
};

function pixellabStyleArgs(project: Project) {
  const s = project.styleGuide().providerStyle.pixellab;
  return {
    outline: s.outline,
    shading: s.shading,
    detail: s.detail,
    view: s.view,
    colorImage: readPaletteImage(project),
    forceColors: s.forceColors,
  };
}

export async function generateCharacter(
  project: Project,
  client: PixelLabClient,
  opts: {
    assetId: string;
    extraPrompt?: string;
    seed?: number;
    animation?: string;
    timeoutSec?: number;
    templateId?: string;
  }
): Promise<OpResult> {
  const asset = project.asset(opts.assetId);
  const style = project.styleGuide();
  const wanted = generatedDirections(asset.directions, asset.mirror);
  const providerDirs = wanted.map(d => {
    const p = toProviderDirection(d);
    if (!p) throw new Error(`Direction "${d}" has no PixelLab equivalent; use compass names (s, sw, w …) or left/right/up/down.`);
    return p;
  });
  const needs8 = providerDirs.some(d => d.includes('-'));
  const scale = style.resolution.workingScale;
  const request = {
    description: buildPrompt(project, asset, opts.extraPrompt),
    imageSize: { width: Math.round(asset.canvas.width * scale), height: Math.round(asset.canvas.height * scale) },
    directions: (needs8 ? 8 : 4) as 4 | 8,
    seed: opts.seed,
    templateId: opts.templateId,
    ...pixellabStyleArgs(project),
  };
  const genId = newId('gen');
  const { endpoint, body, response } = await client.createCharacter(request);
  saveSource(project, asset.id, genId, 'request.json', redactImages(body));
  saveSource(project, asset.id, genId, 'response.json', response);

  const characterId = extractCharacterId(response);
  if (characterId) {
    project.updateAsset(asset.id, { provider: { pixellab: { characterId } } });
  }
  project.record({
    id: genId,
    assetId: asset.id,
    op: 'generate_character',
    provider: 'pixellab',
    endpoint,
    request: redactImages(body),
    note: characterId ? `character ${characterId}` : 'no character id in response',
  });

  const op: PendingOp = {
    id: genId,
    kind: 'character',
    provider: 'pixellab',
    createdAt: new Date().toISOString(),
    animation: opts.animation ?? DEFAULT_STAND_ANIMATION,
    jobs: extractJobs(response),
    characterId,
    request: redactImages(body),
  };

  // Synchronous response with images already in it
  if (!op.jobs.length) {
    const warnings = await importCharacterImages(project, asset.id, op, [response], client);
    return { assetId: asset.id, done: [genId], pending: [], warnings };
  }

  project.setPending(asset.id, [...project.pending(asset.id), op]);
  return collectPending(project, client, asset.id, opts.timeoutSec ?? 120);
}

async function importCharacterImages(
  project: Project,
  assetId: string,
  op: PendingOp,
  payloads: unknown[],
  client: PixelLabClient
): Promise<string[]> {
  const warnings: string[] = [];
  let asset = project.asset(assetId);
  const anim = op.animation ?? DEFAULT_STAND_ANIMATION;
  const byDir = new Map<string, Buffer>();

  for (const payload of payloads) {
    for (const [dir, img] of imagesByDirection(payload)) {
      if (!byDir.has(dir)) byDir.set(dir, await client.materialise(img));
    }
  }

  if (!byDir.size && op.characterId) {
    log('No direction images in job result; falling back to character ZIP');
    const zip = await client.exportZip(op.characterId);
    saveSource(project, assetId, op.id, 'character.zip', zip);
    const parsed = parseCharacterZip(zip);
    saveSource(project, assetId, op.id, 'zip-listing.json', { files: parsed.files, unmatched: parsed.unmatched });
    for (const [dir, buf] of parsed.rotations) byDir.set(dir, buf);
    if (!byDir.size) warnings.push(`ZIP contained no recognisable rotations (files: ${parsed.files.slice(0, 20).join(', ')})`);
  }

  const written: string[] = [];
  for (const [providerDir, buf] of byDir) {
    const ours = fromProviderDirection(providerDir, asset.directions);
    if (!ours || ours in asset.mirror) continue;
    project.writeFrames(assetId, 'raw', anim, ours, [buf]);
    saveSource(project, assetId, op.id, `${providerDir}.png`, buf);
    written.push(ours);
  }
  const missing = generatedDirections(asset.directions, asset.mirror).filter(d => !written.includes(d));
  if (missing.length) warnings.push(`No image returned for: ${missing.join(', ')}`);

  if (!asset.animations[anim]) {
    asset = project.updateAsset(assetId, { animations: { [anim]: { frames: 1, fps: 1, mode: 'repeat' } } });
  }
  if (!asset.defaultAnimation) project.updateAsset(assetId, { defaultAnimation: anim });
  await applyMirror(project, project.asset(assetId), 'raw', anim);
  return warnings;
}

// -----------------------------------------------------------------------------
// PixelLab: animations
// -----------------------------------------------------------------------------

export async function animateFromPrompt(
  project: Project,
  client: PixelLabClient,
  opts: {
    assetId: string;
    animation: string;
    action?: string;
    template?: string;
    frames?: number;
    fps?: number;
    mode?: AnimationSpec['mode'];
    directions?: string[];
    seed?: number;
    keepFirstFrame?: boolean;
    timeoutSec?: number;
  }
): Promise<OpResult> {
  const asset = project.asset(opts.assetId);
  const characterId = asset.provider.pixellab?.characterId;
  if (!characterId) {
    throw new Error(`Asset "${asset.id}" has no PixelLab character yet. Run generate_character first.`);
  }
  if (!opts.action && !opts.template) throw new Error('Give either an action description or a template id.');
  const frames = opts.frames ?? 8;
  if (!opts.template && (frames < 4 || frames > 16 || frames % 2)) {
    throw new Error('PixelLab v3 animations take an even frame count from 4 to 16.');
  }

  const requested = (opts.directions ?? asset.directions).filter(d => asset.directions.includes(d));
  const toGenerate = generatedDirections(requested, asset.mirror);
  // a mirror target was requested but its source wasn't: generate the source
  for (const d of requested) {
    const src = asset.mirror[d];
    if (src && !toGenerate.includes(src)) toGenerate.push(src);
  }
  const providerDirs = toGenerate.map(d => toProviderDirection(d)!).filter(Boolean);

  const genId = newId('gen');
  const { endpoint, body, response } = await client.animateCharacter({
    characterId,
    mode: opts.template ? 'template' : 'v3',
    actionDescription: opts.action ? buildPromptAction(project, opts.action) : undefined,
    templateAnimationId: opts.template,
    frameCount: frames,
    directions: providerDirs,
    animationName: `${asset.id}-${opts.animation}`,
    seed: opts.seed,
  });
  saveSource(project, asset.id, genId, 'request.json', redactImages(body));
  saveSource(project, asset.id, genId, 'response.json', response);
  project.record({
    id: genId,
    assetId: asset.id,
    op: 'animate_from_prompt',
    provider: 'pixellab',
    endpoint,
    request: redactImages(body),
    note: `${opts.animation}: ${opts.action ?? opts.template}`,
  });

  let jobs = extractJobs(response);
  // If the API returned jobs without directions, assume request order
  jobs = jobs.map((j, i) => ({ ...j, direction: j.direction ?? providerDirs[i] }));

  project.updateAsset(asset.id, {
    animations: {
      [opts.animation]: {
        frames,
        fps: opts.fps ?? asset.animations[opts.animation]?.fps ?? 10,
        mode: opts.mode ?? asset.animations[opts.animation]?.mode ?? 'repeat',
        action: opts.action ?? `template:${opts.template}`,
      },
    },
  });

  const op: PendingOp = {
    id: genId,
    kind: 'animation',
    provider: 'pixellab',
    createdAt: new Date().toISOString(),
    animation: opts.animation,
    jobs,
    characterId,
    frameCount: opts.template ? undefined : frames,
    keepFirstFrame: opts.keepFirstFrame,
    request: redactImages(body),
  };

  if (!jobs.length) {
    const warnings = await importAnimation(project, client, asset.id, op, [{ id: genId, status: 'completed', raw: { last_response: response } }]);
    return { assetId: asset.id, done: [genId], pending: [], warnings };
  }
  project.setPending(asset.id, [...project.pending(asset.id), op]);
  return collectPending(project, client, asset.id, opts.timeoutSec ?? 180);
}

function buildPromptAction(project: Project, action: string): string {
  const prefix = project.styleGuide().promptPrefix.trim();
  return prefix ? `${action}. Style: ${prefix}` : action;
}

async function importAnimation(
  project: Project,
  client: PixelLabClient,
  assetId: string,
  op: PendingOp,
  finished: JobState[]
): Promise<string[]> {
  const warnings: string[] = [];
  const asset = project.asset(assetId);
  const anim = op.animation!;
  const singleDir = op.jobs.length === 1 ? op.jobs[0].direction : undefined;

  for (const job of finished) {
    if (job.status === 'failed') {
      warnings.push(`Job ${job.id} failed: ${JSON.stringify(redactImages(job.raw)).slice(0, 400)}`);
      continue;
    }
    const payload = jobPayload(job);
    saveSource(project, assetId, op.id, `job-${job.id}.json`, payload);
    const providerDir = op.jobs.find(j => j.jobId === job.id)?.direction ?? singleDir;

    // A payload may hold one direction (one job per direction) or several keyed by direction.
    const keyed = new Map<string, Buffer[]>();
    const images = collectImages(payload);
    for (const img of images) {
      const d = imagesByDirectionKey(img.path) ?? providerDir;
      if (!d) continue;
      if (!keyed.has(d)) keyed.set(d, []);
      keyed.get(d)!.push(await client.materialise(img));
    }
    if (!keyed.size) {
      warnings.push(`Job ${job.id}${providerDir ? ` (${providerDir})` : ''} finished but returned no images.`);
      continue;
    }

    for (const [pDir, frames] of keyed) {
      const ours = fromProviderDirection(pDir, asset.directions);
      if (!ours) continue;
      let list = frames;
      // v3 includes the reference frame before the generated ones
      if (!op.keepFirstFrame && op.frameCount && list.length === op.frameCount + 1) list = list.slice(1);
      project.writeFrames(assetId, 'raw', anim, ours, list);
      list.forEach((b, i) => saveSource(project, assetId, op.id, `${pDir}-${String(i + 1).padStart(3, '0')}.png`, b));
    }
  }

  const written = Object.keys(project.framesOnDisk(assetId, 'raw')[anim] ?? {});
  const counts = written.map(d => project.listFrameFiles(assetId, 'raw', anim, d).length);
  if (counts.length) {
    project.updateAsset(assetId, { animations: { [anim]: { frames: Math.max(...counts) } } });
  }
  await applyMirror(project, project.asset(assetId), 'raw', anim);
  return warnings;
}

function imagesByDirectionKey(p: string): string | undefined {
  // only trust a direction in the JSON path if it's a key, e.g. "images.south[2]"
  const m = p.match(/(?:^|\.)(north-east|north-west|south-east|south-west|north|south|east|west)(?:\[|\.|$)/);
  return m?.[1];
}

// -----------------------------------------------------------------------------
// Pending jobs
// -----------------------------------------------------------------------------

export async function collectPending(
  project: Project,
  client: PixelLabClient,
  assetId: string,
  timeoutSec: number
): Promise<OpResult> {
  const ops = project.pending(assetId);
  const stillPending: PendingOp[] = [];
  const done: string[] = [];
  const warnings: string[] = [];

  for (const op of ops) {
    const { finished, pending } = await client.waitForJobs(
      op.jobs.map(j => j.jobId),
      timeoutSec * 1000,
      (d, t) => log(`${op.id}: ${d}/${t} jobs finished`)
    );
    if (pending.length) {
      stillPending.push(op);
      continue;
    }
    if (op.kind === 'character') {
      warnings.push(...(await importCharacterImages(project, assetId, op, finished.map(jobPayload), client)));
    } else {
      warnings.push(...(await importAnimation(project, client, assetId, op, finished)));
    }
    done.push(op.id);
  }
  project.setPending(assetId, stillPending);
  return { assetId, done, pending: stillPending, warnings };
}

// -----------------------------------------------------------------------------
// Local frames
// -----------------------------------------------------------------------------

export async function importFrames(
  project: Project,
  opts: {
    assetId: string;
    animation: string;
    direction: string;
    files?: string[];
    sheet?: { file: string; columns?: number; rows?: number; cellWidth?: number; cellHeight?: number; count?: number };
    fps?: number;
    mode?: AnimationSpec['mode'];
  }
): Promise<{ written: number }> {
  const asset = project.asset(opts.assetId);
  if (!asset.directions.includes(opts.direction)) {
    throw new Error(`"${opts.direction}" is not one of this asset's directions (${asset.directions.join(', ')})`);
  }
  const resolve = (f: string) => path.resolve(project.root, f);
  let frames: Buffer[] = [];
  if (opts.sheet) {
    frames = await sliceGrid(resolve(opts.sheet.file), opts.sheet, { skipEmpty: true, count: opts.sheet.count });
  } else if (opts.files?.length) {
    frames = opts.files.map(f => fs.readFileSync(resolve(f)));
  } else {
    throw new Error('Give files or a sheet');
  }
  if (!frames.length) throw new Error('No frames found');
  project.writeFrames(asset.id, 'raw', opts.animation, opts.direction, frames);
  const existing = asset.animations[opts.animation];
  project.updateAsset(asset.id, {
    animations: {
      [opts.animation]: {
        frames: Math.max(frames.length, existing?.frames ?? 0),
        fps: opts.fps ?? existing?.fps ?? 10,
        mode: opts.mode ?? existing?.mode ?? 'repeat',
      },
    },
  });
  project.record({
    assetId: asset.id,
    op: 'import_frames',
    note: `${opts.animation}/${opts.direction}: ${frames.length} frame(s) from ${opts.sheet?.file ?? opts.files?.join(', ')}`,
  });
  await applyMirror(project, project.asset(asset.id), 'raw', opts.animation);
  return { written: frames.length };
}

export type NormaliseResult = {
  animation: string;
  direction: string;
  frames: number;
  mirroredFrom?: string;
  report?: NormaliseReport;
};

export async function normaliseAsset(
  project: Project,
  opts: { assetId: string; animation?: string; align?: 'set' | 'frame'; tolerance?: number }
): Promise<NormaliseResult[]> {
  const asset = project.asset(opts.assetId);
  const style = project.styleGuide();
  const raw = project.framesOnDisk(asset.id, 'raw');
  const animations = opts.animation ? [opts.animation] : Object.keys(raw);
  const results: NormaliseResult[] = [];

  for (const anim of animations) {
    const dirs = raw[anim];
    if (!dirs) throw new Error(`No raw frames for animation "${anim}"`);
    for (const dir of asset.directions) {
      const files = dirs[dir];
      const mirrorSource = asset.mirror[dir];
      if (mirrorSource && dirs[mirrorSource]) continue; // produced by mirroring below
      if (!files) continue;
      const { frames, report } = await normaliseFrames(
        files.map(f => fs.readFileSync(f)),
        {
          canvas: asset.canvas,
          pivot: asset.pivot,
          baselineY: asset.baselineY,
          align: opts.align ?? 'set',
          tolerance: opts.tolerance,
          workingScale: style.resolution.workingScale,
          kernel: style.resolution.downscaleKernel,
        }
      );
      project.writeFrames(asset.id, 'frames', anim, dir, frames);
      results.push({ animation: anim, direction: dir, frames: frames.length, report });
    }
    for (const target of await applyMirror(project, asset, 'frames', anim)) {
      results.push({
        animation: anim,
        direction: target,
        frames: project.listFrameFiles(asset.id, 'frames', anim, target).length,
        mirroredFrom: asset.mirror[target],
      });
    }
  }
  project.record({ assetId: asset.id, op: 'normalise_frames', note: animations.join(', ') });
  return results;
}

export async function assetContactSheet(
  project: Project,
  opts: { assetId: string; stage?: FrameStage; animation?: string; maxWidth?: number }
): Promise<Buffer> {
  const asset = project.asset(opts.assetId);
  const stage = opts.stage ?? 'frames';
  const onDisk = project.framesOnDisk(asset.id, stage);
  const rows: ContactRow[] = [];
  for (const anim of Object.keys(onDisk)) {
    if (opts.animation && anim !== opts.animation) continue;
    const dirs = asset.directions.filter(d => onDisk[anim][d]);
    if (dirs.every(d => onDisk[anim][d].length === 1)) {
      // single-frame poses: all directions on one row
      rows.push({
        label: anim,
        note: `1 frame × ${dirs.length} direction(s)`,
        frames: dirs.map(d => fs.readFileSync(onDisk[anim][d][0])),
        captions: dirs.map(d => (asset.mirror[d] ? `${d} ⇋${asset.mirror[d]}` : d)),
      });
      continue;
    }
    for (const dir of dirs) {
      const files = onDisk[anim][dir];
      rows.push({
        label: `${anim} / ${dir}`,
        note: `${files.length} frame(s)${asset.mirror[dir] ? `, mirror of ${asset.mirror[dir]}` : ''}`,
        frames: files.map(f => fs.readFileSync(f)),
      });
    }
  }
  if (!rows.length) throw new Error(`No ${stage} frames for "${asset.id}"${opts.animation ? ` / ${opts.animation}` : ''}`);
  return contactSheet(rows, {
    title: `${asset.id} — ${stage}`,
    pivot: stage === 'frames' ? asset.pivot : undefined,
    baselineY: stage === 'frames' ? asset.baselineY : undefined,
    maxWidth: opts.maxWidth,
  });
}
