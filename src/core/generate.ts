import fs from 'node:fs';
import path from 'node:path';
import type { Project } from './project.js';
import type { AssetRecord } from './schema.js';
import type { ProviderName } from './env.js';
import type { JobTarget } from './db.js';
import { generatedDirections, toProviderDirection } from './directions.js';
import {
  DEFAULT_STAND_ANIMATION,
  applyMirror,
  buildPrompt,
  ensureAnimation,
  mergeResults,
  runOp,
  saveSource,
  submitEach,
  workingSize,
  type OpResult,
} from './pipeline.js';
import type { Providers } from '../providers/registry.js';
import { OpenAIClient } from '../providers/openai.js';
import type { ImageRequest } from '../providers/provider.js';
import { blank, decode, encode } from '../image/raw.js';
import { paintoverEdit } from '../image/markup.js';
import { readPaletteFile, hex } from '../image/palette.js';
import { readFrameRef, readReferences, readStyleReferences } from './references.js';
import { rotateFromModel, type ModelRotationOptions } from './models.js';
import { largestSource, proxyRotation, type ProxyOptions } from './proxy.js';
import { framedForStyle, parseStyleFrom, styleStills } from './styleFrom.js';
import { PixelLabClient, styleImageCount } from '../providers/pixellab.js';

/** How to describe a facing in a prompt */
export const FACING: Record<string, string> = {
  s: 'front view, facing the viewer',
  sw: 'three-quarter front view, facing down-left',
  w: 'side view, facing left',
  nw: 'three-quarter back view, facing up-left',
  n: 'back view, facing away from the viewer',
  ne: 'three-quarter back view, facing up-right',
  e: 'side view, facing right',
  se: 'three-quarter front view, facing down-right',
  left: 'side view, facing left',
  right: 'side view, facing right',
  up: 'back view, facing away from the viewer',
  down: 'front view, facing the viewer',
};

const KIND_FOR_ASSET: Record<AssetRecord['kind'], ImageRequest['kind']> = {
  character: 'sprite',
  object: 'sprite',
  prop: 'sprite',
  tile: 'tile',
  effect: 'sprite',
  ui: 'ui',
  scene: 'background',
  tileset: 'tile',
  reference: 'generic',
  kit: 'sprite',
};

/** The direction a single image is drawn facing: south if the asset has it, else the first generated one */
export function primaryDirection(asset: AssetRecord): string {
  const dirs = generatedDirections(asset.directions, asset.mirror);
  return dirs.includes('s') ? 's' : dirs[0] ?? asset.directions[0];
}

function stylePaletteHex(project: Project): string[] | undefined {
  const style = project.styleGuide();
  if (style.palette.enforce === 'off' || !style.palette.file) return undefined;
  const p = path.resolve(project.styleDir, style.palette.file);
  return fs.existsSync(p) ? readPaletteFile(p).map(hex) : undefined;
}

export type GenerateImageOptions = {
  assetId: string;
  /** appended to the style prefix and asset description */
  prompt?: string;
  n?: number;
  provider?: ProviderName;
  animation?: string;
  direction?: string;
  seed?: number;
  /** write to candidates/<genId>/ for picking, even when n is 1 */
  candidates?: boolean;
  transparent?: boolean;
  timeoutSec?: number;
  /** images of the subject to draw: frame references, ref: specs or project-relative paths (default: the asset's references) */
  references?: string[];
  /** style references for this call instead of the style guide's ([] for none) */
  styleReferences?: string[];
  /**
   * Phase 21: another asset to draw this one in the style of: its id, or
   * "<id>/<animation>/<direction>" for one still. On PixelLab it's
   * /generate-with-style-v2, which returns as many candidates as the canvas
   * size allows (n is ignored); elsewhere its stills are the style references.
   */
  styleFrom?: string;
};

/**
 * A still image for an asset. n = 1 goes straight to raw/<animation>/<direction>;
 * n > 1 (or candidates) goes to candidates/<genId>/ to be picked with
 * candidate_select or human_pick.
 */
