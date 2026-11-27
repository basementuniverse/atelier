import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import type { Project } from './project.js';
import type { PendingOp } from './db.js';
import type { ProviderName } from './env.js';
import type { AssetRecord, NormalMapConfig } from './schema.js';
import { DEFAULT_STAND_ANIMATION, mergeResults, resultsOf, runOp, saveSource, type OpResult } from './pipeline.js';
import { sha256 } from './proxy.js';
import { modelNormals, modelOf } from './models.js';
import type { Providers } from '../providers/registry.js';
import type { JobState, Provider } from '../providers/provider.js';
import { ReplicateClient } from '../providers/replicate.js';
import { NORMAL_DEFAULTS, depthDefaults, litFrame, normalMap, type NormalOptions } from '../image/normals.js';
import { decode, encode, flipAroundColumn } from '../image/raw.js';
import { contactSheet, type ContactRow } from '../image/sheet.js';

/**
 * normal_map: a recipe on the asset, like its effects. Every normalise rebuilds
 * normals/ for the animations it touched, from the frames before effects (a
 * baked shadow or outline isn't part of the form), so they stay in step with the
 * frames. Variant animations share their source's shapes and aren't stored:
 * export reads the source's normals for them.
 *
 * The depth method measures the form with a paid model, and normalising stays
 * free: normal_map pays for depth, and depth/<frame hash>.png keeps it, so a
 * frame that comes out of a normalise unchanged keeps its depth whatever else
 * moved. A frame with no depth uses the bevel until normal_map is run again,
 * which pays only for those. A flipped direction reads its source's depth.
 */

export type NormalMapOptions = Partial<NormalOptions> & {
  assetId: string;
  method?: 'bevel' | 'depth' | 'model';
  /** depth: pay for these animations only (default: all) */
  animations?: string[];
  provider?: ProviderName;
  timeoutSec?: number;
  remove?: boolean;
};

export type NormalsResult = { frames: number; sheet?: Buffer; op?: OpResult; missing: number };

/** Depth models expect a photo of a scene, at about 518 px: an opaque image, scaled up with no hard pixel steps */
const DEPTH_INPUT_SIZE = 518;

const depthFile = (project: Project, assetId: string, hash: string) => path.join(project.storeDir(assetId, 'depth'), `${hash}.png`);

const optionsOf = (config: NormalMapConfig, size: number): NormalOptions => ({
  ...NORMAL_DEFAULTS,
  ...(config.method === 'depth' ? depthDefaults(size) : {}),
  ...config,
});

/** The stored frames normals are built from, by animation and direction */
function sourceFrames(project: Project, asset: AssetRecord, animation: string): Record<string, string[]> {
  return project.framesOnDisk(asset.id, 'base')[animation] ?? project.framesOnDisk(asset.id, 'frames')[animation] ?? {};
}

/** A frame's depth, if it has been paid for. A flipped direction reads its source's, turned the same way. */
async function depthOf(project: Project, asset: AssetRecord, frames: Record<string, string[]>, direction: string, index: number) {
  const from = asset.mirror[direction];
  const file = frames[from ?? direction]?.[index];
  const stored = file && depthFile(project, asset.id, sha256(fs.readFileSync(file)));
  if (!stored || !fs.existsSync(stored)) return undefined;
  const depth = await decode(stored);
  return from ? flipAroundColumn(depth, asset.pivot.x) : depth;
}

export type NormalsRefresh = { written: number; missing: number };

/** Rebuild the normals of these animations, if the asset has a recipe; `missing` frames have no depth and used the bevel */
export async function refreshNormals(project: Project, assetId: string, animations: string[]): Promise<NormalsRefresh> {
  const asset = project.asset(assetId);
  const result: NormalsRefresh = { written: 0, missing: 0 };
  if (!asset.normalMap) return result;
  const useDepth = asset.normalMap.method === 'depth';
  const useModel = asset.normalMap.method === 'model';
  for (const animation of animations) {
    if (asset.animations[animation]?.derived) continue;
    const frames = sourceFrames(project, asset, animation);
    for (const [direction, files] of Object.entries(frames)) {
      // from the frame itself: a flipped copy's slopes have to face the other way too, which an image flip wouldn't do
      const out = await Promise.all(
        files.map(async (file, i) => {
          const img = await decode(file);
          // rendered directions take the model's own normals; anything else falls back to the bevel
          // a held item's layer (Phase 19) isn't the body: its normals come from its own pixels
          const fromModel = useModel && !asset.animations[animation]?.layer ? await modelNormals(project, asset, animation, direction, img, i) : undefined;
          if (fromModel) return encode(fromModel);
          const depth = useDepth ? await depthOf(project, asset, frames, direction, i) : undefined;
          if (useDepth && !depth) result.missing++;
          return encode(normalMap(img, optionsOf(depth ? asset.normalMap! : { ...asset.normalMap, method: 'bevel' } as NormalMapConfig, Math.max(img.width, img.height)), depth));
        })
      );
      project.writeFrames(asset.id, 'normals', animation, direction, out);
      result.written += out.length;
    }
  }
  return result;
}

