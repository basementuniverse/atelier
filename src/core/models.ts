import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import type { Project } from './project.js';
import type { JobState, Provider, Submitted } from '../providers/provider.js';
import type { Usage } from './costs.js';
import { replicateUsage } from '../providers/replicate.js';
import type { Providers } from '../providers/registry.js';
import type { ProviderName } from './env.js';
import type { PendingOp } from './db.js';
import { AssetKind, type AssetRecord, type ModelFit, type ModelPrimitive, type ModelRecord } from './schema.js';
import { DEFAULT_STAND_ANIMATION, applyMirror, buildPrompt, ensureAnimation, mergeResults, runOp, saveSource, type OpResult } from './pipeline.js';
import { largestSource, sha256 } from './proxy.js';
import { readFrameRef } from './references.js';
import { keyBackground, sheetViews } from './refsheets.js';
import { defaultMirror, directionsToGenerate, resolveDirections, wrap, yawOf } from './directions.js';
import { describeViewSource, pitchOf, viewOf, viewSourceOf, type View } from './view.js';
import {
  assetFrame,
  defaultSupersample,
  directionView,
  lightVector,
  loadModel,
  modelPath,
  passPng,
  renderShadow,
  renderView,
  sharedScale,
  shownPng,
  type Frame,
  type LoadedModel,
} from './render.js';
import { alphaBBox, decode, encode, flipHorizontal, type Rgba } from '../image/raw.js';
import { contactSheet } from '../image/sheet.js';
import { writeGlb } from '../../web/render/gltf.js';
import { bleedTexture, primitiveMeshes } from '../../web/render/primitives.js';
import { scenePoints, type Pass, type PassImage } from '../../web/render/raster.js';
import { transformPoint, viewRotation } from '../../web/render/camera.js';

/**
 * 3D models of assets (SPEC §12 Phase 7): made from an image by a provider
 * (generate_model), from boxes on the Model page, or a proxy's GLB; fitted to
 * the view their source was drawn at (model_fit_view); rendered into frames
 * in any number of directions, with one scale and the ground point on the
 * pivot (generate_rotation { method: 'model' }).
 */

const MODEL_SOURCE_ADVICE = 'Pass image for a larger picture of it.';
/** Below this silhouette overlap, a redraw strayed from its render's outline */
export const REDRAW_IOU_WARN = 0.9;

// -----------------------------------------------------------------------------
// The record
// -----------------------------------------------------------------------------

/**
 * The asset's model: its own, or the GLB a proxy rotation built (Phase 4),
 * whose measured turn becomes the front's.
 */
export function modelOf(project: Project, asset: AssetRecord): ModelRecord | undefined {
  if (asset.model) return asset.model;
  const glb = asset.proxy?.model;
  if (!glb) return undefined;
  const file = path.relative(project.assetDir(asset.id), path.resolve(project.root, glb.file)).split(path.sep).join('/');
  // the proxy's yaw is how far round the model came back; turning it back by that much faces it s
  return { file, source: `ludo:${glb.generator}`, front: { yaw: glb.yaw ? -glb.yaw : 0, source: glb.yaw !== undefined ? 'fit' : 'default' } };
}

export function requireModel(project: Project, asset: AssetRecord): ModelRecord {
  const model = modelOf(project, asset);
  if (!model) throw new Error(`"${asset.id}" has no 3D model yet. Make one with generate_model (paid), or build one from boxes on the Model page (human_model).`);
  if (!fs.existsSync(modelPath(project, asset, model))) throw new Error(`"${asset.id}"'s model file ${model.file} is missing.`);
  return model;
}

export async function assetModel(project: Project, assetId: string): Promise<{ asset: AssetRecord; record: ModelRecord; model: LoadedModel }> {
  const asset = project.asset(assetId);
  const record = requireModel(project, asset);
  return { asset, record, model: await loadModel(modelPath(project, asset, record)) };
}

export function modelsDir(project: Project, assetId: string): string {
  return path.join(project.assetDir(assetId), 'models');
}

/** Save the record whole (the patch helpers deep-merge, which can't drop a fit) */
function saveModel(project: Project, assetId: string, change: (m: ModelRecord) => ModelRecord, op: string): ModelRecord {
  const { asset } = project.replaceAsset(
    assetId,
    a => {
      const current = modelOf(project, a);
      if (!current) throw new Error(`"${assetId}" has no 3D model`);
      a.model = change(structuredClone(current));
    },
    op
  );
  return asset.model!;
}

// -----------------------------------------------------------------------------
// generate_model
// -----------------------------------------------------------------------------

export type GenerateModelOptions = {
  assetId: string;
  /** the direction whose still to model (default s, else the first) */
  from?: string;
  animation?: string;
  /** a frame reference or path instead of the still */
  image?: string;
  /** the same subject from behind: Ludo prop, and fal's multi-view models */
  backImage?: string;
  /** its left side (the still facing w): fal's multi-view models */
  sideImage?: string;
  /** 'auto': the asset's own stills as the other views (stand/n as the back, stand/w as the side), for a multi-view model */
  views?: 'auto';
  seed?: number;
  provider?: ProviderName;
  /** fal: trellis-2 (default), hunyuan3d, hunyuan3d-mv, trellis-multi, tripo, sam3d or an endpoint id; Ludo: prop (default), hero */
  model?: string;
  /** Ludo: rigged as it's made (1 credit more) */
  rig?: boolean;
  /** a model sheet (Phase 14, reference_generate { mode: 'model-sheet' }): ref:<id>, its front, side and back as the views */
  sheet?: string;
  /** use a sheet that fails its checks anyway */
  acceptSheet?: boolean;
  /** the tournament round this is an entrant in */
  tournament?: string;
  timeoutSec?: number;
};

/** Pixels with no alpha at all: an image whose background wasn't removed */
async function opaqueBorder(png: Buffer): Promise<boolean> {
  const img = await decode(png);
  const { width, height, data } = img;
  let opaque = 0;
  let total = 0;
  for (let x = 0; x < width; x++) {
    for (const y of [0, height - 1]) {
      total++;
      if (data[(y * width + x) * 4 + 3] > 250) opaque++;
    }
  }
  return opaque / total > 0.9;
}

/** White where the image is, for models that segment */
async function alphaMask(png: Buffer): Promise<Buffer> {
  const img = await decode(png);
  const out = Buffer.alloc(img.width * img.height * 4);
  for (let i = 0; i < img.width * img.height; i++) {
    const v = img.data[i * 4 + 3] > 127 ? 255 : 0;
    out[i * 4] = out[i * 4 + 1] = out[i * 4 + 2] = v;
    out[i * 4 + 3] = 255;
  }
  return encode({ width: img.width, height: img.height, data: out });
}

