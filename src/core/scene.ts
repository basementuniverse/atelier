import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import type { Project } from './project.js';
import type { Providers } from '../providers/registry.js';
import type { ProviderName } from './env.js';
import type { AssetRecord } from './schema.js';
import { runOp, type OpResult } from './pipeline.js';
import { listLayerSets, resolveImage } from './layers.js';
import { modelOf } from './models.js';
import { sha256 } from './proxy.js';
import { blank, decode, encode } from '../image/raw.js';

/**
 * Scenes (SPEC §12 Phase 17): a mockup as a level's layout. The props cut
 * from it keep where they stood (asset.placement), and the scene exports as a
 * layout item; a fully opaque mockup can be matted before cutting; and the
 * props can be built in 3D together, laid out as in the mockup (SAM 3D).
 */

/** The props cut from a scene, in draw order */
export function scenePlacements(project: Project, sceneId: string): AssetRecord[] {
  return project
    .listAssets()
    .filter(a => a.placement?.scene === sceneId)
    .sort((a, b) => a.placement!.z - b.placement!.z || a.placement!.y - b.placement!.y || a.id.localeCompare(b.id));
}

export type SceneLayout = {
  scene: string;
  /** the scene in game px */
  width: number;
  height: number;
  /** each prop: where its pivot goes in the scene (game px), its sprite's content name, and its draw order */
  objects: { id: string; sprite: string; x: number; y: number; z: number }[];
};

/**
 * The layout a game draws: game px are the mockup's px × the scale the props
 * were cut at ÷ the working scale. tile-map has no object layers, so this is
 * a JSON content item of its own, drawn in tile-map's render hooks or by the
 * game's own scene code.
 */
export function sceneLayout(project: Project, sceneId: string): SceneLayout {
  const scene = project.asset(sceneId);
  const ws = project.styleGuide().resolution.workingScale;
  const props = scenePlacements(project, sceneId);
  const scale = props[0]?.placement?.scale ?? 1;
  const round = (v: number) => Math.round(v * 100) / 100;
  return {
    scene: scene.id,
    width: round((scene.canvas.width * ws * scale) / ws),
    height: round((scene.canvas.height * ws * scale) / ws),
    objects: props.map(p => {
      const pl = p.placement!;
      return { id: p.id, sprite: `${p.id}-sprite`, x: round((pl.x * pl.scale) / ws), y: round((pl.y * pl.scale) / ws), z: pl.z };
    }),
  };
}

