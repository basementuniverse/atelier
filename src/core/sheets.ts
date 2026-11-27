import fs from 'node:fs';
import path from 'node:path';
import type { Project } from './project.js';
import type { Providers } from '../providers/registry.js';
import {
  LUDO_SHEET_CREDITS,
  LUDO_UPSCALE_CREDITS,
  LUDO_VIEW,
  LudoClient,
  sheetEditCredits,
  turnDirection,
  type LudoSheetEdit,
  type LudoViewPerspective,
} from '../providers/ludo.js';
import { directionsToGenerate, fromProviderDirection, toProviderDirection } from './directions.js';
import { DEFAULT_STAND_ANIMATION, jobFileName, runOp, submitEach, type OpResult } from './pipeline.js';
import { readFrameRef, readRefList } from './references.js';
import { largestSource, perspectiveFor, sha256 } from './proxy.js';
import type { AnimationSpec } from './schema.js';
import { alphaBBox, decode, imageSize } from '../image/raw.js';

/**
 * Phase 21: Ludo's sheets after the fact. Ludo keeps a sheet it made for 7
 * days and can change it: a new prompt, more room round the figure
 * (outpaint), a mended loop, finer detail (improve), the same motion from
 * another view (rotate), or the same video cut again with other settings for
 * free (adjust). Each needs the spritesheet_url it returned, which sources/
 * keeps in the job's payload.
 */

/** Frame counts Ludo's sheets take (square grids) */
const LUDO_FRAME_COUNTS = [4, 9, 16, 25, 36, 49, 64];

/** Ludo accepts its own sheets for this long */
export const LUDO_SHEET_DAYS = 7;

export type LudoSheet = {
  /** ours: s, sw, … */
  direction: string;
  url: string;
  /** the generation (gen_…) that made it */
  opId: string;
  /** when it was requested */
  at: string;
  ageDays: number;
  /** the video's length, s */
  seconds?: number;
  frames?: number;
  /** how it was made from another sheet, when it was */
  edit?: LudoSheetEdit['mode'];
  fromAnimation?: string;
  fpsFromResult?: boolean;
};

const PROVIDER_OF_VIEW = Object.fromEntries(Object.entries(LUDO_VIEW).map(([p, v]) => [v, p]));

/** Every sheet Ludo made for an animation, newest first */
export function ludoSheets(project: Project, assetId: string, animation: string): LudoSheet[] {
  const asset = project.asset(assetId);
  const out: LudoSheet[] = [];
  for (const row of project.db().jobs({ assetId, status: 'done', limit: 1000 })) {
    if (row.provider !== 'ludo' || row.op.kind !== 'animation') continue;
    if ((row.op.animation ?? row.op.target?.animation) !== animation) continue;
    const dir = project.sourcesDir(assetId, row.id);
    for (const job of row.op.jobs) {
      const file = path.join(dir, jobFileName(job.jobId));
      if (!fs.existsSync(file)) continue;
      let payload: Record<string, unknown>;
      try {
        payload = JSON.parse(fs.readFileSync(file, 'utf8'));
      } catch {
        continue;
      }
      const items = (Array.isArray(payload?.sheets) ? payload.sheets : [payload]) as Record<string, unknown>[];
      for (const item of items) {
        if (typeof item?.spritesheet_url !== 'string') continue;
        const providerDir = typeof item.direction === 'string' ? PROVIDER_OF_VIEW[item.direction] ?? job.direction : job.direction;
        const seen = providerDir ? row.op.viewOf?.[providerDir] ?? providerDir : undefined;
        const ours = seen ? fromProviderDirection(seen, asset.directions) ?? (asset.directions.includes(seen) ? seen : undefined) : row.op.target?.direction;
        if (!ours) continue;
        out.push({
          direction: ours,
          url: item.spritesheet_url,
          opId: row.id,
          at: row.createdAt,
          ageDays: (Date.now() - Date.parse(row.createdAt)) / 86_400_000,
          seconds: typeof item.duration === 'number' ? item.duration : typeof payload.duration === 'number' ? payload.duration : undefined,
          frames: typeof item.num_frames === 'number' ? item.num_frames : undefined,
          edit: row.op.sheetEdit?.mode as LudoSheet['edit'],
          fromAnimation: row.op.fromAnimation,
          fpsFromResult: row.op.fpsFromResult,
        });
      }
    }
  }
  return out.sort((a, b) => b.at.localeCompare(a.at));
}