export async function generateModel(project: Project, providers: Providers, opts: GenerateModelOptions): Promise<OpResult & { sheet?: Buffer }> {
  const asset = project.asset(opts.assetId);
  const provider = providers.choose(project, 'model', opts.provider);
  const animation = opts.animation ?? DEFAULT_STAND_ANIMATION;
  const from = opts.from ?? (asset.directions.includes('s') ? 's' : asset.directions[0]);
  const warnings: string[] = [];
  // a model sheet's level views (Phase 14): front as the image, its back and side as the other views
  const sheet = opts.sheet ? await sheetViews(project, opts.sheet, opts.acceptSheet) : undefined;
  let input: Buffer;
  if (sheet) {
    warnings.push(...sheet.warnings);
    input = sheet.front;
  } else if (opts.image) input = readFrameRef(project, asset, opts.image);
  else {
    const still = project.listFrameFiles(asset.id, 'raw', animation, from)[0];
    if (!still) throw new Error(`No raw/${animation}/${from} image to model. Generate or import it first, or pass image.`);
    input = fs.readFileSync(still);
  }
  const fromHash = sha256(input);
  const image = opts.image || sheet ? await sharp(input).png().toBuffer() : await largestSource(project, asset, input, warnings, MODEL_SOURCE_ADVICE);
  if (await opaqueBorder(image)) warnings.push("The image's background isn't transparent, so the model may include it. remove_background first if it does.");
  const still = (d: string) => project.listFrameFiles(asset.id, 'raw', animation, d)[0];
  const view = async (ref: string | undefined, auto: string) => {
    if (ref) return sharp(readFrameRef(project, asset, ref)).png().toBuffer();
    if (opts.views !== 'auto') return undefined;
    const file = still(auto);
    if (!file) return undefined;
    return largestSource(project, asset, fs.readFileSync(file), warnings, MODEL_SOURCE_ADVICE);
  };
  const back = sheet?.back ?? (await view(opts.backImage, 'n'));
  const side = sheet?.side ?? (await view(opts.sideImage, 'w'));
  const name0 = opts.model ?? (provider.name === 'ludo' ? 'prop' : project.styleGuide().providerStyle.fal.model);
  const multi = provider.name === 'fal' && /-mv$|multi/.test(name0);
  if (opts.views === 'auto' && !back && !side) throw new Error(`views: 'auto' found no raw/${animation}/n or /w still to use as the other views.`);
  if (sheet && back && provider.name !== 'ludo' && !multi) {
    // a single-view generator takes the sheet's front alone
    warnings.push(`${name0} takes one view${name0 === 'prop' ? ' and a back' : ''}, so ${name0 === 'prop' ? "the sheet's side isn't" : "only the sheet's front is"} sent.`);
  } else if (back && provider.name !== 'ludo' && !multi) throw new Error('A back image goes to Ludo\'s prop model, or a fal multi-view model (model: hunyuan3d-mv or trellis-multi).');
  if (side && !multi && !sheet) throw new Error('A side image goes to a fal multi-view model (model: hunyuan3d-mv or trellis-multi).');
  if (opts.rig && provider.name !== 'ludo') throw new Error('rig: true is Ludo\'s (create3DModel { rig: true }); other models are rigged afterwards with rig_model.');
  if (yawOf(from) !== 0 && !opts.image && !sheet) warnings.push(`"${from}" isn't a front view. Generators take the image as the front, so set the front on the Model page or run model_fit_view, which finds it.`);
  const name = name0;
  const mask = name === 'sam3d' ? await alphaMask(image) : undefined;

  const result = await runOp(project, providers, {
    asset,
    provider,
    op: 'generate_model',
    kind: 'model',
    estimate: provider.estimateModel?.(name, { rig: opts.rig }),
    timeoutSec: opts.timeoutSec ?? 600,
    note: `${name}${opts.rig ? ' (rigged)' : ''} model of ${opts.sheet ?? opts.image ?? `${animation}/${from}`}${opts.tournament ? ` (${opts.tournament})` : ''}`,
    affectsExport: false,
    extra: { model3d: { name, fromHash, direction: from, ...(opts.tournament ? { tournament: opts.tournament } : {}) } },
    onSubmitted: (_sub, genId) => {
      saveSource(project, asset.id, genId, 'input.png', image);
      if (back) saveSource(project, asset.id, genId, 'input-back.png', back);
      if (side) saveSource(project, asset.id, genId, 'input-side.png', side);
    },
    submit: () => provider.imageTo3d!({ image, backImage: multi || (provider.name === 'ludo' && name === 'prop') ? back : undefined, leftImage: multi ? side : undefined, model: name, mask, prompt: asset.description, seed: opts.seed, rig: opts.rig }),
  });
  const done = { ...result, warnings: [...warnings, ...result.warnings] };
  // a generator that refuses the picture: say what else to try (QA: Hunyuan3D's 422 IndexError had no way out)
  if (result.warnings.some(w => /failed|422|rejected/i.test(w)) && !result.pending.length) {
    done.warnings.push(`${name} didn't make a model from this image. Try another generator (${provider.name === 'fal' ? `model: '${name === 'trellis-2' ? 'hunyuan3d' : 'trellis-2'}', or provider 'ludo' with model 'hero'` : "provider 'fal'"}), a seed, or a cleaner still (image).`);
  }
  if (!result.done.length || !project.asset(asset.id).model) return done;
  return { ...done, sheet: await modelSheet(project, asset.id) };
}

/** A finished model job: the GLB into models/<genId>.glb, and the record */
export async function importModel(project: Project, provider: Provider, assetId: string, op: PendingOp, jobs: JobState[]): Promise<string[]> {
  if (!provider.resultModel) return [`${op.id}: ${provider.name} returns no models`];
  const info = op.model3d;
  const result = await provider.resultModel(provider.jobPayload(jobs[0]));
  const dir = modelsDir(project, assetId);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${op.id}.glb`), result.glb);
  const asset = project.asset(assetId);
  const previous = modelOf(project, asset);
  project.saveAsset({
    ...asset,
    // the model it replaces, rig and all, stays restorable (asset_revert)
    ...(asset.model && previous ? { modelHistory: archiveModel(asset, previous) } : {}),
    model: {
      file: `models/${op.id}.glb`,
      source: `${provider.name}:${info?.name ?? 'model'}`,
      fromHash: info?.fromHash,
      genId: op.id,
      front: { yaw: 0, source: 'default' },
      ...(result.pose ? { pose: result.pose } : {}),
      ...(info?.tournament ? { tournament: info.tournament } : {}),
    },
  });
  // made rigged (Ludo's rig: true): the same GLB is the rig
  const notes: string[] = [];
  // a scene's blockout (Phase 17): each prop gets its own object as its model, with its pose in the scene
  if (info?.blockout?.length) {
    const parts = result.parts ?? [];
    for (const [i, propId] of info.blockout.entries()) {
      const part = parts[i];
      if (!part || !project.hasAsset(propId)) {
        notes.push(`${propId}: no object came back for it`);
        continue;
      }
      const propDir = modelsDir(project, propId);
      fs.mkdirSync(propDir, { recursive: true });
      const file = `models/${op.id}-${i + 1}.glb`;
      fs.writeFileSync(path.join(project.assetDir(propId), file), part.glb);
      const prop = project.asset(propId);
      const was = modelOf(project, prop);
      project.saveAsset({
        ...prop,
        ...(prop.model && was ? { modelHistory: archiveModel(prop, was) } : {}),
        model: { file, source: `${provider.name}:${info.name}:${assetId}`, genId: op.id, front: { yaw: 0, source: 'default' }, ...(part.pose ? { pose: part.pose } : {}) },
      });
    }
    notes.push(`The blockout: ${assetId}'s model holds every object as laid out; ${info.blockout.filter((_, i) => parts[i]).join(', ')} each have their own (fit them with model_fit_view, then render them at the game's camera).`);
  }
  if (result.rigged) {
    const { rigRecordFor } = await import('./rigmodel.js');
    const now = project.asset(assetId);
    const r = await rigRecordFor(project, now, now.model!, `models/${op.id}.glb`, { genId: op.id, type: 'humanoid', source: `${provider.name}:create3DModel` });
    project.saveAsset({ ...now, model: { ...now.model!, rig: r.rig } });
    notes.push(...r.warnings);
  }
  try {
    const loaded = await loadModel(path.join(dir, `${op.id}.glb`));
    const flat = asset.kind === 'character' ? flatWarning(loaded) : undefined;
    return [...notes, ...loaded.warnings.map(w => `${op.id}: ${w}`), ...(flat ? [`${op.id}: ${flat}`] : [])];
  } catch (e) {
    return [`${op.id}: the GLB came back but can't be read: ${e instanceof Error ? e.message : e}`];
  }
}

/** The asset's earlier models with this one added (newest last, ten at most, no repeats) */
export function archiveModel(asset: AssetRecord, record: ModelRecord): ModelRecord[] {
  const key = (m: ModelRecord) => `${m.file}|${m.rig?.file ?? ''}`;
  return [...(asset.modelHistory ?? []).filter(m => key(m) !== key(record)), record].slice(-10);
}

/**
 * How deep a model is against its width (the thinner of its two ground axes
 * over the wider, so a model that came back turned doesn't matter), at its
 * body (45–70% of its height: hips and belly, below arms held out) and at its
 * head: above the neck (the narrowest band in its upper half), where the head
 * is widest. A chibi's head is nearly half its height, an adult's an eighth.
 */
export function flatness(model: LoadedModel): { whole: number; head: number } {
  const height = model.size[1] || 1;
  const BINS = 40;
  const ext = Array.from({ length: BINS }, () => [Infinity, -Infinity, Infinity, -Infinity]);
  for (const m of model.scene.meshes) {
    const p = m.positions;
    for (let i = 0; i < p.length; i += 3) {
      const b = Math.min(BINS - 1, Math.max(0, Math.floor((p[i + 1] / height) * BINS)));
      const e = ext[b];
      if (p[i] < e[0]) e[0] = p[i];
      if (p[i] > e[1]) e[1] = p[i];
      if (p[i + 2] < e[2]) e[2] = p[i + 2];
      if (p[i + 2] > e[3]) e[3] = p[i + 2];
    }
  }
  const dims = ext.map(e => (Number.isFinite(e[0]) ? [e[1] - e[0], e[3] - e[2]] : [0, 0]));
  const ratio = (d: number[]) => (Math.max(d[0], d[1]) > 0 ? Math.min(d[0], d[1]) / Math.max(d[0], d[1]) : 1);
  const span = (from: number, to: number) => {
    let a = 0, b = 0;
    for (let i = from; i < to; i++) {
      a = Math.max(a, dims[i][0]);
      b = Math.max(b, dims[i][1]);
    }
    return [a, b];
  };
  const size = (i: number) => Math.max(dims[i][0], dims[i][1]);
  let neck = BINS / 2;
  for (let i = BINS / 2; i < BINS - 3; i++) if (size(i) > 0 && size(i) < size(neck)) neck = i;
  let widest = neck + 1;
  for (let i = neck + 1; i < BINS; i++) if (size(i) > size(widest)) widest = i;
  const r2 = (v: number) => Math.round(v * 100) / 100;
  return { whole: r2(ratio(span(Math.floor(BINS * 0.45), Math.floor(BINS * 0.7)))), head: r2(widest < BINS ? ratio(dims[widest]) : 1) };
}

/** A character modelled flat from one picture (QA: TRELLIS.2 made a chibi's head a disc, a third as deep as wide; Ludo's prop with a back, a card) */
export function flatWarning(model: LoadedModel): string | undefined {
  const f = flatness(model);
  if (f.head >= 0.5 && f.whole >= 0.3) return undefined;
  return `the model is flat from the side (${f.head < 0.5 ? `its head is ${f.head}× as deep as it is wide` : `its body is ${f.whole}× as deep as it is wide`}): side views will look thin. Try Ludo's hero model, or a multi-view model with the asset's own back and side stills (provider fal, model hunyuan3d-mv, views: 'auto').`;
}

