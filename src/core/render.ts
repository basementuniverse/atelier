import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import type { Project } from './project.js';
import type { AssetRecord, ModelRecord } from './schema.js';
import { viewOf, type View, type ViewSubject } from './view.js';
import { yawOf } from './directions.js';
import { loadScene, type Scene } from '../../web/render/gltf.js';
import { fitScale, multiply, viewCamera, viewRotation, type Camera } from '../../web/render/camera.js';
import { frontMatrix, groundScene, render, scenePoints, type Pass, type PassImage, type RenderResult, type Texture } from '../../web/render/raster.js';

/**
 * Renders in Node (SPEC §12 Phase 7 step 3), through the same modules the web
 * app uses (web/render/): a model is loaded once, set on the ground, its
 * textures decoded with sharp, and kept while its file is unchanged.
 */

export type LoadedModel = {
  file: string;
  scene: Scene;
  textures: (Texture | null)[];
  /** reach from the ground point, model units */
  radius: number;
  /** width, height, depth of its box, model units */
  size: number[];
  warnings: string[];
};

const cache = new Map<string, { key: string; model: LoadedModel }>();
const CACHE_SIZE = 6;

/** A GLB, set on the ground, with its textures decoded. Cached by path, size and mtime. */
export async function loadModel(file: string): Promise<LoadedModel> {
  const stat = fs.statSync(file);
  const key = `${stat.size}:${stat.mtimeMs}`;
  const hit = cache.get(file);
  if (hit?.key === key) {
    cache.delete(file);
    cache.set(file, hit);
    return hit.model;
  }
  const scene = loadScene(fs.readFileSync(file));
  if (!scene.meshes.length) throw new Error(`${path.basename(file)} has no triangle meshes to render`);
  const { radius, size } = groundScene(scene);
  const warnings = [...scene.warnings];
  const textures: (Texture | null)[] = [];
  for (const [i, img] of scene.images.entries()) {
    if (!img) {
      textures.push(null);
      continue;
    }
    try {
      const { data, info } = await sharp(Buffer.from(img.bytes)).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
      textures.push({ width: info.width, height: info.height, data });
    } catch (e) {
      warnings.push(`Texture ${i} (${img.mimeType}) couldn't be decoded: ${e instanceof Error ? e.message : e}`);
      textures.push(null);
    }
  }
  const model: LoadedModel = { file, scene, textures, radius, size, warnings };
  cache.set(file, { key, model });
  while (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value!);
  return model;
}

/** The asset's model file, absolute */
export function modelPath(project: Project, asset: Pick<AssetRecord, 'id'>, model: Pick<ModelRecord, 'file'>): string {
  return path.resolve(project.assetDir(asset.id), model.file);
}

/** The style guide's light (a word like top-left) as a camera-space direction pointing at it */
export function lightVector(word: string): number[] {
  const w = word.toLowerCase();
  const x = /left/.test(w) ? -1 : /right/.test(w) ? 1 : 0;
  const y = /top|above|up/.test(w) ? 1 : /bottom|below/.test(w) ? -0.6 : 0.3;
  return [x, y, 1];
}

export type Frame = {
  /** image size, px */
  width: number;
  height: number;
  /** px per model unit */
  scale: number;
  /** where the ground point lands, px (pixel edges are integers) */
  origin: { x: number; y: number };
};

/**
 * The asset's working canvas (canvas × workingScale) with the ground point on
 * the pivot and the baseline, at a scale in canvas px per model unit.
 */
export function assetFrame(project: Project, asset: AssetRecord, scale: number): Frame {
  const ws = project.styleGuide().resolution.workingScale;
  return {
    width: Math.round(asset.canvas.width * ws),
    height: Math.round(asset.canvas.height * ws),
    scale: scale * ws,
    origin: { x: (asset.pivot.x + 0.5) * ws, y: (asset.baselineY + 1) * ws },
  };
}

export type ModelView = Partial<View> & {
  /** the figure's yaw on screen (the direction's), before the model's front.yaw */
  yaw: number;
};

export function cameraFor(model: LoadedModel, view: View & { yaw: number }, frame: Frame): Camera {
  return viewCamera({ ...view, width: frame.width, height: frame.height, scale: frame.scale, origin: frame.origin, radius: model.radius });
}

const lifted = new WeakMap<Texture, Map<number, Texture>>();

/**
 * Textures with their colours raised to a power (below 1 lifts them). Some
 * generators bake a de-lit albedo that reads far darker than the painting it
 * came from (QA: TRELLIS.2's skin came out dark brown against a light tan
 * still; the renderer itself does no colour conversion), so model_fit_view
 * measures a gamma that brings the render's colours to the still's.
 */