export type SheetEditOptions = {
  assetId: string;
  animation: string;
  mode: LudoSheetEdit['mode'];
  /** the directions to change (rotate: the ones to draw; default every direction without frames yet, else every other one) */
  directions?: string[];
  /** prompt: the change (required); outpaint and rotate: optional instructions */
  prompt?: string;
  /** prompt: up to 5 pictures to guide it: frame references or paths */
  references?: string[];
  /** prompt: hydra (default) or griffin-hd; rotate: hydra (default) or hydra-plus */
  model?: string;
  /** prompt and rotate: seconds (default the source's) */
  duration?: number;
  /** a new frame count (4, 9, 16, 25, 36, 49 or 64); default the source's */
  frames?: number;
  loop?: boolean;
  /** adjust: the sprite's size in the sheet (-9 True Size, 0 the largest, or 32–384) */
  frameSize?: number;
  crop?: boolean;
  /** rotate: the direction whose sheet to turn (default the newest) */
  from?: string;
  /** rotate: the still pose each new view starts from (default 'stand') */
  fromAnimation?: string;
  fps?: number;
  timeoutSec?: number;
};

/** Modes that re-render the whole animation start from an original sheet; Ludo says edits of edits drift */
const FROM_LATEST = new Set<LudoSheetEdit['mode']>(['fix_loop', 'adjust']);

function ludoOf(project: Project, providers: Providers): LudoClient {
  const client = providers.choose(project, 'animate-image', 'ludo');
  if (!(client instanceof LudoClient)) throw new Error("Editing a sheet needs Ludo's API (LUDO_API_KEY).");
  return client;
}

/** The sheet an edit starts from: the newest, or the newest that isn't itself an edit (a new view counts as its own) */
function sourceSheet(sheets: LudoSheet[], direction: string, latest: boolean): LudoSheet | undefined {
  return sheets.find(s => s.direction === direction && (latest || !s.edit || s.edit === 'rotate'));
}

function tooOld(sheet: LudoSheet): string | undefined {
  if (sheet.ageDays <= LUDO_SHEET_DAYS) return undefined;
  return `${sheet.direction}'s sheet is ${Math.floor(sheet.ageDays)} days old, and Ludo only edits sheets from the last ${LUDO_SHEET_DAYS} days. Animate it again instead.`;
}

/**
 * Change an animation's Ludo sheets (Phase 21): each direction's new sheet
 * replaces its frames, fitted as the original was. Paid, except adjust.
 */