// -----------------------------------------------------------------------------
// Looking at a model
// -----------------------------------------------------------------------------

const SHEET_DIRECTIONS = ['s', 'sw', 'w', 'nw', 'n', 'ne', 'e', 'se'];

/** A square frame that fits the model from every compass direction, for sheets */
function squareFrame(model: LoadedModel, view: View, frontYaw: number, size: number): Frame {
  const origin = { x: size / 2, y: size * 0.82 };
  const scale = sharedScale(model, SHEET_DIRECTIONS.map(d => ({ pitch: view.pitch, yaw: yawOf(d)! })), { width: size, height: size, origin }, frontYaw, 0.92);
  return { width: size, height: size, origin, scale };
}

/** The model from the eight compass directions at the game's view, lit by the style guide's light */
export async function modelSheet(project: Project, assetId: string, opts: { size?: number; pitch?: number } = {}): Promise<Buffer> {
  const { asset, record, model } = await assetModel(project, assetId);
  const view = { ...viewOf(project.styleGuide(), asset), ...(opts.pitch !== undefined ? { pitch: opts.pitch } : {}) };
  const size = opts.size ?? 160;
  const frame = squareFrame(model, view, record.front.yaw, size);
  const light = lightVector(project.styleGuide().light.direction);
  const frames: Buffer[] = [];
  for (const d of SHEET_DIRECTIONS) {
    const r = renderView(model, { ...view, yaw: yawOf(d)! }, frame, { passes: ['lit'], frontYaw: record.front.yaw, gamma: record.colour?.gamma, supersample: 2, light });
    frames.push(await passPng(r.lit!));
  }
  const rows = [{ label: `${record.source}`, note: `pitch ${view.pitch}°, front turned ${record.front.yaw}°`, frames, captions: SHEET_DIRECTIONS }];
  if (record.fit) {
    const overlay = await fitOverlay(project, asset, record, model);
    if (overlay) rows.push({ label: `fit (${record.fit.direction})`, note: `IoU ${record.fit.iou.toFixed(3)}, pitch ${record.fit.pitch}°`, frames: overlay, captions: ['source', 'render', 'overlap'] });
  }
  return contactSheet(rows, { smooth: true, title: `${asset.id}: model` });
}

// -----------------------------------------------------------------------------
// model_fit_view
// -----------------------------------------------------------------------------

type Mask = { width: number; height: number; alpha: Uint8Array; rgb: Uint8Array };

function maskOf(img: { width: number; height: number; data: ArrayLike<number> }): Mask {
  const n = img.width * img.height;
  const alpha = new Uint8Array(n);
  const rgb = new Uint8Array(n * 3);
  for (let i = 0; i < n; i++) {
    alpha[i] = img.data[i * 4 + 3] > 127 ? 1 : 0;
    rgb[i * 3] = img.data[i * 4];
    rgb[i * 3 + 1] = img.data[i * 4 + 1];
    rgb[i * 3 + 2] = img.data[i * 4 + 2];
  }
  return { width: img.width, height: img.height, alpha, rgb };
}

/** Silhouette overlap, 0–1 */
export function iouOf(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let both = 0;
  let either = 0;
  for (let i = 0; i < a.length; i++) {
    const x = a[i] ? 1 : 0;
    const y = b[i] ? 1 : 0;
    both += x & y;
    either += x | y;
  }
  return either ? both / either : 0;
}

/**
 * How unlike two figures' colours are, 0–1: each on a 4 × 4 grid over the
 * source's box, every channel relative to its own mean, since a render is
 * flatter and brighter than a painting. It tells front from back, which
 * silhouettes can't.
 */
function colourDistance(src: Mask, render: Mask, box: { left: number; top: number; right: number; bottom: number }): number {
  const G = 4;
  const cells = (m: Mask) => {
    const sums = new Float64Array(G * G * 4);
    for (let y = box.top; y <= box.bottom; y++) {
      for (let x = box.left; x <= box.right; x++) {
        const i = y * m.width + x;
        if (!m.alpha[i]) continue;
        const cx = Math.min(G - 1, Math.floor(((x - box.left) / (box.right - box.left + 1)) * G));
        const cy = Math.min(G - 1, Math.floor(((y - box.top) / (box.bottom - box.top + 1)) * G));
        const c = (cy * G + cx) * 4;
        sums[c] += m.rgb[i * 3];
        sums[c + 1] += m.rgb[i * 3 + 1];
        sums[c + 2] += m.rgb[i * 3 + 2];
        sums[c + 3]++;
      }
    }
    return sums;
  };
  const a = cells(src);
  const b = cells(render);
  const means = (s: Float64Array) => {
    const m = [0, 0, 0];
    let n = 0;
    for (let c = 0; c < G * G; c++) {
      if (!s[c * 4 + 3]) continue;
      for (let k = 0; k < 3; k++) m[k] += s[c * 4 + k] / s[c * 4 + 3];
      n++;
    }
    return m.map(v => v / (n || 1));
  };
  const ma = means(a);
  const mb = means(b);
  let total = 0;
  let count = 0;
  for (let c = 0; c < G * G; c++) {
    if (!a[c * 4 + 3] || !b[c * 4 + 3]) continue;
    for (let k = 0; k < 3; k++) total += Math.abs(a[c * 4 + k] / a[c * 4 + 3] - ma[k] - (b[c * 4 + k] / b[c * 4 + 3] - mb[k]));
    count += 3;
  }
  return count ? Math.min(1, total / count / 128) : 1;
}

/** Where the model's points land at a view, at scale 1 (x right, y down), as a box */
function projectedBox(points: Float64Array, pitch: number, yaw: number) {
  const r = viewRotation(pitch, yaw);
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (let i = 0; i < points.length; i += 3) {
    const [x, y] = transformPoint(r, [points[i], points[i + 1], points[i + 2]]);
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (-y < minY) minY = -y;
    if (-y > maxY) maxY = -y;
  }
  return { minX, maxX, minY, maxY };
}

type Candidate = { pitch: number; yaw: number; scale: number; origin: { x: number; y: number }; iou: number; colour: number; score: number };

const COLOUR_WEIGHT = 0.3;

export type FitOptions = {
  assetId: string;
  /** the direction whose still the model is fitted to (default: the one it was made from, else s) */
  direction?: string;
  animation?: string;
  /** a raw frame: frame number (1-based) of that animation/direction */
  frame?: number;
  /** fix the pitch instead of searching for it (e.g. the style guide's) */
  pitch?: number;
  /** keep the model's front as it is, searching only ±30° round it */
  keepFront?: boolean;
};

export type FitResult = { fit: ModelFit; front: ModelRecord['front']; sheet: Buffer; warnings: string[] };

/**
 * Find the yaw, pitch, scale and offset an image was drawn at, by rendering
 * the model on a grid of views and scoring each against the image's
 * silhouette (IoU), with a colour term that tells front from back; then
 * refining round the best. Free. Writes model.fit, and turns the model's
 * front to match when nobody has set it by hand.
 */
/** Below this IoU, a search round a front set by hand searches the whole turn too (Phase 11) */
export const WHOLE_TURN_BELOW = 0.5;

/** A fitted pitch this far from the asset's camera says it was drawn from elsewhere */
export const PITCH_FAR = 15;

/**
 * SAM 3D's pose (model.pose.rotation, a quaternion [x, y, z, w]) as a yaw to
 * start the fit's search from (Phase 14: seeding the fit from it): the turn
 * about +Y that takes the model's +Z towards the camera.
 */
export function poseYaw(record: Pick<ModelRecord, 'pose'>): number | undefined {
  const q = record.pose?.rotation;
  if (!Array.isArray(q) || q.length !== 4 || !q.every(v => typeof v === 'number')) return undefined;
  const [x, y, z, w] = q as number[];
  // +Z through the rotation: its heading on the ground
  const fx = 2 * (x * z + w * y), fz = 1 - 2 * (x * x + y * y);
  if (Math.hypot(fx, fz) < 1e-6) return undefined;
  return Math.round(wrap((Math.atan2(fx, fz) * 180) / Math.PI));
}

/** What fitting a model to one still found: the view (pitch, the model's yaw as rendered), scale and origin in the still's px, and how well it matched */
export type StillFit = { pitch: number; yaw: number; scale: number; origin: { x: number; y: number }; iou: number; colour: number; src: Rgba; file: string };

/**
 * Fit a model to one raw still without saving anything: the best of the yaws
 * and pitches given (on a small copy, scored by silhouette and colour), refined
 * round it, then scale and offset at full size. fitModelView, the direction
 * audit and the model scorer (Phase 14) all use it.
 */