/** Ask for the depth of every drawn frame that hasn't got one: one prediction a frame, so a stop or a cap loses nothing */
async function buildDepth(project: Project, providers: Providers, assetId: string, animations: string[], opts: Pick<NormalMapOptions, 'provider' | 'timeoutSec'>): Promise<OpResult> {
  const asset = project.asset(assetId);
  const provider = providers.choose(project, 'depth', opts.provider);
  const asked = new Set<string>();
  const results: OpResult[] = [];
  for (const animation of animations) {
    if (asset.animations[animation]?.derived) continue;
    for (const [direction, files] of Object.entries(sourceFrames(project, asset, animation))) {
      if (asset.mirror[direction]) continue;
      for (const file of files) {
        const png = fs.readFileSync(file);
        const hash = sha256(png);
        if (asked.has(hash) || fs.existsSync(depthFile(project, asset.id, hash))) continue;
        asked.add(hash);
        const { width, height } = await sharp(png).metadata();
        const scale = Math.ceil(DEPTH_INPUT_SIZE / Math.max(width, height));
        const image = await sharp(png).resize(width * scale, height * scale, { kernel: 'lanczos3' }).flatten({ background: '#808080' }).png().toBuffer();
        results.push(
          await runOp(project, providers, {
            asset,
            provider,
            op: 'normal_map_depth',
            kind: 'depth',
            target: { stage: 'depth', animation, direction },
            timeoutSec: opts.timeoutSec ?? 120,
            estimate: provider instanceof ReplicateClient ? provider.estimate(provider.style.depthModel, {}, 1) : undefined,
            note: `${animation}/${direction}: ${path.basename(file)}`,
            affectsExport: false,
            extra: { depth: { hash, width, height } },
            submit: () => provider.estimateDepth!({ image }),
          })
        );
      }
    }
  }
  return results.length ? mergeResults(asset.id, results) : { assetId: asset.id, done: [], pending: [], warnings: [] };
}

/** A finished depth prediction: kept in the frame's own size, under the frame's hash */
export async function importDepth(project: Project, provider: Provider, assetId: string, op: PendingOp, jobs: JobState[]): Promise<string[]> {
  const [result] = await resultsOf(provider, op, jobs);
  if (!result || !op.depth) return [`${op.id}: ${provider.name} returned no depth image`];
  saveSource(project, assetId, op.id, 'depth.png', result.png);
  const { hash, width, height } = op.depth;
  fs.mkdirSync(project.storeDir(assetId, 'depth'), { recursive: true });
  await sharp(result.png).resize(width, height, { fit: 'fill', kernel: 'lanczos3' }).ensureAlpha().png().toFile(depthFile(project, assetId, hash));
  return [];
}

/** One frame per direction beside itself under a light from the top left, the way the style guide lights it */
async function normalSheet(project: Project, asset: AssetRecord): Promise<Buffer> {
  const normals = project.framesOnDisk(asset.id, 'normals');
  const animation = asset.defaultAnimation && normals[asset.defaultAnimation] ? asset.defaultAnimation : normals[DEFAULT_STAND_ANIMATION] ? DEFAULT_STAND_ANIMATION : Object.keys(normals)[0];
  const flipY = asset.normalMap?.flipY ?? false;
  const rows: ContactRow[] = [];
  for (const direction of asset.directions) {
    const files = normals[animation]?.[direction];
    if (!files) continue;
    const colour = project.listFrameFiles(asset.id, 'base', animation, direction)[0] ?? project.listFrameFiles(asset.id, 'frames', animation, direction)[0];
    const [img, map] = await Promise.all([decode(colour), decode(files[0])]);
    const lit = (x: number, y: number) => encode(litFrame(img, map, { x, y, z: 0.7 }, flipY));
    rows.push({
      label: `${animation}/${direction}`,
      note: 'first frame',
      frames: [fs.readFileSync(colour), fs.readFileSync(files[0]), await lit(-0.7, 0.7), await lit(0.7, 0.7), await lit(0, -0.7)],
      captions: ['frame', 'normals', 'light left', 'light right', 'light below'],
    });
  }
  return contactSheet(rows, { title: `${asset.id}: normal map`, smooth: !project.isPixelArt(asset) });
}

/** Set an asset's recipe and build its normals, or take them off */
export async function setNormalMap(project: Project, opts: NormalMapOptions, providers?: Providers): Promise<NormalsResult> {
  const { assetId, remove, animations: only, provider, timeoutSec, ...config } = opts;
  const animations = Object.keys(project.framesOnDisk(assetId, 'frames'));
  if (!remove && !animations.length) throw new Error(`"${assetId}" has no normalised frames. Run normalise_frames first.`);
  if (!remove && (config.method ?? project.asset(assetId).normalMap?.method) === 'depth' && !providers) throw new Error('The depth method needs a provider');
  if (!remove && config.method === 'model') {
    const asset = project.asset(assetId);
    if (!modelOf(project, asset)) throw new Error(`"${assetId}" has no 3D model. Make one with generate_model, or use the bevel or depth method.`);
    if (!Object.values(asset.animations).some(a => a.rendered)) throw new Error(`No directions of "${assetId}" were rendered from its model, so its normals can't come from it. Run generate_rotation { method: 'model' } first.`);
  }
  project.replaceAsset(
    assetId,
    asset => {
      if (remove) delete asset.normalMap;
      else asset.normalMap = { ...asset.normalMap, ...config };
    },
    'normal_map'
  );
  if (remove) {
    fs.rmSync(project.storeDir(assetId, 'normals'), { recursive: true, force: true });
    fs.rmSync(project.storeDir(assetId, 'depth'), { recursive: true, force: true });
    return { frames: 0, missing: 0 };
  }
  const op = project.asset(assetId).normalMap?.method === 'depth' ? await buildDepth(project, providers!, assetId, only ?? animations, { provider, timeoutSec }) : undefined;
  const { written, missing } = await refreshNormals(project, assetId, animations);
  return { frames: written, missing, op, sheet: await normalSheet(project, project.asset(assetId)) };
}