export function texturesWithGamma(textures: (Texture | null)[], gamma?: number): (Texture | null)[] {
  if (!gamma || Math.abs(gamma - 1) < 1e-3) return textures;
  const lut = Uint8Array.from({ length: 256 }, (_, v) => Math.round(255 * Math.pow(v / 255, gamma)));
  return textures.map(t => {
    if (!t) return t;
    let byGamma = lifted.get(t);
    if (!byGamma) lifted.set(t, (byGamma = new Map()));
    const hit = byGamma.get(gamma);
    if (hit) return hit;
    const data = Buffer.alloc(t.data.length);
    for (let i = 0; i < t.data.length; i += 4) {
      data[i] = lut[t.data[i]];
      data[i + 1] = lut[t.data[i + 1]];
      data[i + 2] = lut[t.data[i + 2]];
      data[i + 3] = t.data[i + 3];
    }
    const out = { width: t.width, height: t.height, data };
    byGamma.set(gamma, out);
    return out;
  });
}

/** Render passes of a model at a view and frame. `frontYaw` turns the model to face s first; `gamma` lifts its textures (model.colour). */
export function renderView(
  model: LoadedModel,
  view: View & { yaw: number },
  frame: Frame,
  opts: { passes?: Pass[]; frontYaw?: number; supersample?: number; light?: number[]; ambient?: number; gamma?: number } = {}
): RenderResult {
  return render(model.scene, cameraFor(model, view, frame), {
    passes: opts.passes ?? ['colour'],
    textures: texturesWithGamma(model.textures, opts.gamma),
    model: frontMatrix(opts.frontYaw ?? 0),
    supersample: opts.supersample,
    light: opts.light ? { direction: opts.light, ambient: opts.ambient } : undefined,
  });
}

/**
 * One scale, in px per model unit, that fits the model inside a frame from
 * every one of these views, with the ground point fixed.
 */
export function sharedScale(model: LoadedModel, views: { pitch: number; yaw: number }[], frame: Omit<Frame, 'scale'>, frontYaw = 0, fill = 0.9): number {
  return fitScale(scenePoints(model.scene, frontMatrix(frontYaw)), views, { ...frame, fill });
}

/**
 * The model's shadow on the ground (Phase 14, drop_shadow { shape: 'model' }):
 * every vertex slid down the light onto y = 0, rendered as a mask from the same
 * camera. The light is in camera space, as the lit pass takes it, so the shadow
 * falls the same way on screen in every direction.
 */
export function renderShadow(model: LoadedModel, view: View & { yaw: number }, frame: Frame, opts: { frontYaw?: number; light?: number[]; supersample?: number } = {}): PassImage {
  const front = frontMatrix(opts.frontYaw ?? 0);
  const m = multiply(viewRotation(view.pitch, view.yaw), front);
  const lc = opts.light ?? [-0.5, 0.6, 0.62];
  // camera space to the model's own: the transpose of its rotation (column-major)
  let l = [0, 1, 2].map(i => m[i * 4] * lc[0] + m[i * 4 + 1] * lc[1] + m[i * 4 + 2] * lc[2]);
  const len = Math.hypot(l[0], l[1], l[2]) || 1;
  l = l.map(v => v / len);
  // a light near the horizon throws shadows off the canvas: no lower than about 15°
  const ly = Math.max(l[1], 0.26);
  const meshes = model.scene.meshes.map(mesh => {
    const p = mesh.positions;
    const flat = new Float32Array(p.length);
    for (let i = 0; i < p.length; i += 3) {
      const t = p[i + 1] / ly;
      flat[i] = p[i] - t * l[0];
      flat[i + 1] = 0;
      flat[i + 2] = p[i + 2] - t * l[2];
    }
    return { ...mesh, positions: flat };
  });
  return render({ ...model.scene, meshes }, cameraFor(model, view, frame), { passes: ['mask'], model: front, supersample: opts.supersample }).mask!;
}

export async function passPng(img: PassImage): Promise<Buffer> {
  return sharp(Buffer.from(img.data.buffer, img.data.byteOffset, img.data.byteLength), { raw: { width: img.width, height: img.height, channels: 4 } })
    .png({ compressionLevel: 9 })
    .toBuffer();
}

/** A pass as a PNG to show: the mask white on black (as a transparent white figure it looks blank on a white page) */
export async function shownPng(pass: Pass, img: PassImage): Promise<Buffer> {
  const png = await passPng(img);
  return pass === 'mask' ? sharp(png).flatten({ background: '#000000' }).png().toBuffer() : png;
}

/** The view to render one of an asset's directions at: its camera (style.views, by kind and asset) with the direction's yaw */
export function directionView(project: Project, asset: ViewSubject | undefined, direction: string, override: Partial<View> = {}): View & { yaw: number } {
  const yaw = yawOf(direction);
  if (yaw === undefined) throw new Error(`Direction "${direction}" has no yaw: name it by the compass (s, sw, w …), as yNNN, or pass yaw.`);
  return { ...viewOf(project.styleGuide(), asset), ...override, yaw };
}

/** Whether supersampling suits the style: pixel art keeps hard edges */
export function defaultSupersample(project: Project): number {
  return project.styleGuide().render === 'pixel' ? 1 : 3;
}