export async function measureStill(
  project: Project,
  asset: AssetRecord,
  model: LoadedModel,
  opts: { animation: string; direction: string; frame?: number; yaws: number[]; pitches: number[]; fixedPitch?: boolean }
): Promise<StillFit> {
  const files = project.listFrameFiles(asset.id, 'raw', opts.animation, opts.direction);
  const file = files[(opts.frame ?? 1) - 1];
  if (!file) throw new Error(`No raw/${opts.animation}/${opts.direction} frame ${opts.frame ?? 1} to fit to.`);
  const src = await decode(file);
  const srcBox = alphaBBox(src, 127);
  if (!srcBox) throw new Error(`${project.rel(file)} is empty.`);

  // search small: the source's figure about 64 px across
  const SEARCH = 64;
  const k = Math.min(1, SEARCH / Math.max(srcBox.right - srcBox.left + 1, srcBox.bottom - srcBox.top + 1));
  const sw = Math.max(8, Math.round(src.width * k));
  const sh = Math.max(8, Math.round(src.height * k));
  const small = maskOf(await sharp(src.data, { raw: { width: src.width, height: src.height, channels: 4 } }).resize(sw, sh, { kernel: 'mitchell', fit: 'fill' }).raw().toBuffer({ resolveWithObject: true }).then(r => ({ width: r.info.width, height: r.info.height, data: r.data })));
  const smallBox = alphaBBoxOf(small);
  if (!smallBox) throw new Error(`${project.rel(file)} is too small to fit to.`);
  const full = maskOf(src);

  const points = scenePoints(model.scene);
  const evaluate = (target: Mask, box: NonNullable<ReturnType<typeof alphaBBoxOf>>, pitch: number, yaw: number, scale?: number, origin?: { x: number; y: number }): Candidate => {
    const pb = projectedBox(points, pitch, yaw);
    const bw = box.right - box.left + 1;
    const bh = box.bottom - box.top + 1;
    const s = scale ?? ((bw / Math.max(1e-9, pb.maxX - pb.minX) + bh / Math.max(1e-9, pb.maxY - pb.minY)) / 2);
    const o = origin ?? { x: (box.left + box.right + 1) / 2 - (s * (pb.minX + pb.maxX)) / 2, y: (box.top + box.bottom + 1) / 2 - (s * (pb.minY + pb.maxY)) / 2 };
    const r = renderView(model, { pitch, yaw, mode: 'orthographic', fov: 30 }, { width: target.width, height: target.height, scale: s, origin: o }, { passes: ['mask', 'colour'] });
    const m = maskOf(r.colour!);
    const iou = iouOf(target.alpha, m.alpha);
    const colour = colourDistance(target, m, box);
    return { pitch, yaw, scale: s, origin: o, iou, colour, score: iou - COLOUR_WEIGHT * colour };
  };
  let best: Candidate | undefined;
  for (const yaw of opts.yaws) for (const pitch of opts.pitches) {
    const c = evaluate(small, smallBox, pitch, wrap(yaw));
    if (!best || c.score > best.score) best = c;
  }
  // refine round the best
  for (const step of [5, 2.5, 1]) {
    const around = best!;
    for (const dy of [-step, 0, step]) for (const dp of opts.fixedPitch ? [0] : [-step, 0, step]) {
      if (!dy && !dp) continue;
      const pitch = Math.max(0, Math.min(90, around.pitch + dp));
      const c = evaluate(small, smallBox, pitch, wrap(around.yaw + dy));
      if (c.score > best!.score) best = c;
    }
  }
  // then scale and offset at full size, by silhouette alone
  let fine = evaluate(full, srcBox, best!.pitch, best!.yaw);
  for (const factor of [0.97, 0.985, 1.015, 1.03]) {
    const c = evaluate(full, srcBox, best!.pitch, best!.yaw, fine.scale * factor, fine.origin);
    if (c.iou > fine.iou) fine = c;
  }
  for (const axis of ['x', 'y'] as const) {
    for (const d of [-2, -1, 1, 2]) {
      const origin = { ...fine.origin, [axis]: fine.origin[axis] + d };
      const c = evaluate(full, srcBox, fine.pitch, fine.yaw, fine.scale, origin);
      if (c.iou > fine.iou) fine = c;
    }
  }
  // the small search's colour term is what tells front from back; keep it
  return { pitch: fine.pitch, yaw: fine.yaw, scale: fine.scale, origin: fine.origin, iou: fine.iou, colour: best!.colour, src, file };
}

export async function fitModelView(project: Project, opts: FitOptions): Promise<FitResult> {
  const { asset, record, model } = await assetModel(project, opts.assetId);
  const warnings: string[] = [];
  const animation = opts.animation ?? DEFAULT_STAND_ANIMATION;
  const direction = opts.direction ?? record.fit?.direction ?? (asset.directions.includes('s') ? 's' : asset.directions[0]);
  const dirYaw = yawOf(direction);
  if (dirYaw === undefined) throw new Error(`Direction "${direction}" has no yaw to fit from.`);
  // SAM 3D says how the object sits (Phase 14): a model never fitted starts its search there, and searches round it first
  const seed = record.front.source === 'default' ? poseYaw(record) : undefined;
  const prior = dirYaw + record.front.yaw + (seed ?? 0);
  const keep = opts.keepFront || record.front.source === 'human' || seed !== undefined;
  const pitches = opts.pitch !== undefined ? [opts.pitch] : range(0, 80, 10);
  const measure = (yaws: number[]) => measureStill(project, asset, model, { animation, direction, frame: opts.frame, yaws, pitches, fixedPitch: opts.pitch !== undefined });
  let fine = await measure(keep ? range(prior - 30, prior + 30, 10) : range(prior, prior + 345, 15));
  // a front set by hand, and a still that doesn't face it (the review: a car's s still drawn turned 45-60° towards w reached 6.8%)
  if (keep && fine.iou < WHOLE_TURN_BELOW) {
    const whole = await measure(range(prior, prior + 345, 15));
    if (whole.iou - COLOUR_WEIGHT * whole.colour > fine.iou - COLOUR_WEIGHT * fine.colour) {
      warnings.push(
        `Searched ±30° round the front only reached ${Math.round(fine.iou * 100)}% overlap, so the whole turn was searched too: the still matches best turned ${Math.round(wrap(whole.yaw - prior))}° from where its front says (${Math.round(whole.iou * 100)}%). The front is kept, so the fit records the turn: either the still wasn't drawn facing ${direction}, or the front set by hand is wrong (set it on the Model page). direction_audit checks every still this way.`
      );
      fine = whole;
    } else warnings.push(`Searched ±30° round the front only reached ${Math.round(fine.iou * 100)}% overlap; the whole turn found nothing better.`);
  }
  const src = fine.src;
  const file = fine.file;

  // the turn beyond the direction's own yaw: whole quarter-turns are the generator's, the rest the artist's
  const residual = wrap(fine.yaw - dirYaw);
  let front = record.front;
  if (!opts.keepFront && record.front.source !== 'human') {
    const quarter = Math.round(residual / 90) * 90;
    front = { yaw: Math.abs(residual - quarter) <= 20 ? wrap(quarter) : residual, source: 'fit' };
  }
  const ws = project.styleGuide().resolution.workingScale;
  const expected = { x: (asset.pivot.x + 0.5) * ws + (src.width - Math.round(asset.canvas.width * ws)) / 2, y: (asset.baselineY + 1) * ws + (src.height - Math.round(asset.canvas.height * ws)) };
  const round = (v: number, places = 2) => Math.round(v * 10 ** places) / 10 ** places;
  const fit: ModelFit = {
    direction,
    pitch: round(fine.pitch, 1),
    yaw: round(wrap(fine.yaw - dirYaw - front.yaw), 1),
    scale: round(fine.scale / ws, 4),
    offset: [round((fine.origin.x - expected.x) / ws), round((fine.origin.y - expected.y) / ws)],
    iou: round(fine.iou, 3),
    frame: `${animation}/${direction}/${opts.frame ?? 1}`,
    source: 'fit',
  };
  // a texture baked darker than the still (QA: TRELLIS.2), lifted when rendering
  let colour = record.colour;
  if (colour?.source !== 'human') {
    const r = renderView(model, { pitch: fine.pitch, mode: 'orthographic', fov: 30, yaw: fine.yaw }, { width: src.width, height: src.height, scale: fine.scale, origin: fine.origin }, { passes: ['colour'] }).colour!;
    const gamma = matchGamma(src, r);
    colour = gamma ? { gamma, source: 'fit' } : undefined;
    if (gamma) warnings.push(`The model's texture renders darker than the still, so renders lift it (model.colour.gamma ${gamma}; asset_update { model: { colour: { gamma, source: 'human' } } } to change, or null to drop it).`);
  }
  const camera = cameraNote(project, asset, fit);
  if (camera) warnings.push(camera);
  if (fit.iou < 0.8) warnings.push(`The best fit only overlaps the source by ${Math.round(fit.iou * 100)}%: the model may not match the image (check the overlay), or the image is cropped or posed differently.`);
  if (fine.colour > 0.5) warnings.push("The colours don't agree well at the best view, so front and back may be swapped: check the sheet, and set the front on the Model page if so.");
  saveModel(project, asset.id, m => {
    const next = { ...m, fit, front };
    if (colour) next.colour = colour;
    else delete next.colour;
    return next;
  }, 'model_fit_view');
  return { fit, front, sheet: await modelSheet(project, asset.id), warnings };
}

/**
 * When a good fit's pitch is far from the asset's camera (style.views), say so,
 * and propose the camera it belongs under: another kind's, if one is near, else
 * a camera for its own kind or for it alone.
 */