/** Write the layout beside the scene's export: exports/<scene>/<scene>-layout.json */
export function writeSceneLayout(project: Project, sceneId: string): { file: string; layout: SceneLayout } {
  const layout = sceneLayout(project, sceneId);
  const dir = path.join(project.exportDir(), sceneId);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${sceneId}-layout.json`);
  fs.writeFileSync(file, JSON.stringify(layout, null, 2) + '\n');
  return { file, layout };
}

// -----------------------------------------------------------------------------
// Matting a whole mockup
// -----------------------------------------------------------------------------

/** Is an image fully opaque (nothing for extract_objects to separate)? */
export async function isOpaque(png: Buffer): Promise<boolean> {
  const img = await decode(png);
  for (let i = 3; i < img.data.length; i += 4) if (img.data[i] < 250) return false;
  return true;
}

/**
 * Background removal on a whole mockup, kept as a one-layer set (layers/<genId>/),
 * so extract_objects reads it as it reads decompose_layers' sets: separate
 * objects without paying for layers.
 */
export async function matteScene(project: Project, providers: Providers, opts: { assetId: string; image?: string; provider?: ProviderName; timeoutSec?: number }): Promise<OpResult> {
  const asset = project.asset(opts.assetId);
  const source = resolveImage(project, asset, opts.image);
  const png = await sharp(source.png).ensureAlpha().png().toBuffer();
  const meta = await sharp(png).metadata();
  const provider = providers.choose(project, 'remove-background', opts.provider);
  return runOp(project, providers, {
    asset,
    provider,
    op: 'extract_objects',
    kind: 'layers',
    target: { stage: 'layers' },
    timeoutSec: opts.timeoutSec ?? 300,
    note: `${source.label} matted (one layer, for extract_objects)`,
    extra: { source: { file: source.file, width: meta.width!, height: meta.height! }, layerCount: 1, matte: true },
    submit: () => provider.removeBackground!({ image: png, size: { width: meta.width!, height: meta.height! }, hint: asset.description }),
  });
}

/** The latest matte of an asset's image, as a layers: reference */
export function latestMatte(project: Project, assetId: string): string | undefined {
  const set = listLayerSets(project, assetId)
    .filter(s => s.matte)
    .pop();
  return set ? `layers:${set.genId}/1` : undefined;
}

// -----------------------------------------------------------------------------
// Scenes in 3D: a blockout
// -----------------------------------------------------------------------------

/**
 * Each prop's mask in the scene's image: its layer's alpha inside its box (its
 * own layer is mostly itself), or the box itself when the layer is gone.
 */
async function propMask(project: Project, scene: AssetRecord, prop: AssetRecord, size: { width: number; height: number }): Promise<Buffer> {
  const pl = prop.placement!;
  const mask = blank(size.width, size.height);
  let layer: Awaited<ReturnType<typeof decode>> | undefined;
  try {
    if (pl.source) layer = await decode(resolveImage(project, scene, pl.source).png);
  } catch {
    layer = undefined;
  }
  const { left, top, width, height } = pl.bbox;
  for (let y = Math.max(0, top); y < Math.min(size.height, top + height); y++) {
    for (let x = Math.max(0, left); x < Math.min(size.width, left + width); x++) {
      const i = (y * size.width + x) * 4;
      const on = layer && layer.width === size.width && layer.height === size.height ? layer.data[i + 3] > 127 : true;
      if (!on) continue;
      mask.data[i] = mask.data[i + 1] = mask.data[i + 2] = 255;
      mask.data[i + 3] = 255;
    }
  }
  return encode(mask);
}

/**
 * The scene's props built in 3D at once, laid out as the mockup shows them
 * (SAM 3D Objects with one mask per prop, fal): the scene gets the whole
 * blockout as its model, each prop its own object with its pose. Paid.
 */
export async function sceneBlockout(project: Project, providers: Providers, opts: { assetId: string; props?: string[]; seed?: number; timeoutSec?: number }): Promise<OpResult> {
  const scene = project.asset(opts.assetId);
  if (scene.kind !== 'scene') throw new Error(`"${scene.id}" is a ${scene.kind}, not a scene`);
  const placed = scenePlacements(project, scene.id);
  const props = opts.props?.length ? opts.props.map(id => placed.find(p => p.id === id) ?? (() => { throw new Error(`"${id}" wasn't cut from ${scene.id}`); })()) : placed;
  if (!props.length) throw new Error(`No props were cut from ${scene.id} with their positions: extract_objects { assetId: "${scene.id}" } first`);
  const source = resolveImage(project, scene, undefined);
  const png = await sharp(source.png).ensureAlpha().png().toBuffer();
  const img = await decode(png);
  const masks = await Promise.all(props.map(p => propMask(project, scene, p, img)));
  const provider = providers.choose(project, 'model', 'fal');
  if (!provider.imageTo3d) throw new Error(`${provider.name} makes no models`);
  return runOp(project, providers, {
    asset: scene,
    provider,
    op: 'scene_blockout',
    kind: 'model',
    target: { stage: 'raw' },
    timeoutSec: opts.timeoutSec ?? 600,
    affectsExport: false,
    note: `${props.length} prop(s) in 3D, laid out: ${props.map(p => p.id).join(', ')}`,
    extra: { model3d: { name: 'sam3d', fromHash: sha256(png), direction: 'default', blockout: props.map(p => p.id) } },
    submit: () => provider.imageTo3d!({ image: png, masks, model: 'sam3d', seed: opts.seed }),
  });
}

/** What a scene has in 3D: its blockout and which props got their own model from it */
export function blockoutState(project: Project, sceneId: string): { scene?: string; props: string[] } {
  const scene = project.asset(sceneId);
  const record = modelOf(project, scene);
  const genId = record?.genId;
  return { scene: record?.file, props: genId ? scenePlacements(project, sceneId).filter(p => p.model?.genId === genId).map(p => p.id) : [] };
}