export async function generateImage(project: Project, providers: Providers, opts: GenerateImageOptions): Promise<OpResult> {
  const asset = project.asset(opts.assetId);
  const provider = providers.choose(project, 'image', opts.provider);
  const direction = opts.direction ?? primaryDirection(asset);
  if (!asset.directions.includes(direction)) throw new Error(`"${direction}" is not one of this asset's directions`);
  const tile = asset.kind === 'tileset';
  if (tile && !opts.animation) throw new Error('For a tileset, animation is the tile\'s name (e.g. "grass", "stone-floor")');
  const animation = opts.animation ?? DEFAULT_STAND_ANIMATION;
  const n = Math.max(1, Math.min(8, opts.n ?? 1));
  const facing = asset.directions.length > 1 || asset.kind === 'character' ? FACING[direction] : undefined;
  // a tile fills its whole cell and repeats without a visible edge
  const tileHint = tile ? 'a single seamless tileable square tile that fills the whole image edge to edge, no border, no perspective frame' : undefined;
  const req: ImageRequest = {
    prompt: buildPrompt(project, asset, [facing, tileHint, opts.prompt].filter(Boolean).join(', ')),
    size: workingSize(project, asset),
    n,
    seed: opts.seed,
    transparent: opts.transparent ?? !tile,
    kind: KIND_FOR_ASSET[asset.kind],
    direction: toProviderDirection(direction),
    palette: stylePaletteHex(project),
    styleImages: readStyleReferences(project, asset, opts.styleReferences),
    references: readReferences(project, asset, opts.references),
  };
  const styleSource = opts.styleFrom ? parseStyleFrom(project, opts.styleFrom) : undefined;
  if (styleSource && opts.styleReferences) throw new Error('Pass styleFrom or styleReferences, not both.');
  if (styleSource && provider instanceof PixelLabClient) return generateInStyle(project, providers, provider, { ...opts, animation, direction, prompt: req.prompt, palette: req.palette, transparent: req.transparent, source: styleSource });
  if (styleSource) req.styleImages = styleStills(project, styleSource);
  const toCandidates = n > 1 || !!opts.candidates;
  const target: JobTarget = { stage: toCandidates ? 'candidates' : 'raw', animation, direction };
  return runOp(project, providers, {
    asset,
    provider,
    op: toCandidates ? 'generate_variations' : 'generate_image',
    kind: 'image',
    target,
    timeoutSec: opts.timeoutSec ?? 180,
    estimate: provider instanceof OpenAIClient ? provider.estimate(n) : undefined,
    note: `${animation}/${direction}${n > 1 ? ` ×${n}` : ''}: ${opts.prompt ?? asset.description}`,
    submit: async () => {
      // PixelLab draws one image per call; others take n
      if (provider.name === 'pixellab' && n > 1) {
        return submitEach(
          [...Array(n).keys()],
          i => provider.generateImage!({ ...req, n: 1, seed: req.seed != null ? req.seed + i : undefined }),
          i => `image ${i + 1}`
        );
      }
      return provider.generateImage!(req);
    },
  });
}

/**
 * PixelLab's /generate-with-style-v2 (Phase 21): the style source's stills,
 * each brought to a square as wide as the asset's working canvas is long at
 * their own pixel size, so the images come back at the canvas's size in the
 * same pixels (seen live: an 80 px still gave nine 80×80 images for 15
 * generations). Always candidates: how many depends on that size.
 */
async function generateInStyle(
  project: Project,
  providers: Providers,
  client: PixelLabClient,
  o: GenerateImageOptions & { animation: string; direction: string; prompt: string; palette?: string[]; transparent?: boolean; source: ReturnType<typeof parseStyleFrom> }
): Promise<OpResult> {
  const asset = project.asset(o.assetId);
  const size = workingSize(project, asset);
  const side = Math.max(16, Math.min(512, Math.max(size.width, size.height)));
  const styles = await Promise.all(styleStills(project, o.source).map(png => framedForStyle(png, side)));
  const count = styleImageCount(side);
  const r = await runOp(project, providers, {
    asset,
    provider: client,
    op: 'generate_variations',
    kind: 'image',
    target: { stage: 'candidates', animation: o.animation, direction: o.direction },
    timeoutSec: o.timeoutSec ?? 300,
    note: `${o.animation}/${o.direction} in ${o.styleFrom}'s style (${count} at ${side} px): ${o.prompt}`,
    submit: () => client.generateWithStyle({ prompt: o.prompt, styleImages: styles, palette: o.palette, seed: o.seed, transparent: o.transparent }),
  });
  const notes = [
    ...(o.n && o.n > 1 ? [`PixelLab draws in another asset's style as many images as the size allows (${count} at ${side} px), so n wasn't used.`] : []),
    ...(side !== size.width || side !== size.height ? [`Drawn ${side}×${side} and fitted to the ${size.width}×${size.height} canvas.`] : []),
  ];
  return notes.length ? { ...r, warnings: [...notes, ...r.warnings] } : r;
}

// -----------------------------------------------------------------------------
// Candidates
// -----------------------------------------------------------------------------

export type CandidateSet = { genId: string; files: string[]; target: JobTarget & { provider?: string } };