export function cameraNote(project: Project, asset: AssetRecord, fit: Pick<ModelFit, 'pitch' | 'iou'>): string | undefined {
  if (fit.iou < 0.7) return undefined;
  const style = project.styleGuide();
  const v = viewSourceOf(style, asset);
  if (Math.abs(fit.pitch - v.pitch) < PITCH_FAR) return undefined;
  const pitch = Math.round(fit.pitch);
  const near = AssetKind.options
    .filter(k => k !== asset.kind && style.views.byKind[k]?.pitch !== undefined)
    .map(k => ({ kind: k, pitch: pitchOf(style, { kind: k }) }))
    .filter(k => Math.abs(k.pitch - fit.pitch) < PITCH_FAR / 2)
    .sort((a, b) => Math.abs(a.pitch - fit.pitch) - Math.abs(b.pitch - fit.pitch))[0];
  const where = `${describeViewSource(v)}`;
  const kindFix = `style_guide_update { views: { byKind: { ${asset.kind}: { pitch: ${pitch} } } } } if every ${asset.kind} is drawn so`;
  const ownFix = `asset_update { view: { pitch: ${pitch} } } for this asset alone`;
  return `The still was drawn from ${fit.pitch}° up, but ${asset.id} renders at ${where}. ${near ? `That's the camera for ${near.kind} assets (${near.pitch}°): if ${asset.id} is one, asset_update { kind: '${near.kind}' }. Otherwise ` : 'Give it a camera that matches: '}${kindFix}, or ${ownFix}.`;
}

/**
 * The power that brings a render's colours to a still's where both cover the
 * frame: mean luminance matched by bisection over 0.3–1. Undefined unless the
 * render is at least 15% darker, so a painting's own shading doesn't count.
 */
export function matchGamma(src: { data: ArrayLike<number> }, render: { data: ArrayLike<number> }): number | undefined {
  const a: number[] = [];
  const b: number[] = [];
  for (let i = 0; i + 3 < src.data.length && i + 3 < render.data.length; i += 4) {
    if (src.data[i + 3] <= 127 || render.data[i + 3] <= 127) continue;
    a.push((src.data[i] + src.data[i + 1] + src.data[i + 2]) / 765);
    b.push((render.data[i] + render.data[i + 1] + render.data[i + 2]) / 765);
  }
  if (a.length < 50) return undefined;
  const mean = (xs: number[]) => xs.reduce((t, x) => t + x, 0) / xs.length;
  const want = mean(a);
  if (mean(b) >= want * 0.85) return undefined;
  let lo = 0.3, hi = 1;
  for (let k = 0; k < 24; k++) {
    const g = (lo + hi) / 2;
    if (mean(b.map(v => Math.pow(v, g))) < want) hi = g;
    else lo = g;
  }
  return Math.round(((lo + hi) / 2) * 100) / 100;
}

function alphaBBoxOf(m: Mask) {
  let left = m.width, top = m.height, right = -1, bottom = -1;
  for (let y = 0; y < m.height; y++) for (let x = 0; x < m.width; x++) {
    if (!m.alpha[y * m.width + x]) continue;
    if (x < left) left = x;
    if (x > right) right = x;
    if (y < top) top = y;
    if (y > bottom) bottom = y;
  }
  return right < 0 ? null : { left, top, right, bottom };
}

function range(from: number, to: number, step: number): number[] {
  const out: number[] = [];
  for (let v = from; v <= to + 1e-9; v += step) out.push(v);
  return out;
}

/** The view and frame a fit says the source was drawn at, in that frame's pixels */
export function fittedFrame(project: Project, asset: AssetRecord, record: ModelRecord, size: { width: number; height: number }): { view: View & { yaw: number }; frame: Frame } | undefined {
  const fit = record.fit;
  if (!fit) return undefined;
  const ws = project.styleGuide().resolution.workingScale;
  const expected = { x: (asset.pivot.x + 0.5) * ws + (size.width - Math.round(asset.canvas.width * ws)) / 2, y: (asset.baselineY + 1) * ws + (size.height - Math.round(asset.canvas.height * ws)) };
  return {
    view: { pitch: fit.pitch, mode: 'orthographic', fov: 30, yaw: (yawOf(fit.direction) ?? 0) + fit.yaw },
    frame: { width: size.width, height: size.height, scale: fit.scale * ws, origin: { x: expected.x + fit.offset[0] * ws, y: expected.y + fit.offset[1] * ws } },
  };
}

/** The source, the render at its fitted view, and the two over each other (source red, render blue, both white) */
async function fitOverlay(project: Project, asset: AssetRecord, record: ModelRecord, model: LoadedModel): Promise<Buffer[] | undefined> {
  const fit = record.fit!;
  const [animation, direction, n] = (fit.frame ?? `stand/${fit.direction}/1`).split('/');
  const file = project.listFrameFiles(asset.id, 'raw', animation, direction)[Number(n) - 1];
  if (!file) return undefined;
  const src = await decode(file);
  const placed = fittedFrame(project, asset, record, src);
  if (!placed) return undefined;
  const r = renderView(model, placed.view, placed.frame, { passes: ['colour'], frontYaw: record.front.yaw, gamma: record.colour?.gamma, supersample: 2 });
  const render = r.colour!;
  const both = Buffer.alloc(src.width * src.height * 4);
  for (let i = 0; i < src.width * src.height; i++) {
    const a = src.data[i * 4 + 3] > 127;
    const b = render.data[i * 4 + 3] > 127;
    if (!a && !b) continue;
    both.set(a && b ? [235, 235, 235, 255] : a ? [230, 60, 60, 255] : [60, 110, 235, 255], i * 4);
  }
  return [fs.readFileSync(file), await passPng(render), await encode({ width: src.width, height: src.height, data: both })];
}

// -----------------------------------------------------------------------------
// render_model
// -----------------------------------------------------------------------------

export type RenderModelOptions = {
  assetId: string;
  /** a direction name, or yaw */
  direction?: string;
  yaw?: number;
  pitch?: number;
  mode?: View['mode'];
  fov?: number;
  passes?: Pass[];
  /** square px (default: the asset's working canvas, framed as frames are) */
  size?: number;
  supersample?: number;
};

/** Any view of the model, as images per pass. Free. */
export async function renderModelImages(project: Project, opts: RenderModelOptions): Promise<{ images: { pass: Pass; png: Buffer }[]; view: View & { yaw: number }; scale: number }> {
  const { asset, record, model } = await assetModel(project, opts.assetId);
  const base = viewOf(project.styleGuide(), asset);
  const yaw = opts.yaw ?? (opts.direction ? yawOf(opts.direction) : 0);
  if (yaw === undefined) throw new Error(`Direction "${opts.direction}" has no yaw: pass yaw.`);
  const view = { ...base, ...(opts.pitch !== undefined ? { pitch: opts.pitch } : {}), ...(opts.mode ? { mode: opts.mode } : {}), ...(opts.fov ? { fov: opts.fov } : {}), yaw };
  const frame = opts.size ? squareFrame(model, view, record.front.yaw, opts.size) : assetFrame(project, asset, assetScale(project, asset, record, model));
  const passes = opts.passes ?? ['colour'];
  const r = renderView(model, view, frame, { passes, frontYaw: record.front.yaw, gamma: record.colour?.gamma, supersample: opts.supersample ?? defaultSupersample(project), light: lightVector(project.styleGuide().light.direction) });
  const images: { pass: Pass; png: Buffer }[] = [];
  for (const pass of passes) images.push({ pass, png: await shownPng(pass, r[pass]!) });
  return { images, view, scale: frame.scale };
}

/**
 * Canvas px per model unit for frames: the fitted scale, so the model keeps
 * its source's size, else one that fits every direction of the asset.
 */
export function assetScale(project: Project, asset: AssetRecord, record: ModelRecord, model: LoadedModel, directions = asset.directions): number {
  if (record.fit) return record.fit.scale;
  const used = Object.values(asset.animations).find(a => a.rendered && a.rendered.model === record.file)?.rendered?.scale;
  if (used) return used;
  const view = viewOf(project.styleGuide(), asset);
  const ws = project.styleGuide().resolution.workingScale;
  const frame = assetFrame(project, asset, 1);
  const views = directions.map(d => yawOf(d)).filter((y): y is number => y !== undefined).map(yaw => ({ pitch: view.pitch, yaw }));
  return sharedScale(model, views.length ? views : [{ pitch: view.pitch, yaw: 0 }], frame, record.front.yaw) / ws;
}

// -----------------------------------------------------------------------------
// generate_rotation { method: 'model' }
// -----------------------------------------------------------------------------

export type ModelOutput = 'direct' | 'pixel' | 'redraw';

export type ModelRotationOptions = {
  assetId: string;
  animation?: string;
  /** the directions to render: a list, or a preset (compass-16, yaw-32 …) that becomes the asset's directions */
  directions?: string[] | string;
  output?: ModelOutput;
  /** canvas px per model unit, for every direction (default: the fit's, else one that fits them all) */
  scale?: number;
  supersample?: number;
  provider?: ProviderName;
  timeoutSec?: number;
  /** redraw: the image whose style to keep (default: the fitted still) */
  styleImage?: string;
  /** render the rigged model instead of the static one: at rest, or posed `at` (0–1) through a motion or clip */
  rig?: boolean;
  motion?: string;
  clip?: string;
  at?: number;
  /** what renders the model (default atelier.json render.engine): Blender lights it with Cycles; rigs always use the built-in renderer */
  engine?: 'builtin' | 'blender';
  /** redraw: directions to a call, side by side in one image (default 1), so they're repainted alike */
  perImage?: number;
  /** pixel: the asset's pixelate recipe (local, free; the default), or PixelLab's /image-to-pixelart (about $0.02 a direction) */
  pixel?: 'local' | 'pixellab';
};