export async function editLudoSheet(project: Project, providers: Providers, opts: SheetEditOptions): Promise<OpResult> {
  const asset = project.asset(opts.assetId);
  const spec = asset.animations[opts.animation];
  if (!spec) throw new Error(`"${asset.id}" has no animation "${opts.animation}".`);
  const client = ludoOf(project, providers);
  const sheets = ludoSheets(project, asset.id, opts.animation);
  if (!sheets.length) {
    throw new Error(`"${asset.id}"'s ${opts.animation} has no sheet from Ludo to change: only animations Ludo drew (animate_from_prompt, animate_transfer_motion, animate_from_model with output video or ludo) can be edited this way.`);
  }
  if (opts.mode === 'prompt' && !opts.prompt) throw new Error('mode prompt needs a prompt: the one change to make, in under about 50 words.');
  if ((opts.mode === 'fix_loop' || opts.mode === 'improve') && opts.prompt) throw new Error(`mode ${opts.mode} takes no prompt.`);
  const warnings: string[] = [];
  const generated = directionsToGenerate(asset);

  type Target = { dir: string; sheet: LudoSheet; image?: Buffer };
  let targets: Target[];
  let fromAnimation: string | undefined;
  if (opts.mode === 'rotate') {
    const from = opts.from ?? sheets.find(s => !s.edit || s.edit === 'rotate')?.direction;
    const sheet = from ? sourceSheet(sheets, from, false) : undefined;
    if (!sheet) throw new Error(`No sheet of ${opts.animation} facing ${opts.from ?? 'any direction'} to turn. Sheets: ${[...new Set(sheets.map(s => s.direction))].join(', ')}.`);
    const old = tooOld(sheet);
    if (old) throw new Error(old);
    fromAnimation = opts.fromAnimation ?? DEFAULT_STAND_ANIMATION;
    const missing = generated.filter(d => d !== sheet.direction && !project.listFrameFiles(asset.id, 'raw', opts.animation, d).length);
    const wanted = opts.directions ? directionsToGenerate(asset, opts.directions).filter(d => d !== sheet.direction) : missing.length ? missing : generated.filter(d => d !== sheet.direction);
    if (!wanted.length) throw new Error(`Nothing to turn ${sheet.direction}'s sheet to: name directions other than ${sheet.direction}.`);
    targets = [];
    for (const dir of wanted) {
      const file = project.listFrameFiles(asset.id, 'raw', fromAnimation, dir)[0];
      if (!file) throw new Error(`No raw/${fromAnimation}/${dir} still for the new view to start from. Make the rotations first (generate_rotation).`);
      targets.push({ dir, sheet, image: await largestSource(project, asset, fs.readFileSync(file), warnings, 'Pass a larger still, or upscale_image it first.') });
    }
  } else {
    const wanted = opts.directions ? directionsToGenerate(asset, opts.directions) : [...new Set(sheets.map(s => s.direction))].filter(d => generated.includes(d));
    const latest = FROM_LATEST.has(opts.mode);
    targets = [];
    const none: string[] = [];
    for (const dir of wanted) {
      const sheet = sourceSheet(sheets, dir, latest);
      if (sheet) targets.push({ dir, sheet });
      else none.push(dir);
    }
    if (none.length) throw new Error(`No sheet from Ludo for ${opts.animation} facing ${none.join(', ')}. Leave them out, or rotate a sheet to them (mode rotate).`);
    if (!targets.length) throw new Error('No directions to change.');
    fromAnimation = targets[0].sheet.fromAnimation;
  }
  for (const t of targets) {
    const old = tooOld(t.sheet);
    if (old) throw new Error(old);
  }

  const refs = opts.mode === 'prompt' && opts.references?.length ? readRefList(project, asset, opts.references).slice(0, 5) : undefined;
  const editFor = (t: Target): LudoSheetEdit => {
    switch (opts.mode) {
      case 'prompt':
        return { mode: 'prompt', prompt: opts.prompt!, images: refs, model: opts.model, duration: opts.duration };
      case 'outpaint':
        return { mode: 'outpaint', prompt: opts.prompt };
      case 'adjust':
        return { mode: 'adjust', frameSize: opts.frameSize, crop: opts.crop };
      case 'rotate':
        return { mode: 'rotate', image: t.image!, prompt: opts.prompt, model: opts.model as 'hydra' | 'hydra-plus' | undefined, duration: opts.duration };
      default:
        return { mode: opts.mode };
    }
  };
  // the animation's own count, so a direction drawn from an original sheet matches one already cut again (seen live: 16 frames next to 9)
  const frames = opts.frames ?? (LUDO_FRAME_COUNTS.includes(spec.frames) && targets.some(t => t.sheet.frames !== spec.frames) ? spec.frames : undefined);
  const credits = targets.reduce((t, x) => t + sheetEditCredits(editFor(x), x.sheet.seconds ?? 2), 0);
  if (opts.fps !== undefined) project.updateAsset(asset.id, { animations: { [opts.animation]: { ...spec, fps: opts.fps } } });
  const retimed = opts.mode === 'rotate' || opts.mode === 'prompt' || frames !== undefined;
  const r = await runOp(project, providers, {
    asset,
    provider: client,
    op: 'animate_edit',
    kind: 'animation',
    estimate: { amount: Math.round(credits * 10) / 10, unit: 'credits' },
    timeoutSec: opts.timeoutSec ?? 300,
    note: `${opts.animation}: ${opts.mode}${opts.mode === 'rotate' ? ` ${targets[0].sheet.direction} → ${targets.map(t => t.dir).join(', ')}` : ` (${targets.map(t => t.dir).join(', ')})`}${opts.prompt ? `: ${opts.prompt}` : ''}`,
    target: { stage: 'raw', animation: opts.animation, sheet: true },
    extra: {
      animation: opts.animation,
      fromAnimation,
      fpsFromResult: opts.fps === undefined && (retimed || targets.some(t => t.sheet.fpsFromResult)),
      sheetEdit: { mode: opts.mode, of: targets[0].sheet.opId },
    },
    submit: () =>
      submitEach(
        targets,
        t => client.editSheet({ ...editFor(t), sheetUrl: t.sheet.url, frames, loop: opts.loop }, toProviderDirection(t.dir) ?? t.dir),
        t => t.dir
      ),
  });
  return warnings.length ? { ...r, warnings: [...warnings, ...r.warnings] } : r;
}

// -----------------------------------------------------------------------------
// Upscale
// -----------------------------------------------------------------------------

/** Ludo's limits for upscaleImage's source */
const UPSCALE_MAX = { pixels: 3_000_000, side: 2048 };

