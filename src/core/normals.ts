import fs from 'node:fs';
import type { Project } from './project.js';
import type { AssetRecord, NormalMapConfig } from './schema.js';
import { DEFAULT_STAND_ANIMATION } from './pipeline.js';
import { NORMAL_DEFAULTS, litFrame, normalMap, type NormalOptions } from '../image/normals.js';
import { decode, encode } from '../image/raw.js';
import { contactSheet, type ContactRow } from '../image/sheet.js';

/**
 * normal_map: a recipe on the asset, like its effects. Every normalise rebuilds
 * normals/ for the animations it touched, from the frames before effects (a
 * baked shadow or outline isn't part of the form), so they stay in step with the
 * frames. Variant animations share their source's shapes and aren't stored:
 * export reads the source's normals for them.
 */

export type NormalMapOptions = Partial<NormalOptions> & { assetId: string; remove?: boolean };

const optionsOf = (config: NormalMapConfig): NormalOptions => ({ ...NORMAL_DEFAULTS, ...config });

/** Rebuild the normals of these animations, if the asset has a recipe; returns the frames written */
export async function refreshNormals(project: Project, assetId: string, animations: string[]): Promise<number> {
  const asset = project.asset(assetId);
  if (!asset.normalMap) return 0;
  const options = optionsOf(asset.normalMap);
  const frames = project.framesOnDisk(asset.id, 'frames');
  const base = project.framesOnDisk(asset.id, 'base');
  let written = 0;
  for (const animation of animations) {
    if (asset.animations[animation]?.derived) continue;
    for (const [direction, files] of Object.entries(base[animation] ?? frames[animation] ?? {})) {
      // from the frame itself: a flipped copy's slopes have to face the other way too, which an image flip wouldn't do
      const out = await Promise.all(files.map(async file => encode(normalMap(await decode(file), options))));
      project.writeFrames(asset.id, 'normals', animation, direction, out);
      written += out.length;
    }
  }
  return written;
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
  return contactSheet(rows, { title: `${asset.id}: normal map`, smooth: project.styleGuide().render !== 'pixel' });
}

/** Set an asset's recipe and build its normals, or take them off */
export async function setNormalMap(project: Project, opts: NormalMapOptions): Promise<{ frames: number; sheet?: Buffer }> {
  const { assetId, remove, ...config } = opts;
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
    return { frames: 0 };
  }
  const animations = Object.keys(project.framesOnDisk(assetId, 'frames'));
  if (!animations.length) throw new Error(`"${assetId}" has no normalised frames. Run normalise_frames first.`);
  const frames = await refreshNormals(project, assetId, animations);
  return { frames, sheet: await normalSheet(project, project.asset(assetId)) };
}