/** The output that suits the style: renders for prerendered-3d, pixelated renders for pixel art, redraws for painted styles */
export function defaultOutput(project: Project): ModelOutput {
  const render = project.styleGuide().render;
  return render === 'pixel' ? 'pixel' : render === 'painted' ? 'redraw' : 'direct';
}

/** Directions named by a preset or a list; new ones are added to the asset (and flipped the way it flips) */
export function targetDirections(project: Project, asset: AssetRecord, input: string[] | string | undefined): { asset: AssetRecord; directions: string[] } {
  if (input === undefined) return { asset, directions: directionsToGenerate(asset) };
  const list = typeof input === 'string' ? resolveDirections(input) : input;
  const unknown = list.filter(d => yawOf(d) === undefined);
  if (unknown.length) throw new Error(`No yaw for ${unknown.join(', ')}: name directions by the compass (s, ssw, sw …), as yNNN, or use a preset (compass-8, compass-16, yaw-32).`);
  const added = list.filter(d => !asset.directions.includes(d));
  let current = asset;
  if (added.length) {
    const directions = typeof input === 'string' ? list : [...asset.directions, ...added];
    const flips = Object.keys(asset.mirror).length > 0 || (project.config().defaults.mirror === 'flip' && typeof input === 'string');
    current = project.replaceAsset(
      asset.id,
      a => {
        a.directions = directions;
        a.mirror = flips ? defaultMirror(directions) : {};
        if (a.defaultDirection && !directions.includes(a.defaultDirection)) a.defaultDirection = directions[0];
      },
      'render_directions'
    ).asset;
  }
  return { asset: current, directions: directionsToGenerate(current, list) };
}

export async function rotateFromModel(project: Project, providers: Providers, opts: ModelRotationOptions): Promise<OpResult & { sheet?: Buffer }> {
  const loaded = await assetModel(project, opts.assetId);
  const { record, model } = loaded;
  const animation = opts.animation ?? DEFAULT_STAND_ANIMATION;
  const output = opts.output ?? defaultOutput(project);
  const { asset, directions } = targetDirections(project, loaded.asset, opts.directions);
  if (!directions.length) throw new Error('Nothing to render: every direction asked for is a flip of another.');
  const supersample = opts.supersample ?? (output === 'direct' && project.styleGuide().render === 'pixel' ? 1 : 3);
  const warnings: string[] = [];
  // the rigged model, at rest or in a pose (QA round: a still in a carry's pose, to start a transfer from)
  const fromRig = opts.rig || !!opts.motion || !!opts.clip;
  let renderAt: (d: string, frame: Frame) => PassImage;
  let scale: number;
  if (fromRig) {
    const rm = await import('./rigmodel.js');
    const r = await rm.assetRig(project, asset);
    const perf = opts.motion || opts.clip ? rm.performanceOf(project, asset, { motion: opts.motion, clip: opts.clip }) : undefined;
    const worlds = perf ? perf.pose(r.loaded, rm.frameAt(perf, opts.at ?? 0)) : r.loaded.restWorlds;
    scale = opts.scale ?? (await rm.rigScale(project, asset, r.loaded));
    renderAt = (d, frame) => rm.renderPosed(r.loaded, worlds, directionView(project, asset, d), frame, { passes: ['colour'], frontYaw: r.front, gamma: r.gamma, supersample }).colour!;
  } else {
    scale = opts.scale ?? assetScale(project, asset, record, model);
    renderAt = (d, frame) => renderView(model, directionView(project, asset, d), frame, { passes: ['colour'], frontYaw: record.front.yaw, gamma: record.colour?.gamma, supersample }).colour!;
  }
  const frame = assetFrame(project, asset, scale);
  const renders = new Map<string, PassImage>();
  // the model's shadow on the ground beside each render, for drop_shadow { shape: 'model' }
  const shadows = new Map<string, PassImage>();
  const engine = opts.engine ?? project.config().render.engine;
  // a flipped direction's shadow is rendered, not flipped: it still falls away from the light
  const flipped = asset.directions.filter(d => asset.mirror[d] && directions.includes(asset.mirror[d]) && yawOf(d) !== undefined);
  if (engine === 'blender' && !fromRig) {
    const { renderBlender } = await import('./blender.js');
    const viewFor = (d: string) => {
      const v = directionView(project, asset, d);
      return { name: d, yaw: v.yaw, pitch: v.pitch };
    };
    const b = await renderBlender(project, asset, record, directions.map(viewFor), frame, { shadow: true, shadowViews: flipped.map(viewFor) });
    for (const d of directions) renders.set(d, b.frames.get(d)!);
    for (const [d, s] of b.shadows) shadows.set(d, s);
  } else {
    if (engine === 'blender') warnings.push('Blender renders static models only: the rig was posed by the built-in renderer.');
    const light = lightVector(project.styleGuide().light.direction);
    for (const d of directions) {
      renders.set(d, renderAt(d, frame));
    }
    if (!fromRig) for (const d of [...directions, ...flipped]) shadows.set(d, renderShadow(model, directionView(project, asset, d), frame, { frontYaw: record.front.yaw, light, supersample }));
  }
  for (const [d, img] of renders) {
    if (touchesEdge(img)) warnings.push(`${d}: the model reaches the edge of the canvas and is cut off. Its ground point sits on the pivot, and at a pitch the near side reaches below it: move the pivot and baseline up (asset_update) or make the canvas bigger, or pass a smaller scale.`);
  }
  const soft = project.styleGuide().render !== 'pixel' && engine !== 'blender';
  for (const [d, s] of shadows) {
    let png = await passPng(s);
    // the built-in shadow is hard-edged: a sun's is soft, except in pixel art
    if (soft) png = await sharp(png).blur(Math.max(0.3, project.styleGuide().resolution.workingScale)).png().toBuffer();
    project.writeFrames(asset.id, 'shadow', animation, d, [png]);
  }
  const existing = project.asset(asset.id).animations[animation]?.rendered;
  const source = fromRig ? record.rig!.file : record.file;
  const rendered = {
    directions: [...new Set([...(existing && existing.model === source ? existing.directions : []), ...directions])],
    output,
    scale,
    model: source,
    ...(fromRig ? { rig: true, ...(opts.motion ? { motion: opts.motion } : opts.clip ? { clip: opts.clip } : {}), ...(opts.motion || opts.clip ? { at: opts.at ?? 0 } : {}) } : {}),
  };

  if (output !== 'redraw' && !(output === 'pixel' && opts.pixel === 'pixellab')) {
    for (const [d, img] of renders) project.writeFrames(asset.id, 'raw', animation, d, [await passPng(img)]);
    ensureAnimation(project, asset.id, animation, 1);
    project.updateAsset(asset.id, { animations: { [animation]: { rendered } } });
    await applyMirror(project, project.asset(asset.id), 'raw', animation);
    if (output === 'pixel' && !project.asset(asset.id).pixelate) {
      const { defaultPixelSize } = await import('./pixelate.js');
      project.editAsset(asset.id, { pixelate: { pixelSize: defaultPixelSize(asset) } }, 'pixelate');
      warnings.push(`Gave ${asset.id} a pixelate recipe (${defaultPixelSize(asset)} px cells, the style guide's palette or its own): change it with pixelate.`);
    }
    project.record({
      assetId: asset.id,
      op: 'render_model',
      note: `${animation}: ${directions.join(', ')} rendered from ${source}${opts.motion || opts.clip ? ` in ${opts.motion ?? opts.clip} at ${opts.at ?? 0}` : ''} (${output}, ${round2(scale)} px a unit, pitch ${viewOf(project.styleGuide(), asset).pitch}°)`,
      outputs: directions.map(d => project.rel(project.stageDir(asset.id, 'raw', animation, d))),
    });
    return { assetId: asset.id, done: [], pending: [], warnings };
  }

  // redraw: renders repainted in the source's style by an edit model (perImage to a call), then laid back on each render's outline
  const viaPixelLab = output === 'pixel' && opts.pixel === 'pixellab';
  const provider = viaPixelLab ? providers.choose(project, 'pixelart', 'pixellab') : providers.choose(project, 'edit', opts.provider);
  const style = viaPixelLab ? undefined : await redrawStyleImage(project, asset, record, opts.styleImage, warnings);
  ensureAnimation(project, asset.id, animation, 1);
  project.updateAsset(asset.id, { animations: { [animation]: { rendered } } });
  const results: OpResult[] = [];
  const deadline = Date.now() + (opts.timeoutSec ?? 300) * 1000;
  const per = viaPixelLab ? 1 : Math.max(1, Math.min(8, Math.round(opts.perImage ?? 1)));
  if (viaPixelLab && project.asset(asset.id).pixelate) warnings.push(`${asset.id} has a pixelate recipe, which normalise still applies on top of PixelLab's pixels: remove it (pixelate { remove: true }) to keep them as drawn.`);
  const order = [...renders.keys()];
  const ws = project.styleGuide().resolution.workingScale;
  for (let g = 0; g < order.length; g += per) {
    const group = order.slice(g, g + per);
    const sheet = await redrawSheet(group.map(d => ({ direction: d, img: renders.get(d)! })));
    const label = group.length > 1 ? `${animation}/${group.join(', ')}` : `${animation}/${group[0]}`;
    let submit: () => Promise<Submitted>;
    let estimate: Usage | undefined;
    if (viaPixelLab) {
      // pixel art at the canvas size, from the working-size render
      const size = { width: Math.max(16, Math.round(sheet.width / ws)), height: Math.max(16, Math.round(sheet.height / ws)) };
      submit = () => provider.pixelArt!({ image: sheet.png, size });
      estimate = { amount: 0.02, unit: 'usd', usd: 0.02, estimated: true, note: 'PixelLab /image-to-pixelart, about $0.02 a call' };
    } else {
      // providers draw large: send the render big, nearest so its outline stays exact
      const factor = Math.max(1, Math.ceil(1024 / Math.max(sheet.width, sheet.height)));
      const big = await sharp(sheet.png).resize(sheet.width * factor, sheet.height * factor, { kernel: 'nearest' }).png().toBuffer();
      const prompt =
        (group.length > 1
          ? `The first image shows the same object from ${group.length} directions, side by side. Repaint every one of them in the art style of the second image, each keeping its own outline, shape, proportions, pose, viewing angle and place in the image; only the rendering style changes, the same way for all of them.`
          : 'Repaint the first image in the art style of the second image: same object, same outline, shape, proportions, pose and viewing angle as the first image, only the rendering style changed to match the second image.') +
        ` Transparent background. Subject: ${buildPrompt(project, asset)}`;
      submit = () => provider.editImage!({ image: big, size: { width: sheet.width * factor, height: sheet.height * factor }, prompt, reference: style, transparent: true });
      estimate = provider.name === 'replicate' ? replicateUsage(project.styleGuide().providerStyle.replicate.editModel, {}, 1) : undefined;
    }
    const r = await runOp(project, providers, {
      asset,
      provider,
      op: 'generate_rotation',
      kind: 'redraw',
      estimate,
      target: { stage: 'raw', animation, direction: group[0] },
      timeoutSec: Math.max(0, Math.round((deadline - Date.now()) / 1000)),
      note: viaPixelLab ? `${label}: model render made pixel art by PixelLab` : `${label}: model render redrawn in the source's style`,
      extra: { redraw: { animation, direction: group[0], width: sheet.width, height: sheet.height, ...(group.length > 1 ? { cells: sheet.cells } : {}), ...(viaPixelLab ? { pixel: true } : {}) } },
      onSubmitted: (_sub, genId) => void saveSource(project, asset.id, genId, 'render.png', sheet.png),
      submit,
    }).catch(e => {
      if (!results.length) throw e;
      warnings.push(`${label}: ${e instanceof Error ? e.message : e}; the directions after it weren't sent.`);
      return undefined;
    });
    if (!r) break;
    results.push(r);
  }
  return mergeResults(asset.id, [...results, { assetId: asset.id, done: [], pending: [], warnings }]);
}