export function listCandidates(project: Project, assetId: string): CandidateSet[] {
  const base = path.join(project.assetDir(assetId), 'candidates');
  if (!fs.existsSync(base)) return [];
  return fs
    .readdirSync(base)
    .sort()
    .map(genId => {
      const dir = path.join(base, genId);
      const targetFile = path.join(dir, 'target.json');
      return {
        genId,
        files: fs.readdirSync(dir).filter(f => /^\d+\.png$/.test(f)).sort().map(f => path.join(dir, f)),
        target: fs.existsSync(targetFile) ? JSON.parse(fs.readFileSync(targetFile, 'utf8')) : { stage: 'candidates' },
      };
    })
    .filter(c => c.files.length);
}

/** Promote one candidate (1-based index) into raw/<animation>/<direction>. */
export async function selectCandidate(
  project: Project,
  opts: { assetId: string; genId: string; index: number; animation?: string; direction?: string; note?: string }
): Promise<{ file: string; animation: string; direction: string }> {
  const set = listCandidates(project, opts.assetId).find(c => c.genId === opts.genId);
  if (!set) throw new Error(`No candidates ${opts.genId} for "${opts.assetId}"`);
  const file = set.files[opts.index - 1];
  if (!file) throw new Error(`Candidate ${opts.index} doesn't exist (1–${set.files.length})`);
  const asset = project.asset(opts.assetId);
  const animation = opts.animation ?? set.target.animation ?? DEFAULT_STAND_ANIMATION;
  const direction = opts.direction ?? set.target.direction ?? primaryDirection(asset);
  if (!asset.directions.includes(direction)) throw new Error(`"${direction}" is not one of this asset's directions`);
  // an edit's candidates replace the one frame it was made from, not the whole direction
  const frame = (set.target as { frame?: number }).frame;
  const existing = project.listFrameFiles(asset.id, 'raw', animation, direction);
  let written: string;
  if (frame !== undefined && existing.length > 1 && !opts.animation && !opts.direction) {
    const frames = existing.map(f => fs.readFileSync(f));
    frames[Math.min(frame, frames.length)] = fs.readFileSync(file);
    written = project.writeFrames(asset.id, 'raw', animation, direction, frames)[Math.min(frame, frames.length - 1)];
    ensureAnimation(project, asset.id, animation, frames.length);
  } else {
    [written] = project.writeFrames(asset.id, 'raw', animation, direction, [fs.readFileSync(file)]);
    ensureAnimation(project, asset.id, animation, 1);
  }
  await applyMirror(project, project.asset(asset.id), 'raw', animation);
  project.record({
    assetId: asset.id,
    op: 'candidate_select',
    note: `${opts.genId} #${opts.index} → ${animation}/${direction}${opts.note ? ` — ${opts.note}` : ''}`,
    outputs: [project.rel(written)],
  });
  return { file: written, animation, direction };
}

// -----------------------------------------------------------------------------
// Rotation, edit, background removal
// -----------------------------------------------------------------------------

