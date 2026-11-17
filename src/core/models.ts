import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import type { Project } from './project.js';
import type { JobState, Provider } from '../providers/provider.js';
import type { Providers } from '../providers/registry.js';
import type { ProviderName } from './env.js';
import type { PendingOp } from './db.js';
import type { AssetRecord, ModelFit, ModelPrimitive, ModelRecord } from './schema.js';
import { DEFAULT_STAND_ANIMATION, applyMirror, buildPrompt, ensureAnimation, mergeResults, runOp, saveSource, type OpResult } from './pipeline.js';
import { largestSource, sha256 } from './proxy.js';
import { readFrameRef } from './references.js';
import { defaultMirror, directionsToGenerate, resolveDirections, wrap, yawOf } from './directions.js';
import { viewOf, type View } from './view.js';
import {
  assetFrame,
  defaultSupersample,
  directionView,
  lightVector,
  loadModel,
  modelPath,
  passPng,
  renderView,
  sharedScale,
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
  const file = path.relative(project.assetDir(asset.id), path.resolve(project.root, glb.file));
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
  /** the same subject from behind: Ludo prop only */
  backImage?: string;
  provider?: ProviderName;
  /** fal: trellis-2 (default), hunyuan3d, sam3d or an endpoint id; Ludo: prop (default), hero */
  model?: string;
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
  let input: Buffer;
  if (opts.image) input = readFrameRef(project, asset, opts.image);
  else {
    const still = project.listFrameFiles(asset.id, 'raw', animation, from)[0];
    if (!still) throw new Error(`No raw/${animation}/${from} image to model. Generate or import it first, or pass image.`);
    input = fs.readFileSync(still);
  }
  const fromHash = sha256(input);
  const image = opts.image ? await sharp(input).png().toBuffer() : await largestSource(project, asset, input, warnings, MODEL_SOURCE_ADVICE);
  if (await opaqueBorder(image)) warnings.push("The image's background isn't transparent, so the model may include it. remove_background first if it does.");
  const back = opts.backImage ? await sharp(readFrameRef(project, asset, opts.backImage)).png().toBuffer() : undefined;
  if (back && provider.name !== 'ludo') throw new Error('Only Ludo\'s prop model takes a back image. Pass provider "ludo", or leave backImage out.');
  if (yawOf(from) !== 0 && !opts.image) warnings.push(`"${from}" isn't a front view. Generators take the image as the front, so set the front on the Model page or run model_fit_view, which finds it.`);
  const name = opts.model ?? (provider.name === 'ludo' ? 'prop' : project.styleGuide().providerStyle.fal.model);
  const mask = name === 'sam3d' ? await alphaMask(image) : undefined;

  const result = await runOp(project, providers, {
    asset,
    provider,
    op: 'generate_model',
    kind: 'model',
    estimate: provider.estimateModel?.(name),
    timeoutSec: opts.timeoutSec ?? 600,
    note: `${name} model of ${opts.image ?? `${animation}/${from}`}`,
    affectsExport: false,
    extra: { model3d: { name, fromHash, direction: from } },
    onSubmitted: (_sub, genId) => saveSource(project, asset.id, genId, 'input.png', image),
    submit: () => provider.imageTo3d!({ image, backImage: back, model: name, mask, prompt: asset.description }),
  });
  const done = { ...result, warnings: [...warnings, ...result.warnings] };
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
  project.saveAsset({
    ...asset,
    model: {
      file: `models/${op.id}.glb`,
      source: `${provider.name}:${info?.name ?? 'model'}`,
      fromHash: info?.fromHash,
      genId: op.id,
      front: { yaw: 0, source: 'default' },
      ...(result.pose ? { pose: result.pose } : {}),
    },
  });
  try {
    const loaded = await loadModel(path.join(dir, `${op.id}.glb`));
    return loaded.warnings.map(w => `${op.id}: ${w}`);
  } catch (e) {
    return [`${op.id}: the GLB came back but can't be read: ${e instanceof Error ? e.message : e}`];
  }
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
  const view = { ...viewOf(project.styleGuide()), ...(opts.pitch !== undefined ? { pitch: opts.pitch } : {}) };
  const size = opts.size ?? 160;
  const frame = squareFrame(model, view, record.front.yaw, size);
  const light = lightVector(project.styleGuide().light.direction);
  const frames: Buffer[] = [];
  for (const d of SHEET_DIRECTIONS) {
    const r = renderView(model, { ...view, yaw: yawOf(d)! }, frame, { passes: ['lit'], frontYaw: record.front.yaw, supersample: 2, light });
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
export async function fitModelView(project: Project, opts: FitOptions): Promise<FitResult> {
  const { asset, record, model } = await assetModel(project, opts.assetId);
  const warnings: string[] = [];
  const animation = opts.animation ?? DEFAULT_STAND_ANIMATION;
  const direction = opts.direction ?? record.fit?.direction ?? (asset.directions.includes('s') ? 's' : asset.directions[0]);
  const dirYaw = yawOf(direction);
  if (dirYaw === undefined) throw new Error(`Direction "${direction}" has no yaw to fit from.`);
  const files = project.listFrameFiles(asset.id, 'raw', animation, direction);
  const file = files[(opts.frame ?? 1) - 1];
  if (!file) throw new Error(`No raw/${animation}/${direction} frame ${opts.frame ?? 1} to fit to.`);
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

  const prior = dirYaw + record.front.yaw;
  const keep = opts.keepFront || record.front.source === 'human';
  const yaws = keep ? range(prior - 30, prior + 30, 10) : range(prior, prior + 345, 15);
  const pitches = opts.pitch !== undefined ? [opts.pitch] : range(0, 80, 10);
  let best: Candidate | undefined;
  for (const yaw of yaws) for (const pitch of pitches) {
    const c = evaluate(small, smallBox, pitch, wrap(yaw));
    if (!best || c.score > best.score) best = c;
  }
  // refine round the best
  for (const step of [5, 2.5, 1]) {
    const around = best!;
    for (const dy of [-step, 0, step]) for (const dp of opts.pitch !== undefined ? [0] : [-step, 0, step]) {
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

  // the turn beyond the direction's own yaw: whole quarter-turns are the generator's, the rest the artist's
  const residual = wrap(fine.yaw - dirYaw);
  let front = record.front;
  if (!keep) {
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
  if (fit.iou < 0.8) warnings.push(`The best fit only overlaps the source by ${Math.round(fit.iou * 100)}%: the model may not match the image (check the overlay), or the image is cropped or posed differently.`);
  if (best!.colour > 0.5) warnings.push("The colours don't agree well at the best view, so front and back may be swapped: check the sheet, and set the front on the Model page if so.");
  saveModel(project, asset.id, m => ({ ...m, fit, front }), 'model_fit_view');
  return { fit, front, sheet: await modelSheet(project, asset.id), warnings };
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
  const r = renderView(model, placed.view, placed.frame, { passes: ['colour'], frontYaw: record.front.yaw, supersample: 2 });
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
  const base = viewOf(project.styleGuide());
  const yaw = opts.yaw ?? (opts.direction ? yawOf(opts.direction) : 0);
  if (yaw === undefined) throw new Error(`Direction "${opts.direction}" has no yaw: pass yaw.`);
  const view = { ...base, ...(opts.pitch !== undefined ? { pitch: opts.pitch } : {}), ...(opts.mode ? { mode: opts.mode } : {}), ...(opts.fov ? { fov: opts.fov } : {}), yaw };
  const frame = opts.size ? squareFrame(model, view, record.front.yaw, opts.size) : assetFrame(project, asset, assetScale(project, asset, record, model));
  const passes = opts.passes ?? ['colour'];
  const r = renderView(model, view, frame, { passes, frontYaw: record.front.yaw, supersample: opts.supersample ?? defaultSupersample(project), light: lightVector(project.styleGuide().light.direction) });
  const images: { pass: Pass; png: Buffer }[] = [];
  for (const pass of passes) images.push({ pass, png: await passPng(r[pass]!) });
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
  const view = viewOf(project.styleGuide());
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
  const scale = opts.scale ?? assetScale(project, asset, record, model);
  const frame = assetFrame(project, asset, scale);
  const supersample = opts.supersample ?? (output === 'direct' && project.styleGuide().render === 'pixel' ? 1 : 3);
  const warnings: string[] = [];
  const renders = new Map<string, PassImage>();
  for (const d of directions) {
    const r = renderView(model, directionView(project, d), frame, { passes: ['colour'], frontYaw: record.front.yaw, supersample });
    const img = r.colour!;
    if (touchesEdge(img)) warnings.push(`${d}: the model reaches the edge of the canvas and is cut off. Its ground point sits on the pivot, and at a pitch the near side reaches below it: move the pivot and baseline up (asset_update) or make the canvas bigger, or pass a smaller scale.`);
    renders.set(d, img);
  }
  const existing = project.asset(asset.id).animations[animation]?.rendered;
  const rendered = {
    directions: [...new Set([...(existing && existing.model === record.file ? existing.directions : []), ...directions])],
    output,
    scale,
    model: record.file,
  };

  if (output !== 'redraw') {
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
      note: `${animation}: ${directions.join(', ')} rendered from ${record.file} (${output}, ${round2(scale)} px a unit, pitch ${viewOf(project.styleGuide()).pitch}°)`,
      outputs: directions.map(d => project.rel(project.stageDir(asset.id, 'raw', animation, d))),
    });
    return { assetId: asset.id, done: [], pending: [], warnings };
  }

  // redraw: each render repainted in the source's style by an edit model, then laid back on the render's outline
  const provider = providers.choose(project, 'edit', opts.provider);
  const style = await redrawStyleImage(project, asset, record, opts.styleImage, warnings);
  ensureAnimation(project, asset.id, animation, 1);
  project.updateAsset(asset.id, { animations: { [animation]: { rendered } } });
  const results: OpResult[] = [];
  const deadline = Date.now() + (opts.timeoutSec ?? 300) * 1000;
  for (const [d, img] of renders) {
    // providers draw large: send the render big, nearest so its outline stays exact
    const factor = Math.max(1, Math.ceil(1024 / Math.max(img.width, img.height)));
    const renderPng = await passPng(img);
    const big = await sharp(renderPng).resize(img.width * factor, img.height * factor, { kernel: 'nearest' }).png().toBuffer();
    const prompt = `Repaint the first image in the art style of the second image: same object, same outline, shape, proportions, pose and viewing angle as the first image, only the rendering style changed to match the second image. Transparent background. Subject: ${buildPrompt(project, asset)}`;
    const r = await runOp(project, providers, {
      asset,
      provider,
      op: 'generate_rotation',
      kind: 'redraw',
      target: { stage: 'raw', animation, direction: d },
      timeoutSec: Math.max(0, Math.round((deadline - Date.now()) / 1000)),
      note: `${animation}/${d}: model render redrawn in the source's style`,
      extra: { redraw: { animation, direction: d, width: img.width, height: img.height } },
      onSubmitted: (_sub, genId) => void saveSource(project, asset.id, genId, 'render.png', renderPng),
      submit: () => provider.editImage!({ image: big, size: { width: img.width * factor, height: img.height * factor }, prompt, reference: style, transparent: true }),
    }).catch(e => {
      if (!results.length) throw e;
      warnings.push(`${d}: ${e instanceof Error ? e.message : e}; the directions after it weren't sent.`);
      return undefined;
    });
    if (!r) break;
    results.push(r);
  }
  return mergeResults(asset.id, [...results, { assetId: asset.id, done: [], pending: [], warnings }]);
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
  const placed = await placeOnRender(images[0].png, await decode(renderFile));
  project.writeFrames(assetId, 'raw', info.animation, info.direction, [await encode(placed.image)]);
  await applyMirror(project, project.asset(assetId), 'raw', info.animation);
  const warnings: string[] = [];
  if (placed.iou < REDRAW_IOU_WARN) {
    warnings.push(`${info.animation}/${info.direction}: the redraw's outline overlaps its render by only ${Math.round(placed.iou * 100)}% (below ${REDRAW_IOU_WARN * 100}%), so its shape or size may differ from the other directions. Check it, and redraw it again or use output "direct" for it.`);
  }
  return warnings;
}

/** Scale a picture's figure into another's box (by height, centred, standing on its bottom) on a canvas the size of the second */
export async function placeOnRender(png: Buffer, render: Rgba): Promise<{ image: Rgba; iou: number }> {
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
    .resize(w, h, { kernel: 'lanczos3', fit: 'fill' })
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
    pass = renderView(model, directionView(project, from), working, { passes: ['normals'], frontYaw: record.front.yaw, supersample: 2 }).normals;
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
      if (edit.fit === null) delete m.fit;
      else if (edit.fit) {
        const base = m.fit ?? { direction: 's', pitch: viewOf(project.styleGuide()).pitch, yaw: 0, scale: 1, offset: [0, 0], iou: 0 };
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