export type RedrawCell = { direction: string; left: number; top: number; width: number; height: number };

/** Renders side by side, in a grid near square (edit models draw square or 3:2), with a gap between: one image to redraw */
export async function redrawSheet(items: { direction: string; img: PassImage }[]): Promise<{ png: Buffer; width: number; height: number; cells: RedrawCell[] }> {
  if (items.length === 1) {
    const { img } = items[0];
    return { png: await passPng(img), width: img.width, height: img.height, cells: [{ direction: items[0].direction, left: 0, top: 0, width: img.width, height: img.height }] };
  }
  const w = Math.max(...items.map(i => i.img.width));
  const h = Math.max(...items.map(i => i.img.height));
  const cols = Math.ceil(Math.sqrt(items.length));
  const rows = Math.ceil(items.length / cols);
  const gap = Math.round(Math.max(w, h) / 8);
  const width = cols * w + (cols - 1) * gap;
  const height = rows * h + (rows - 1) * gap;
  const cells = items.map((it, i) => ({ direction: it.direction, left: (i % cols) * (w + gap), top: Math.floor(i / cols) * (h + gap), width: it.img.width, height: it.img.height }));
  const png = await sharp({ create: { width, height, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite(await Promise.all(items.map(async (it, i) => ({ input: await passPng(it.img), left: cells[i].left, top: cells[i].top }))))
    .png()
    .toBuffer();
  return { png, width, height, cells };
}

const round2 = (v: number) => Math.round(v * 100) / 100;

export function touchesEdge(img: PassImage): boolean {
  const { width, height, data } = img;
  for (let x = 0; x < width; x++) if (data[x * 4 + 3] > 8 || data[((height - 1) * width + x) * 4 + 3] > 8) return true;
  for (let y = 0; y < height; y++) if (data[y * width * 4 + 3] > 8 || data[(y * width + width - 1) * 4 + 3] > 8) return true;
  return false;
}

/** The picture whose style a redraw keeps: a given one, else the larger original behind the fitted still */
async function redrawStyleImage(project: Project, asset: AssetRecord, record: ModelRecord, given: string | undefined, warnings: string[]): Promise<Buffer> {
  if (given) return sharp(readFrameRef(project, asset, given)).png().toBuffer();
  const [animation, direction, n] = (record.fit?.frame ?? `${DEFAULT_STAND_ANIMATION}/${asset.directions.includes('s') ? 's' : asset.directions[0]}/1`).split('/');
  const file = project.listFrameFiles(asset.id, 'raw', animation, direction)[Number(n) - 1];
  if (!file) throw new Error(`No raw/${animation}/${direction} still to take the style from. Pass styleImage.`);
  return largestSource(project, asset, fs.readFileSync(file), warnings, 'Pass styleImage for a larger picture in the style wanted.');
}

/**
 * A finished redraw: laid onto its render's outline (the redraw's figure
 * scaled into the render's box, standing on its bottom), so every direction
 * keeps the render's one scale; then checked against the render's silhouette.
 */
export async function importRedraw(project: Project, provider: Provider, assetId: string, op: PendingOp, jobs: JobState[]): Promise<string[]> {
  const info = op.redraw;
  if (!info) return [`${op.id}: not a redraw`];
  const images = [];
  for (const job of jobs) images.push(...(await provider.resultImages(provider.jobPayload(job))));
  if (!images.length) return [`${op.id}: ${provider.name} returned no image`];
  saveSource(project, assetId, op.id, 'redraw.png', images[0].png);
  const renderFile = path.join(project.sourcesDir(assetId, op.id), 'render.png');
  if (!fs.existsSync(renderFile)) return [`${op.id}: the render it was drawn from is missing from sources/`];
  const render = await decode(renderFile);
  let result = await decode(images[0].png);
  // some models draw opaque (Qwen): the flat background they were asked for is keyed out
  if (isOpaque(result)) result = keyBackground(result) ?? result;
  const cells = info.cells ?? [{ direction: info.direction, left: 0, top: 0, width: render.width, height: render.height }];
  const sx = result.width / render.width;
  const sy = result.height / render.height;
  const warnings: string[] = [];
  const kernel = info.pixel ? 'nearest' : 'lanczos3';
  for (const c of cells) {
    const crop = (img: Rgba, kx: number, ky: number) => cropRgba(img, Math.round(c.left * kx), Math.round(c.top * ky), Math.max(1, Math.round(c.width * kx)), Math.max(1, Math.round(c.height * ky)));
    const placed = await placeOnRender(await encode(crop(result, sx, sy)), crop(render, 1, 1), { kernel });
    project.writeFrames(assetId, 'raw', info.animation, c.direction, [await encode(placed.image)]);
    if (placed.iou < REDRAW_IOU_WARN) {
      warnings.push(`${info.animation}/${c.direction}: the redraw's outline overlaps its render by only ${Math.round(placed.iou * 100)}% (below ${REDRAW_IOU_WARN * 100}%), so its shape or size may differ from the other directions. Check it, and redraw it again or use output "direct" for it.`);
    }
  }
  await applyMirror(project, project.asset(assetId), 'raw', info.animation);
  return warnings;
}

function isOpaque(img: Rgba): boolean {
  const { width: w, height: h, data } = img;
  return [0, w - 1, (h - 1) * w, h * w - 1].every(p => data[p * 4 + 3] === 255);
}

function cropRgba(img: Rgba, left: number, top: number, width: number, height: number): Rgba {
  const out = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) {
    const sy = top + y;
    if (sy < 0 || sy >= img.height) continue;
    for (let x = 0; x < width; x++) {
      const sx = left + x;
      if (sx < 0 || sx >= img.width) continue;
      const si = (sy * img.width + sx) * 4;
      out[(y * width + x) * 4] = img.data[si];
      out[(y * width + x) * 4 + 1] = img.data[si + 1];
      out[(y * width + x) * 4 + 2] = img.data[si + 2];
      out[(y * width + x) * 4 + 3] = img.data[si + 3];
    }
  }
  return { width, height, data: out };
}

/** Scale a picture's figure into another's box (by height, centred, standing on its bottom) on a canvas the size of the second */
export async function placeOnRender(png: Buffer, render: Rgba, opts: { kernel?: 'nearest' | 'lanczos3' } = {}): Promise<{ image: Rgba; iou: number }> {
  const img = await decode(png);
  const a = alphaBBox(img, 32);
  const b = alphaBBox(render, 32);
  if (!a || !b) return { image: { width: render.width, height: render.height, data: Buffer.alloc(render.width * render.height * 4) }, iou: 0 };
  const aw = a.right - a.left + 1, ah = a.bottom - a.top + 1;
  const bw = b.right - b.left + 1, bh = b.bottom - b.top + 1;
  const s = (bw / aw + bh / ah) / 2;
  const w = Math.max(1, Math.round(aw * s));
  const h = Math.max(1, Math.round(ah * s));
  const figure = await sharp(img.data, { raw: { width: img.width, height: img.height, channels: 4 } })
    .extract({ left: a.left, top: a.top, width: aw, height: ah })
    .resize(w, h, { kernel: opts.kernel ?? 'lanczos3', fit: 'fill' })
    .raw()
    .toBuffer();
  const out = Buffer.alloc(render.width * render.height * 4);
  const left = Math.round((b.left + b.right + 1) / 2 - w / 2);
  const top = b.bottom + 1 - h;
  for (let y = 0; y < h; y++) {
    const ty = top + y;
    if (ty < 0 || ty >= render.height) continue;
    for (let x = 0; x < w; x++) {
      const tx = left + x;
      if (tx < 0 || tx >= render.width) continue;
      figure.copy(out, (ty * render.width + tx) * 4, (y * w + x) * 4, (y * w + x) * 4 + 4);
    }
  }
  const image = { width: render.width, height: render.height, data: out };
  return { image, iou: iouOf(maskOf(image).alpha, maskOf(render).alpha) };
}

// -----------------------------------------------------------------------------
// Normals from the model
// -----------------------------------------------------------------------------

/**
 * The normal map of a rendered direction's frame (normal_map { method: 'model' }):
 * the model's normal pass at the frame's view and scale, brought to the canvas
 * and cut to the frame's alpha. A flipped direction takes its source's, turned
 * the other way. Undefined for directions that weren't rendered.
 */
export async function modelNormals(project: Project, asset: AssetRecord, animation: string, direction: string, frame: Rgba, index = 0): Promise<Rgba | undefined> {
  const rendered = asset.animations[animation]?.rendered;
  const from = asset.mirror[direction] ?? direction;
  if (!rendered || !rendered.directions.includes(from)) return undefined;
  const record = modelOf(project, asset);
  let pass: PassImage | undefined;
  if (rendered.motion || rendered.clip) {
    // animate_from_model (Phase 9): the rigged model in this frame's pose
    const { renderAnimatedFrame } = await import('./rigmodel.js');
    pass = await renderAnimatedFrame(project, asset, animation, from, index, 'normals');
  } else {
    if (!record || record.file !== rendered.model || !fs.existsSync(modelPath(project, asset, record))) return undefined;
    const model = await loadModel(modelPath(project, asset, record));
    const working = assetFrame(project, asset, rendered.scale);
    pass = renderView(model, directionView(project, asset, from), working, { passes: ['normals'], frontYaw: record.front.yaw, gamma: record.colour?.gamma, supersample: 2 }).normals;
  }
  if (!pass) return undefined;
  let normals = await decode(await sharp(await passPng(pass)).resize(asset.canvas.width, asset.canvas.height, { kernel: 'lanczos3', fit: 'fill' }).png().toBuffer());
  if (from !== direction) {
    normals = flipHorizontal(normals);
    // seen in a mirror, a slope that faced right faces left
    for (let i = 0; i < normals.width * normals.height; i++) normals.data[i * 4] = 255 - normals.data[i * 4];
  }
  const out = Buffer.alloc(frame.width * frame.height * 4);
  for (let i = 0; i < frame.width * frame.height; i++) {
    const a = frame.data[i * 4 + 3];
    if (a <= 8) {
      out.set([128, 128, 255, 0], i * 4);
      continue;
    }
    const inside = i < normals.width * normals.height && normals.data[i * 4 + 3] > 8;
    out.set(inside ? [normals.data[i * 4], normals.data[i * 4 + 1], normals.data[i * 4 + 2], a] : [128, 128, 255, a], i * 4);
  }
  return { width: frame.width, height: frame.height, data: out };
}

// -----------------------------------------------------------------------------
// The Model page's edits: front, fit, primitives
// -----------------------------------------------------------------------------

export type ModelEdit = {
  front?: { yaw: number };
  /** the rigged mesh's own front, set by hand */
  rigFront?: { yaw: number };
  fit?: Partial<Omit<ModelFit, 'source'>> | null;
  primitives?: { shapes: ModelPrimitive[]; texture?: NonNullable<ModelRecord['primitives']>['texture'] } | null;
};

/**
 * Apply edits from the Model page or human_model: a front set by hand, a fit
 * nudged by hand, or shapes from the box editor, which become a new GLB in
 * models/ textured with the frame they were placed over.
 */
export async function editModel(project: Project, assetId: string, edit: ModelEdit, op = 'web_model'): Promise<{ record: ModelRecord; changed: string[] }> {
  const asset = project.asset(assetId);
  if (edit.primitives) {
    const record = await buildPrimitives(project, asset, edit.primitives);
    const { changed } = project.replaceAsset(assetId, a => void (a.model = record), op);
    return { record, changed };
  }
  if (edit.primitives === null && asset.model?.primitives) {
    const { changed } = project.replaceAsset(assetId, a => void delete a.model, op);
    return { record: modelOf(project, project.asset(assetId))!, changed };
  }
  requireModel(project, asset);
  const before = project.asset(assetId);
  const record = saveModel(
    project,
    assetId,
    m => {
      if (edit.front) m.front = { yaw: wrap(edit.front.yaw), source: 'human' };
      if (edit.rigFront) {
        if (!m.rig) throw new Error(`"${assetId}"'s model isn't rigged.`);
        m.rig.front = { yaw: wrap(edit.rigFront.yaw), source: 'human' };
      }
      if (edit.fit === null) delete m.fit;
      else if (edit.fit) {
        const base = m.fit ?? { direction: 's', pitch: viewOf(project.styleGuide(), asset).pitch, yaw: 0, scale: 1, offset: [0, 0], iou: 0 };
        m.fit = { ...base, ...edit.fit, source: 'human' } as ModelFit;
      }
      return m;
    },
    op
  );
  const after = project.asset(assetId);
  return { record, changed: JSON.stringify(before.model) === JSON.stringify(after.model) ? [] : ['model'] };
}

async function buildPrimitives(project: Project, asset: AssetRecord, prims: NonNullable<ModelEdit['primitives']>): Promise<ModelRecord> {
  let images: { mimeType: string; bytes: Uint8Array }[] = [];
  let texture: Parameters<typeof primitiveMeshes>[1];
  if (prims.texture) {
    const [animation, direction, n] = prims.texture.frame.split('/');
    const file = project.listFrameFiles(asset.id, 'raw', animation, direction)[Number(n) - 1];
    if (!file) throw new Error(`No raw frame ${prims.texture.frame} to texture the shapes with`);
    const src = await decode(file);
    const ws = project.styleGuide().resolution.workingScale;
    const expected = { x: (asset.pivot.x + 0.5) * ws + (src.width - Math.round(asset.canvas.width * ws)) / 2, y: (asset.baselineY + 1) * ws + (src.height - Math.round(asset.canvas.height * ws)) };
    texture = {
      pitch: prims.texture.pitch,
      yaw: prims.texture.yaw,
      scale: prims.texture.scale * ws,
      origin: { x: expected.x + prims.texture.offset[0] * ws, y: expected.y + prims.texture.offset[1] * ws },
      width: src.width,
      height: src.height,
    };
    // padded, so shapes reaching past the outline take its edge colours rather than transparent black
    images = [{ mimeType: 'image/png', bytes: await encode(bleedTexture(await decode(file))) }];
  }
  const meshes = primitiveMeshes(prims.shapes, texture);
  const glb = writeGlb({ meshes, images, extras: { atelier: { primitives: prims.shapes.length } } });
  const hash = sha256(Buffer.from(glb)).slice(0, 12);
  const dir = modelsDir(project, asset.id);
  fs.mkdirSync(dir, { recursive: true });
  const file = `models/primitives-${hash}.glb`;
  fs.writeFileSync(path.join(project.assetDir(asset.id), file), glb);
  const fit: ModelFit | undefined = prims.texture
    ? { direction: prims.texture.frame.split('/')[1], pitch: prims.texture.pitch, yaw: wrap(prims.texture.yaw - (yawOf(prims.texture.frame.split('/')[1]) ?? 0)), scale: prims.texture.scale, offset: prims.texture.offset, iou: 0, frame: prims.texture.frame, source: 'human' }
    : undefined;
  const record: ModelRecord = { file, source: 'primitives', front: { yaw: 0, source: 'human' }, primitives: { shapes: prims.shapes, ...(prims.texture ? { texture: prims.texture } : {}) }, ...(fit ? { fit } : {}) };
  if (fit) {
    // how well the shapes cover the frame, so the fit's IoU means what it says
    const model = await loadModel(path.join(project.assetDir(asset.id), file));
    const [animation, direction, n] = prims.texture!.frame.split('/');
    const src = await decode(project.listFrameFiles(asset.id, 'raw', animation, direction)[Number(n) - 1]);
    const placed = fittedFrame(project, asset, record, src)!;
    const r = renderView(model, placed.view, placed.frame, { passes: ['mask'] });
    fit.iou = Math.round(iouOf(maskOf(src).alpha, maskOf(r.mask!).alpha) * 1000) / 1000;
  }
  return record;
}