/**
 * Ludo's upscaleImage (Phase 21, 0.5 credits): a still at up to 4× its size,
 * kept in sources/ as the larger picture behind it. Rotations, 3D models and
 * transfers that work from a picture (largestSource) then send that instead of
 * the canvas-sized still. Nothing in raw/ changes.
 */
export async function upscaleStill(project: Project, providers: Providers, opts: { assetId: string; image?: string; timeoutSec?: number }): Promise<OpResult> {
  const asset = project.asset(opts.assetId);
  const client = providers.choose(project, 'image', 'ludo');
  if (!(client instanceof LudoClient)) throw new Error("upscale_image needs Ludo's API (LUDO_API_KEY).");
  const ref = opts.image ?? `raw:${asset.defaultAnimation ?? DEFAULT_STAND_ANIMATION}/${directionsToGenerate(asset)[0]}`;
  const still = readFrameRef(project, asset, ref);
  const size = await imageSize(still);
  if (size.width * size.height >= UPSCALE_MAX.pixels || Math.max(size.width, size.height) >= UPSCALE_MAX.side) {
    throw new Error(`${ref} is ${size.width}×${size.height}; Ludo upscales pictures under 3 megapixels and 2048 px.`);
  }
  return runOp(project, providers, {
    asset,
    provider: client,
    op: 'upscale_image',
    kind: 'upscale',
    estimate: { amount: LUDO_UPSCALE_CREDITS, unit: 'credits' },
    timeoutSec: opts.timeoutSec ?? 120,
    affectsExport: false,
    note: `${ref} (${size.width}×${size.height}) upscaled`,
    extra: { upscaleOf: sha256(still), source: { file: ref, width: size.width, height: size.height } },
    submit: () => client.upscale(still),
  });
}

// -----------------------------------------------------------------------------
// Sheets from a rigged model, drawn by Ludo
// -----------------------------------------------------------------------------

export type ModelSheetsOptions = {
  assetId: string;
  animation: string;
  /** a preset from motion_presets, retargeted onto the rig */
  preset?: string;
  /** or a clip of the rig's (model_clip): its animation GLB */
  clip?: string;
  /** the preset played on the other side */
  mirror?: boolean;
  directions?: string[];
  /** a Directional Sprites style (default providerStyle.ludo.proxy.style, else pixel_art for pixel art, plain_3d otherwise) */
  style?: string;
  styleParams?: Record<string, unknown>;
  perspective?: LudoViewPerspective;
  frames?: number;
  fps?: number;
  mode?: AnimationSpec['mode'];
  timeoutSec?: number;
};

/** The pixel styles' resolutions (character height in art pixels), from listDirectionalSpriteStyles */
const PIXEL_RESOLUTIONS = [32, 48, 64, 96, 128, 192, 256];

/** Ludo's model upload limit */
const MODEL_MAX_BYTES = 30 * 1024 * 1024;

/**
 * createDirectionalSprites (Phase 21): the rigged model playing a preset or
 * one of its clips, drawn by Ludo in a Directional Sprites style, one sheet a
 * direction on one floor and scale (1 credit a direction). The local renders
 * (output direct or pixel) are free; this is for Ludo's styles, the pixel
 * ones above all. `front` is how far the rig is turned to face s.
 */