/** The other directions of a still pose, from one source direction (default: the primary one) */
export async function generateRotation(
  project: Project,
  providers: Providers,
  opts: {
    assetId: string;
    from?: string;
    animation?: string;
    directions?: string[];
    provider?: ProviderName;
    timeoutSec?: number;
    /** redraw: an image model draws each direction. proxy: render every direction from a 3D model (Ludo). model: render the asset's own model */
    method?: 'redraw' | 'proxy' | 'model';
    proxy?: Omit<ProxyOptions, 'assetId' | 'from' | 'animation' | 'directions' | 'provider' | 'timeoutSec'>;
    model?: Omit<ModelRotationOptions, 'assetId' | 'animation' | 'directions' | 'provider' | 'timeoutSec'>;
    /** method model: a preset (compass-16, yaw-32 …) as well as a list */
    directionPreset?: string;
  }
): Promise<OpResult> {
  if (opts.method === 'model') {
    return rotateFromModel(project, providers, {
      ...opts.model,
      assetId: opts.assetId,
      animation: opts.animation,
      directions: opts.directionPreset ?? opts.directions,
      provider: opts.provider,
      timeoutSec: opts.timeoutSec,
    });
  }
  if (opts.directionPreset) throw new Error('directionPreset is for method "model": other methods draw the asset\'s own directions.');
  if (opts.method === 'proxy') {
    const { method, proxy, model, directionPreset, ...shared } = opts;
    return proxyRotation(project, providers, { ...shared, ...proxy });
  }
  const asset = project.asset(opts.assetId);
  const provider = providers.choose(project, 'rotate', opts.provider);
  const from = opts.from ?? primaryDirection(asset);
  const animation = opts.animation ?? DEFAULT_STAND_ANIMATION;
  const source = project.listFrameFiles(asset.id, 'raw', animation, from)[0];
  if (!source) throw new Error(`No raw/${animation}/${from} image to rotate from. Generate or import it first.`);
  const wanted = generatedDirections(opts.directions ?? asset.directions, asset.mirror).filter(d => d !== from && asset.directions.includes(d));
  if (!wanted.length) throw new Error('Nothing to rotate: every other direction is mirrored or not on the asset.');
  const providerDirs = wanted.map(d => {
    const p = toProviderDirection(d);
    if (!p) throw new Error(`Direction "${d}" has no compass equivalent for rotation`);
    return p;
  });
  // PixelLab draws at the size of the frame it's given, so it keeps the still
  const warnings: string[] = [];
  const still = fs.readFileSync(source);
  const image = provider.name === 'ludo' ? await largestSource(project, asset, still, warnings, 'Import a larger picture of the character as this still.') : still;
  const result = await runOp(project, providers, {
    asset,
    provider,
    op: 'generate_rotation',
    kind: 'rotation',
    target: { stage: 'raw', animation, direction: from },
    timeoutSec: opts.timeoutSec ?? 240,
    note: `${animation}: ${from} → ${wanted.join(', ')}`,
    submit: async () => {
      const sub = await provider.rotate!({
        image,
        size: workingSize(project, asset),
        description: buildPrompt(project, asset),
        directions: providerDirs,
        from: toProviderDirection(from) ?? 'south',
      });
      return { ...sub, body: { ...(sub.body as object), wanted } };
    },
  });
  return { ...result, warnings: [...warnings, ...result.warnings] };
}

/** Our masks are white = change. OpenAI wants the image itself with alpha 0 where it may edit. */
async function openaiMask(image: Buffer, mask: Buffer): Promise<Buffer> {
  const img = await decode(image);
  const m = await decode(mask);
  if (m.width !== img.width || m.height !== img.height) throw new Error(`Mask is ${m.width}×${m.height}; the image is ${img.width}×${img.height}`);
  const out = blank(img.width, img.height);
  img.data.copy(out.data);
  for (let i = 0; i < m.data.length; i += 4) {
    const lum = (m.data[i] + m.data[i + 1] + m.data[i + 2]) / 3;
    out.data[i + 3] = lum > 127 ? 0 : 255;
  }
  return encode(out);
}

export async function editImage(
  project: Project,
  providers: Providers,
  opts: {
    assetId: string;
    animation: string;
    direction: string;
    /** 1-based frame (default 1) */
    frame?: number;
    prompt: string;
    /** PNG path (project-relative), white = area to change */
    mask?: string;
    /** RGBA PNG path (project-relative), the frame's size: rough paint to redraw cleanly */
    paintover?: string;
    /** px the paint-over's area grows by to make the mask (default ~3% of the frame) */
    grow?: number;
    reference?: string;
    n?: number;
    provider?: ProviderName;
    timeoutSec?: number;
  }
): Promise<OpResult> {
  const asset = project.asset(opts.assetId);
  const provider = providers.choose(project, 'edit', opts.provider);
  const frame = opts.frame ?? 1;
  const file = project.listFrameFiles(asset.id, 'raw', opts.animation, opts.direction)[frame - 1];
  if (!file) throw new Error(`No raw frame ${frame} at ${opts.animation}/${opts.direction}`);
  const read = (f?: string) => {
    if (!f) return undefined;
    const abs = path.resolve(project.root, f);
    if (!fs.existsSync(abs)) throw new Error(`No file ${f}`);
    return fs.readFileSync(abs);
  };
  let image: Buffer = fs.readFileSync(file);
  let mask: Buffer | undefined = read(opts.mask);
  let prompt = opts.prompt;
  let painted = '';
  if (opts.paintover) {
    // the paint goes into the image, and its area (grown a little) is what may change
    const p = await paintoverEdit(image, read(opts.paintover)!, { grow: opts.grow, mask });
    image = p.image;
    mask = p.mask;
    painted = ` (paint-over, mask ${Math.round(p.coverage * 100)}%, grown ${p.grow}px)`;
    prompt = `${opts.prompt}\nThe image has rough paint strokes laid over the sprite in the editable area. Redraw that area cleanly in the sprite's own style, line work and shading, keeping the shapes, placement and colours the paint shows. Leave the rest of the sprite exactly as it is.`;
  }
  const ourMask = mask;
  if (mask && provider instanceof OpenAIClient) mask = await openaiMask(image, mask);
  const n = Math.max(1, Math.min(4, opts.n ?? 1));
  const original = fs.readFileSync(file);
  return runOp(project, providers, {
    asset,
    provider,
    op: 'edit_image',
    kind: 'edit',
    target:
      n > 1
        ? { stage: 'candidates', animation: opts.animation, direction: opts.direction, frame: frame - 1 }
        : { stage: 'raw', animation: opts.animation, direction: opts.direction, frame: frame - 1 },
    timeoutSec: opts.timeoutSec ?? 180,
    estimate: provider instanceof OpenAIClient ? provider.estimate(n) : undefined,
    note: `${opts.animation}/${opts.direction}#${frame}${painted}: ${opts.prompt}`,
    // the frame and mask go with the request, so the result can be put back on the frame (and reverted the same way)
    extra: { edit: { masked: !!ourMask } },
    onSubmitted: (_sub, genId) => {
      saveSource(project, asset.id, genId, 'input-frame.png', original);
      if (ourMask) saveSource(project, asset.id, genId, 'input-mask.png', ourMask);
    },
    submit: () =>
      provider.editImage!({
        image,
        size: workingSize(project, asset),
        prompt,
        mask,
        reference: opts.reference ? readFrameRef(project, asset, opts.reference) : undefined,
        n,
        transparent: true,
      }),
  });
}

