import fs from 'node:fs';
import path from 'node:path';
import type { Project } from './project.js';
import type { AssetRecord } from './schema.js';
import { generatedDirections } from './directions.js';
import { DEFAULT_STAND_ANIMATION } from './pipeline.js';
import { alphaBBox, blank, blit, decode, encode, type Rgba } from '../image/raw.js';

/**
 * Phase 21: drawing one asset in another's style. `styleFrom` names the
 * asset whose style to copy: its id, or "<id>/<animation>/<direction>" for one
 * still. PixelLab takes it as its character (style_character_id) for a new
 * character, and as style pictures (/generate-with-style-v2) for an image;
 * other providers get its stills as style references.
 */
export type StyleSource = { asset: AssetRecord; animation: string; directions: string[] };

const DIAGONAL = new Set(['sw', 'se', 'nw', 'ne']);

export function parseStyleFrom(project: Project, spec: string): StyleSource {
  const [id, animation, direction] = spec.split('/');
  if (!project.hasAsset(id)) throw new Error(`styleFrom: no asset "${id}". Give an asset id, or "<id>/<animation>/<direction>" for one still.`);
  const asset = project.asset(id);
  const anim = animation || asset.defaultAnimation || DEFAULT_STAND_ANIMATION;
  const dirs = direction ? [direction] : generatedDirections(asset.directions, asset.mirror);
  if (direction && !asset.directions.includes(direction)) throw new Error(`styleFrom: "${id}" has no direction "${direction}"`);
  return { asset, animation: anim, directions: dirs };
}

/** The stills of a style source in raw/, the front first, at most `max` */
export function styleStills(project: Project, src: StyleSource, max = 4): Buffer[] {
  const order = [...src.directions].sort((a, b) => (a === 's' ? -1 : b === 's' ? 1 : 0));
  const out: Buffer[] = [];
  for (const d of order) {
    const file = project.listFrameFiles(src.asset.id, 'raw', src.animation, d)[0];
    if (file) out.push(fs.readFileSync(file));
    if (out.length >= max) break;
  }
  if (!out.length) throw new Error(`styleFrom: "${src.asset.id}" has no ${src.animation} stills in raw/ yet.`);
  return out;
}

/**
 * The PixelLab character behind an asset, for style_character_id, and the
 * size its figure takes: seen live, a new character's image_size must be at
 * least that ("The selected style character is 34x68 cropped to content …"),
 * or the job fails, for free. Measured on PixelLab's own rotations in
 * sources/ when they're there, else on the asset's raw stills.
 */
export async function styleCharacter(project: Project, spec: string): Promise<{ characterId: string; content?: { width: number; height: number }; warnings: string[] }> {
  const src = parseStyleFrom(project, spec.split('/')[0]);
  const warnings: string[] = [];
  const characterId = src.asset.provider.pixellab?.characterId;
  if (!characterId) {
    throw new Error(`styleFrom: "${src.asset.id}" has no PixelLab character, so PixelLab can't draw in its style by id. Make it with generate_character on PixelLab first, or pass styleReferences with its stills instead.`);
  }
  if (!generatedDirections(src.asset.directions, src.asset.mirror).some(d => DIAGONAL.has(d))) {
    warnings.push(`"${src.asset.id}" looks like a 4-direction character; PixelLab's style character must have 8, and refuses one that doesn't.`);
  }
  const images: Rgba[] = [];
  const done = project
    .db()
    .jobs({ assetId: src.asset.id, status: 'done' })
    .filter(r => r.provider === 'pixellab' && r.op.kind === 'character' && r.op.characterId === characterId);
  for (const row of done) {
    const dir = project.sourcesDir(src.asset.id, row.id);
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir).filter(f => /^(north|south|east|west)(-(east|west))?\.png$/.test(f))) images.push(await decode(path.join(dir, f)));
  }
  if (!images.length) {
    for (const d of generatedDirections(src.asset.directions, src.asset.mirror)) {
      const file = project.listFrameFiles(src.asset.id, 'raw', src.animation, d)[0];
      if (file) images.push(await decode(file));
    }
  }
  let content: { width: number; height: number } | undefined;
  for (const img of images) {
    const box = alphaBBox(img);
    if (!box) continue;
    const w = box.right - box.left + 1;
    const h = box.bottom - box.top + 1;
    content = { width: Math.max(content?.width ?? 0, w), height: Math.max(content?.height ?? 0, h) };
  }
  return { characterId, content, warnings };
}

/**
 * A style picture brought to a side × side square at its own pixel size, so
 * /generate-with-style-v2 (whose output is as wide as its largest style image)
 * draws at the target's size without rescaling the style: the figure is
 * centred, and cropped round its middle when it's bigger than the square.
 */
export async function framedForStyle(png: Buffer, side: number): Promise<Buffer> {
  const img = await decode(png);
  const box = alphaBBox(img);
  const out = blank(side, side);
  if (!box) return encode(out);
  const cx = (box.left + box.right + 1) / 2;
  const cy = (box.top + box.bottom + 1) / 2;
  blit(img, out, Math.round(side / 2 - cx), Math.round(side / 2 - cy), 0);
  return encode(out);
}