export async function ludoSheetsFromModel(project: Project, providers: Providers, opts: ModelSheetsOptions, front: number): Promise<OpResult> {
  const asset = project.asset(opts.assetId);
  const rig = asset.model?.rig;
  if (!rig) throw new Error(`"${asset.id}" has no rigged model. Rig it first (rig_model).`);
  const client = providers.choose(project, 'proxy', 'ludo');
  if (!(client instanceof LudoClient)) throw new Error("output ludo needs Ludo's API (LUDO_API_KEY).");
  if (!!opts.preset === !!opts.clip) throw new Error('output ludo plays a Ludo preset (preset, from motion_presets) or one of the rig\'s clips (clip): give one. Library motions play locally (output direct or pixel) or as a guide video (output video).');
  const glb = fs.readFileSync(path.resolve(project.assetDir(asset.id), rig.file));
  if (glb.length > MODEL_MAX_BYTES) throw new Error(`The rigged model is ${(glb.length / 1048576).toFixed(1)} MB; Ludo takes up to 30 MB.`);
  const clip = opts.clip ? rig.clips.find(c => c.name === opts.clip) : undefined;
  if (opts.clip && !clip) throw new Error(`The rig has no clip "${opts.clip}". Clips: ${rig.clips.map(c => c.name).join(', ') || 'none'}.`);
  const animationUrl = clip ? `data:model/gltf-binary;base64,${fs.readFileSync(path.resolve(project.assetDir(asset.id), clip.file)).toString('base64')}` : undefined;

  const dirs = directionsToGenerate(asset, opts.directions);
  const warnings: string[] = [];
  if (Math.abs(front % 45) > 5 && Math.abs(front % 45) < 40) warnings.push(`The rig is turned ${Math.round(front)}° to face s, between Ludo's 45° views, so each sheet is up to ${Math.round(Math.min(front % 45, 45 - (front % 45)))}° off.`);
  const viewOf: Record<string, string> = {};
  const views = dirs.map(d => {
    const p = toProviderDirection(d);
    if (!p || !LUDO_VIEW[p]) throw new Error(`Direction "${d}" has no Directional Sprites view (it takes the 8 compass directions).`);
    const view = turnDirection(p, -front);
    viewOf[view] = p;
    return view;
  });

  const style = project.styleGuide();
  const pixel = style.render === 'pixel';
  const styleId = opts.style ?? style.providerStyle.ludo.proxy?.style ?? (pixel ? 'pixel_art' : 'plain_3d');
  const styles = await client.directionalStyles();
  const chosen = styles.find(s => s.id === styleId);
  if (styles.length && !chosen) throw new Error(`Unknown Directional Sprites style "${styleId}". Styles: ${styles.map(s => s.id).join(', ')}.`);
  let styleParams = opts.styleParams ?? style.providerStyle.ludo.proxy?.styleParams;
  const stand = project.listFrameFiles(asset.id, 'raw', DEFAULT_STAND_ANIMATION, dirs[0])[0];
  if ((chosen?.pixel || styleId.startsWith('pixel_')) && styleParams?.resolution === undefined) {
    // the figure as tall in art pixels as the still is, so the sheet comes down to the canvas by whole pixels
    const box = stand ? alphaBBox(await decode(stand)) : null;
    const height = box ? (box.bottom - box.top + 1) / style.resolution.workingScale : asset.baselineY;
    const resolution = PIXEL_RESOLUTIONS.reduce((best, r) => (Math.abs(r - height) < Math.abs(best - height) ? r : best));
    styleParams = { ...styleParams, resolution };
    warnings.push(`Drawn at ${resolution} art pixels tall (the style's nearest to the ${Math.round(height)} px figure).`);
  }

  const spec = asset.animations[opts.animation];
  const mode = opts.mode ?? spec?.mode ?? 'repeat';
  // the sheet spans the whole preset or clip (seen live: walk_forward is 4 s, so 16 frames ran at 4 fps): about 10 frames a second of it
  let frames = opts.frames;
  if (frames === undefined && opts.preset) {
    const seconds = (await client.motionPresets().catch(() => [])).find(p => p.id === opts.preset)?.duration;
    if (seconds) frames = Math.max(4, Math.min(100, Math.round(seconds * 10)));
  }
  frames ??= clip ? Math.max(4, Math.min(100, clip.frames)) : spec?.frames ?? 16;
  project.updateAsset(asset.id, {
    animations: {
      [opts.animation]: {
        frames: spec?.frames ?? frames,
        fps: opts.fps ?? spec?.fps ?? 12,
        mode,
        action: opts.preset ? `preset:${opts.preset}` : `clip:${opts.clip}`,
      },
    },
  });
  const r = await runOp(project, providers, {
    asset,
    provider: client,
    op: 'animate_from_model',
    kind: 'animation',
    estimate: { amount: LUDO_SHEET_CREDITS * views.length, unit: 'credits' },
    timeoutSec: opts.timeoutSec ?? 600,
    note: `${opts.animation}: ${opts.preset ? `preset ${opts.preset}` : `clip ${opts.clip}`} on the rig, drawn by Ludo in ${styleId} (${dirs.join(', ')})`,
    target: { stage: 'raw', animation: opts.animation, sheet: true },
    extra: { animation: opts.animation, fromAnimation: stand ? DEFAULT_STAND_ANIMATION : undefined, fpsFromResult: opts.fps === undefined, viewOf },
    submit: () =>
      client.directionalSheets({
        model: glb,
        directions: views,
        styleId,
        styleParams,
        perspective: opts.perspective ?? style.providerStyle.ludo.proxy?.perspective ?? perspectiveFor(project),
        presetId: opts.preset,
        animationUrl,
        mirror: opts.preset ? opts.mirror : undefined,
        frames,
        loop: mode === 'repeat',
      }),
  });
  return warnings.length ? { ...r, warnings: [...warnings, ...r.warnings] } : r;
}