/** Remove the background from raw frames (all frames of an animation, or one direction). */
export async function removeBackground(
  project: Project,
  providers: Providers,
  opts: { assetId: string; animation: string; direction?: string; provider?: ProviderName; timeoutSec?: number }
): Promise<OpResult> {
  const asset = project.asset(opts.assetId);
  const provider = providers.choose(project, 'remove-background', opts.provider);
  const dirs = project.framesOnDisk(asset.id, 'raw')[opts.animation];
  if (!dirs) throw new Error(`No raw frames for "${opts.animation}"`);
  const targets = opts.direction ? [opts.direction] : Object.keys(dirs).filter(d => !(d in asset.mirror));
  const results: OpResult[] = [];
  for (const direction of targets) {
    const files = dirs[direction] ?? [];
    for (let i = 0; i < files.length; i++) {
      results.push(
        await runOp(project, providers, {
          asset,
          provider,
          op: 'remove_background',
          kind: 'remove-background',
          target: { stage: 'raw', animation: opts.animation, direction, frame: i },
          timeoutSec: opts.timeoutSec ?? 120,
          note: `${opts.animation}/${direction}#${i + 1}`,
          submit: () => provider.removeBackground!({ image: fs.readFileSync(files[i]), size: workingSize(project, asset), hint: asset.description }),
        })
      );
    }
  }
  return mergeResults(asset.id, results);
}

// -----------------------------------------------------------------------------
// Characters without PixelLab
// -----------------------------------------------------------------------------

/**
 * generate_character for providers without persistent characters: draw the
 * primary direction, then rotate it into the other generated directions.
 * If the image is still running at the timeout, the rotation is left to the
 * caller (generate_rotation) once job_wait collects it.
 */
export async function generateCharacterFromImage(
  project: Project,
  providers: Providers,
  opts: {
    assetId: string;
    extraPrompt?: string;
    seed?: number;
    animation?: string;
    timeoutSec?: number;
    provider: ProviderName;
    references?: string[];
    styleReferences?: string[];
  }
): Promise<OpResult> {
  const asset = project.asset(opts.assetId);
  const animation = opts.animation ?? DEFAULT_STAND_ANIMATION;
  const from = primaryDirection(asset);
  const first = await generateImage(project, providers, {
    assetId: asset.id,
    prompt: opts.extraPrompt,
    provider: opts.provider,
    animation,
    direction: from,
    seed: opts.seed,
    timeoutSec: opts.timeoutSec,
    references: opts.references,
    styleReferences: opts.styleReferences,
  });
  if (first.pending.length) {
    return { ...first, warnings: [...first.warnings, `When it finishes, run generate_rotation (from: "${from}") for the other directions.`] };
  }
  const rest = generatedDirections(asset.directions, asset.mirror).filter(d => d !== from);
  if (!rest.length) return first;
  const rotator = providers.has(opts.provider) && providers.get(opts.provider).capabilities.includes('rotate') ? opts.provider : undefined;
  const rotation = await generateRotation(project, providers, { assetId: asset.id, from, animation, provider: rotator, timeoutSec: opts.timeoutSec });
  return mergeResults(asset.id, [first, rotation]);
}
