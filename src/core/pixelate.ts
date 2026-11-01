import type { Project } from './project.js';
import type { AssetRecord, PixelateConfig } from './schema.js';
import { extractPalette, hex, parseHex, quantise, type RGB } from '../image/palette.js';
import { pixelateImage } from '../image/pixelate.js';
import { decode, encode } from '../image/raw.js';

/**
 * pixelate: a recipe on the asset, like its effects. Every normalise turns the
 * frames it writes into pixel art, before palette enforcement and effects, so
 * regenerating keeps the look and raw/ and sources/ stay as they were drawn:
 * taking the recipe off brings the painted frames back.
 *
 * The canvas doesn't change: cells are pixelSize px, so pivots, baselines,
 * attachment points and collision shapes all still hold.
 */

export const DEFAULT_COLOURS = 32;

/** About 64 cells across, where painted art starts to read as pixels; small canvases keep every pixel */
export function defaultPixelSize(asset: Pick<AssetRecord, 'canvas'>): number {
  return Math.max(1, Math.round(Math.max(asset.canvas.width, asset.canvas.height) / 64));
}

/**
 * The colours to snap to: the style guide's palette when there is one,
 * otherwise a palette shared by all the asset's frames. That one is taken from
 * raw/ once and kept on the record, so a colour can't flicker between frames or
 * shift when one animation is normalised again.
 */
export async function pixelatePalette(project: Project, asset: AssetRecord, style: RGB[] | undefined): Promise<RGB[]> {
  if (style?.length) return style;
  const kept = asset.pixelate?.palette?.map(parseHex).filter((c): c is RGB => !!c);
  if (kept?.length) return kept;
  const files = Object.values(project.framesOnDisk(asset.id, 'raw')).flatMap(dirs => Object.values(dirs).flat());
  const colours = extractPalette(await Promise.all(files.map(f => decode(f))), asset.pixelate?.colours ?? DEFAULT_COLOURS);
  if (colours.length) project.updateAsset(asset.id, { pixelate: { palette: colours.map(hex) } });
  return colours;
}

/** Cells on a grid that ends on the baseline and starts at the pivot; tiles keep theirs at the corner, so they still meet */
export async function pixelateFrames(frames: Buffer[], asset: AssetRecord, recipe: PixelateConfig, palette: RGB[]): Promise<Buffer[]> {
  const origin = asset.kind === 'tileset' ? { originX: 0, originY: 0 } : { originX: asset.pivot.x, originY: asset.baselineY + 1 };
  const out: Buffer[] = [];
  for (const f of frames) {
    const cells = pixelateImage(await decode(f), { pixelSize: recipe.pixelSize, ...origin });
    out.push(await encode(palette.length ? quantise(cells, palette).image : cells));
  }
  return out;
}

/** Set, change or take off the recipe, and rebuild the frames. Calling it again takes a new palette from the raw frames. */
export async function setPixelate(
  project: Project,
  opts: { assetId: string; pixelSize?: number; colours?: number; remove?: boolean },
  normalise: (assetId: string) => Promise<unknown>
): Promise<{ recipe?: PixelateConfig; normalised: boolean }> {
  project.replaceAsset(
    opts.assetId,
    asset => {
      if (opts.remove) delete asset.pixelate;
      else asset.pixelate = { pixelSize: opts.pixelSize ?? asset.pixelate?.pixelSize ?? defaultPixelSize(asset), colours: opts.colours ?? asset.pixelate?.colours };
    },
    'pixelate'
  );
  const normalised = Object.keys(project.framesOnDisk(opts.assetId, 'raw')).length > 0;
  if (normalised) await normalise(opts.assetId);
  return { recipe: project.asset(opts.assetId).pixelate, normalised };
}
