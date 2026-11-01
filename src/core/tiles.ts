import fs from 'node:fs';
import path from 'node:path';
import type { Project } from './project.js';
import type { AssetRecord, TileInfo, TilesetInfo, WangCorners } from './schema.js';
import type { ProviderName } from './env.js';
import type { JobState, Provider } from '../providers/provider.js';
import type { PendingOp } from './db.js';
import type { Providers } from '../providers/registry.js';
import { PixelLabClient, tilesetTiles, type TilesetRequest } from '../providers/pixellab.js';
import { redactImages } from '../providers/images.js';
import { ensureAnimation, fitForAsset, runOp, saveSource, workingSize, type OpResult } from './pipeline.js';
import { readFrameRef } from './references.js';
import { assembleGrid } from '../image/sheet.js';
import { alphaBBox, blank, blit, decode, encode, type Rgba } from '../image/raw.js';

/**
 * Tilesets. A tileset is an asset of kind 'tileset': its canvas is one tile,
 * every animation is a tile (direction 'default'), and `tileset.tiles` holds
 * each tile's Wang corners and custom fields. Normalising only scales tiles
 * (align 'none'), so their edges stay where they were drawn.
 *
 * Export writes a compact sheet, a texture-atlas with one region per tile, a
 * tile-map options item whose layer carries the tile definitions (and a demo
 * map to replace with a level), and for Wang sets an autotile lookup.
 */

export const TILE_DIRECTION = 'default';
const CORNERS = ['NW', 'NE', 'SW', 'SE'] as const;

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .split('-')
    .slice(0, 2)
    .join('-') || 'terrain';

/** "water|water|sand|sand": the autotile key of a tile's corners, NW NE SW SE */
export function cornerKey(c: WangCorners): string {
  return CORNERS.map(k => c[k]).join('|');
}

/**
 * A tile's name from its corners: the terrain for a pure tile ("water"), else
 * "<lower>-<upper>-<code>" with one digit per corner, NW NE SW SE, 0 = lower,
 * 1 = upper, 2 = a third terrain ("water-sand-0011": sand along the bottom).
 */
export function wangTileName(corners: WangCorners, terrains: string[]): string {
  const values = CORNERS.map(k => corners[k]);
  if (values.every(v => v === values[0])) return values[0];
  return `${terrains[0]}-${terrains[1]}-${values.map(v => Math.max(0, terrains.indexOf(v))).join('')}`;
}

export async function ensureTilesetAsset(
  project: Project,
  opts: { assetId: string; tileSize?: number; tileHeight?: number; description?: string }
): Promise<AssetRecord> {
  if (project.hasAsset(opts.assetId)) {
    const asset = project.asset(opts.assetId);
    if (asset.kind !== 'tileset') throw new Error(`"${asset.id}" is a ${asset.kind}, not a tileset`);
    if (opts.tileSize && asset.canvas.width !== opts.tileSize) throw new Error(`"${asset.id}" has ${asset.canvas.width}px tiles, not ${opts.tileSize}px`);
    return asset;
  }
  if (!opts.tileSize) throw new Error(`No tileset "${opts.assetId}": give tileSize to create it`);
  const height = opts.tileHeight ?? opts.tileSize;
  project.createAsset({
    id: opts.assetId,
    kind: 'tileset',
    description: opts.description ?? 'tileset',
    canvas: { width: opts.tileSize, height },
    pivot: { x: 0, y: 0 },
    baselineY: height - 1,
    directions: [TILE_DIRECTION],
    mirror: 'generate',
  });
  // tiles taller than the grid (walls, trees) stand on the cell's bottom edge
  return project.replaceAsset(opts.assetId, a => void (a.tileset = { terrains: undefined, alignment: height > opts.tileSize! ? 'bottom' : 'center', tiles: {}, provider: {} }), 'tileset_create').asset;
}

/** Record tiles on the asset: their frames in raw/<name>/default, their metadata in tileset.tiles */
function writeTiles(project: Project, assetId: string, tiles: { name: string; png: Buffer; info?: Partial<TileInfo> }[], extra: Partial<TilesetInfo> = {}): string[] {
  const written: string[] = [];
  for (const t of tiles) {
    project.writeFrames(assetId, 'raw', t.name, TILE_DIRECTION, [t.png]);
    ensureAnimation(project, assetId, t.name, 1);
    written.push(t.name);
  }
  project.replaceAsset(
    assetId,
    a => {
      const ts = (a.tileset ??= { alignment: 'center', tiles: {}, provider: {} });
      for (const t of tiles) ts.tiles[t.name] = { fields: { ...(ts.tiles[t.name]?.fields ?? {}), ...(t.info?.fields ?? {}) }, corners: t.info?.corners ?? ts.tiles[t.name]?.corners };
      if (extra.terrains) ts.terrains = [...new Set([...(ts.terrains ?? []), ...extra.terrains])];
      if (extra.provider?.pixellab) ts.provider = { ...ts.provider, pixellab: extra.provider.pixellab };
    },
    'tileset_tiles'
  );
  return written;
}

// -----------------------------------------------------------------------------
// generate_tileset (PixelLab)
// -----------------------------------------------------------------------------

export type GenerateTilesetOptions = {
  assetId: string;
  /** the base terrain (e.g. "ocean water"), and for top-down sets the raised one (e.g. "sandy beach") */
  lower: string;
  upper?: string;
  transition?: string;
  /** names for the terrains in tile names and corners (default: from the descriptions) */
  terrains?: string[];
  /** px; created assets take it as their canvas (16 or 32; 64 with mode 'pro') */
  tileSize?: number;
  transitionSize?: number;
  mode?: 'standard' | 'pro';
  shapeStyle?: 'square' | 'round';
  /** a platform set for side-view games (default: when the style guide's projection is 'side') */
  sidescroller?: boolean;
  description?: string;
  seed?: number;
  provider?: ProviderName;
  timeoutSec?: number;
  /** images of each terrain to follow: frame references or project-relative paths (sidescroller: lower and transition) */
  lowerReference?: string;
  upperReference?: string;
  transitionReference?: string;
};

export async function generateTileset(project: Project, providers: Providers, opts: GenerateTilesetOptions): Promise<OpResult> {
  const style = project.styleGuide();
  const sidescroller = opts.sidescroller ?? style.projection === 'side';
  if (!sidescroller && !opts.upper) throw new Error('A top-down tileset needs upper (the second terrain); or pass sidescroller: true');
  const asset = await ensureTilesetAsset(project, {
    assetId: opts.assetId,
    tileSize: opts.tileSize,
    description: opts.description ?? (sidescroller ? `${opts.lower} platforms` : `${opts.lower} / ${opts.upper} tileset`),
  });
  const size = workingSize(project, asset);
  if (size.width !== size.height || ![16, 32, 64].includes(size.width)) {
    throw new Error(`PixelLab tilesets are 16, 32 or 64 px square; this asset's tiles are ${size.width}×${size.height} at workingScale ${style.resolution.workingScale}`);
  }
  if (size.width === 64 && opts.mode !== 'pro' && !sidescroller) throw new Error('64 px tilesets need mode "pro"');
  if (sidescroller && size.width === 64) throw new Error('Sidescroller tilesets are 16 or 32 px');
  const provider = providers.choose(project, 'tileset', opts.provider);
  if (!(provider instanceof PixelLabClient)) throw new Error(`${provider.name} can't make tilesets`);
  const terrains = opts.terrains ?? (sidescroller ? [slug(opts.lower), slug(opts.transition || 'top')] : [slug(opts.lower), slug(opts.upper!), ...(opts.transition ? [slug(opts.transition)] : [])]);
  if (sidescroller && opts.upperReference) throw new Error('Sidescroller tilesets take lowerReference and transitionReference, not upperReference');
  const ref = (r?: string) => (r ? readFrameRef(project, asset, r) : undefined);
  const references = { lower: ref(opts.lowerReference), upper: ref(opts.upperReference), transition: ref(opts.transitionReference) };
  const prefix = style.promptPrefix.trim();
  const withStyle = (s: string) => (prefix ? `${s}. Style: ${prefix}` : s);
  const req: TilesetRequest = {
    lower: withStyle(opts.lower),
    upper: opts.upper ? withStyle(opts.upper) : undefined,
    transition: opts.transition,
    tileSize: size.width as 16 | 32 | 64,
    transitionSize: opts.transitionSize,
    mode: opts.mode,
    shapeStyle: opts.shapeStyle,
    sidescroller,
    seed: opts.seed,
    references: references.lower || references.upper || references.transition ? references : undefined,
  };
  return runOp(project, providers, {
    asset,
    provider,
    op: 'generate_tileset',
    kind: 'tileset',
    target: { stage: 'raw' },
    timeoutSec: opts.timeoutSec ?? 300,
    note: sidescroller ? `sidescroller: ${opts.lower}` : `${opts.lower} → ${opts.upper}${opts.transition ? ` (${opts.transition})` : ''}`,
    extra: sub => ({ tilesetId: String((sub.response as Record<string, unknown>)?.tileset_id ?? ''), terrains }),
    submit: () => provider.createTileset(req),
  });
}

/** A finished PixelLab tileset job: the tiles come from its payload, else GET /tilesets/{id} */
export async function importPixelLabTileset(project: Project, client: PixelLabClient, assetId: string, op: PendingOp, jobs: JobState[]): Promise<string[]> {
  const warnings: string[] = [];
  let tiles = jobs.flatMap(j => tilesetTiles(client.jobPayload(j)));
  if (!tiles.length && op.tilesetId) {
    const detail = await client.getTileset(op.tilesetId);
    saveSource(project, assetId, op.id, 'tileset.json', redactImages(detail));
    tiles = tilesetTiles(detail);
  }
  if (!tiles.length) return [`${op.id}: the tileset came back without tiles`];
  const terrains = op.terrains ?? ['lower', 'upper'];
  const roles = ['lower', 'upper', 'transition'];
  const asset = project.asset(assetId);
  const taken = new Set<string>();
  const out: { name: string; png: Buffer; info: Partial<TileInfo> }[] = [];
  const sorted = [...tiles].sort((a, b) => (a.position?.row ?? 0) - (b.position?.row ?? 0) || (a.position?.col ?? 0) - (b.position?.col ?? 0));
  for (const t of sorted) {
    const corners = t.corners
      ? (Object.fromEntries(CORNERS.map(k => [k, terrains[roles.indexOf(t.corners![k])] ?? t.corners![k]])) as WangCorners)
      : undefined;
    let name = corners ? wangTileName(corners, terrains) : slug(t.name.replace(/\+/g, '-'));
    // cliff sets have several tiles per corner pattern; running a set again replaces its tiles
    for (let n = 2; taken.has(name); n++) name = `${name.replace(/-\d+$/, '')}-${n}`;
    taken.add(name);
    const png = await client.materialise(t.image);
    saveSource(project, assetId, op.id, `${name}.png`, png);
    out.push({ name, png: await fitForAsset(project, asset, png), info: { corners } });
  }
  const written = writeTiles(project, assetId, out, {
    terrains: out.some(t => t.info.corners) ? terrains : undefined,
    provider: op.tilesetId ? { pixellab: { tilesetId: op.tilesetId } } : undefined,
  });
  if (written.length !== 16 && written.length !== 25 && out.some(t => t.info.corners)) warnings.push(`Expected 16 tiles (25 for cliff sets), got ${written.length}.`);
  return warnings;
}

/** A tileset generation again, from the tile images in its sources/ folder. Tiles keep their corners and fields on the record. */
export async function restoreTiles(project: Project, assetId: string, op: PendingOp, files: { name: string; png: Buffer }[]): Promise<void> {
  const asset = project.asset(assetId);
  const tiles: { name: string; png: Buffer }[] = [];
  for (const f of files) tiles.push({ name: f.name, png: await fitForAsset(project, asset, f.png) });
  writeTiles(project, assetId, tiles, { provider: op.tilesetId ? { pixellab: { tilesetId: op.tilesetId } } : undefined });
}

/** pipeline hook: imports a finished 'tileset' op */
export async function importTilesetOp(project: Project, provider: Provider, assetId: string, op: PendingOp, jobs: JobState[]): Promise<string[]> {
  if (!(provider instanceof PixelLabClient)) return [`${op.id}: no tileset importer for ${provider.name}`];
  return importPixelLabTileset(project, provider, assetId, op, jobs);
}

// -----------------------------------------------------------------------------
// import_tileset (local)
// -----------------------------------------------------------------------------

export async function importTileSheet(
  project: Project,
  opts: {
    assetId: string;
    /** PNG path relative to the project root */
    file: string;
    tileSize?: number;
    tileHeight?: number;
    /** px between tiles, and around the sheet's edge */
    spacing?: number;
    margin?: number;
    /** names in reading order; default t-<row>-<col> (1-based) */
    names?: string[];
    /** keep fully transparent cells (default false) */
    keepEmpty?: boolean;
    description?: string;
  }
): Promise<{ assetId: string; tiles: string[]; skipped: number }> {
  const file = path.resolve(project.root, opts.file);
  if (!fs.existsSync(file)) throw new Error(`No file ${opts.file}`);
  const asset = await ensureTilesetAsset(project, { assetId: opts.assetId, tileSize: opts.tileSize, tileHeight: opts.tileHeight, description: opts.description });
  const tw = asset.canvas.width;
  const th = asset.canvas.height;
  const spacing = opts.spacing ?? 0;
  const margin = opts.margin ?? 0;
  const sheet = await decode(file);
  const columns = Math.floor((sheet.width - 2 * margin + spacing) / (tw + spacing));
  const rows = Math.floor((sheet.height - 2 * margin + spacing) / (th + spacing));
  if (columns < 1 || rows < 1) throw new Error(`${opts.file} (${sheet.width}×${sheet.height}) is smaller than one ${tw}×${th} tile`);
  const tiles: { name: string; png: Buffer }[] = [];
  let skipped = 0;
  let i = 0;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < columns; c++) {
      const x = margin + c * (tw + spacing);
      const y = margin + r * (th + spacing);
      const cell = blank(tw, th);
      blit(sheet, cell, -x, -y, 255);
      if (!opts.keepEmpty && !alphaBBox(cell)) {
        skipped++;
        continue;
      }
      const name = opts.names?.[i] ?? `t-${r + 1}-${c + 1}`;
      i++;
      tiles.push({ name, png: await fitForAsset(project, asset, await encode(cell)) });
    }
  }
  if (!tiles.length) throw new Error('Every cell is empty');
  writeTiles(project, asset.id, tiles);
  project.record({ assetId: asset.id, op: 'import_tileset', note: `${tiles.length} tile(s) from ${opts.file} (${columns}×${rows} grid, ${skipped} empty)` });
  return { assetId: asset.id, tiles: tiles.map(t => t.name), skipped };
}

// -----------------------------------------------------------------------------
// Export: tile-map
// -----------------------------------------------------------------------------

export type TileExport = { region: string; file: string; name: string; tile: string; frame?: number };

/** Every exportable tile frame, in the asset's animation order */
export function tileFrames(project: Project, asset: AssetRecord): { tiles: TileExport[]; warnings: string[] } {
  const onDisk = project.framesOnDisk(asset.id, 'frames');
  const warnings: string[] = [];
  const tiles: TileExport[] = [];
  const order = [...Object.keys(asset.animations), ...Object.keys(onDisk).filter(a => !(a in asset.animations))];
  for (const name of order) {
    const files = onDisk[name]?.[TILE_DIRECTION];
    if (!files) {
      warnings.push(`tile "${name}" has no normalised frames — run normalise_frames (skipped)`);
      continue;
    }
    if (files.length > 1) warnings.push(`tile "${name}" has ${files.length} frames: exported as ${name}-1…${files.length} (tile-map doesn't animate tiles)`);
    files.forEach((file, i) => {
      const region = files.length > 1 ? `${name}-${i + 1}` : name;
      tiles.push({ region, file, name: region, tile: name, frame: files.length > 1 ? i + 1 : undefined });
    });
  }
  return { tiles, warnings };
}

/**
 * A demo layer: for a two-terrain Wang set, an island of the upper terrain on
 * the lower one, autotiled from a vertex grid; otherwise every tile once.
 */
export function demoMap(asset: AssetRecord, tiles: TileExport[]): number[][] {
  const ts = asset.tileset;
  const index = new Map<string, number>();
  tiles.forEach((t, i) => {
    const c = ts?.tiles[t.tile]?.corners;
    if (c && !index.has(cornerKey(c))) index.set(cornerKey(c), i);
  });
  const [lo, hi] = ts?.terrains ?? [];
  const complete =
    lo && hi && [...Array(16).keys()].every(m => index.has(cornerKey(Object.fromEntries(CORNERS.map((k, b) => [k, (m >> (3 - b)) & 1 ? hi : lo])) as WangCorners)));
  if (complete) {
    const W = 12;
    const H = 8;
    // vertex grid: an island plus a small islet
    const v = (x: number, y: number) => ((x - 5) / 3.6) ** 2 + ((y - 4) / 2.6) ** 2 <= 1 || (x >= 9 && x <= 10 && y >= 1 && y <= 2);
    const data: number[][] = [];
    for (let y = 0; y < H; y++) {
      const row: number[] = [];
      for (let x = 0; x < W; x++) {
        const c = { NW: v(x, y), NE: v(x + 1, y), SW: v(x, y + 1), SE: v(x + 1, y + 1) };
        row.push(index.get(CORNERS.map(k => (c[k] ? hi : lo)).join('|')) ?? -1);
      }
      data.push(row);
    }
    return data;
  }
  const cols = Math.max(1, Math.ceil(Math.sqrt(tiles.length)));
  const data: number[][] = [];
  for (let i = 0; i < tiles.length; i += cols) data.push(tiles.slice(i, i + cols).map((_, j) => i + j));
  return data;
}

export async function tilesetSheet(asset: AssetRecord, tiles: TileExport[]) {
  const columns = Math.max(1, Math.ceil(Math.sqrt(tiles.length)));
  const rows: Buffer[][] = [];
  for (let i = 0; i < tiles.length; i += columns) rows.push(tiles.slice(i, i + columns).map(t => fs.readFileSync(t.file)));
  const grid = await assembleGrid(rows, asset.canvas);
  const regions: Record<string, { x: number; y: number }> = {};
  tiles.forEach((t, i) => (regions[t.region] = { x: i % columns, y: Math.floor(i / columns) }));
  return { grid, atlas: { relative: true, width: grid.columns, height: grid.rows, regions } };
}

/** TileMapOptionsData: one layer named after the asset, with its tile definitions and a demo map */
export function tileMapOptions(asset: AssetRecord, tiles: TileExport[], atlasName: string) {
  const ts = asset.tileset;
  return {
    tileSize: asset.canvas.width,
    clampPositionToBounds: false,
    layers: [
      {
        name: asset.id,
        alignment: ts?.alignment ?? 'center',
        tiles: tiles.map(t => {
          const info = ts?.tiles[t.tile];
          return {
            name: t.name,
            imageName: `${atlasName}_${t.region}`,
            ...(info?.fields ?? {}),
            ...(info?.corners ? { corners: info.corners } : {}),
            ...(t.frame ? { tile: t.tile, frame: t.frame } : {}),
          };
        }),
        data: demoMap(asset, tiles),
      },
    ],
  };
}

/** For Wang sets: corner key ("NW|NE|SW|SE" terrain names) → indexes of matching tiles in the layer's tiles */
export function autotileLookup(asset: AssetRecord, tiles: TileExport[]) {
  const lookup: Record<string, number[]> = {};
  tiles.forEach((t, i) => {
    const c = asset.tileset?.tiles[t.tile]?.corners;
    if (c && !t.frame) (lookup[cornerKey(c)] ??= []).push(i);
  });
  if (!Object.keys(lookup).length) return undefined;
  return { type: 'wang-corner', layer: asset.id, order: CORNERS, terrains: asset.tileset?.terrains ?? [], tiles: lookup };
}

// -----------------------------------------------------------------------------
// QA
// -----------------------------------------------------------------------------

/** Mean RGB difference between two columns (or rows) where both pixels are visible, or undefined */
function lineDiff(img: Rgba, a: number, b: number, vertical: boolean, other?: Rgba): number | undefined {
  const o = other ?? img;
  const n = vertical ? img.height : img.width;
  let total = 0;
  let count = 0;
  for (let i = 0; i < n; i++) {
    const p = vertical ? (i * img.width + a) * 4 : (a * img.width + i) * 4;
    const q = vertical ? (i * o.width + b) * 4 : (b * o.width + i) * 4;
    if (img.data[p + 3] < 128 || o.data[q + 3] < 128) continue;
    total += (Math.abs(img.data[p] - o.data[q]) + Math.abs(img.data[p + 1] - o.data[q + 1]) + Math.abs(img.data[p + 2] - o.data[q + 2])) / 3;
    count++;
  }
  return count >= n / 4 ? total / count : undefined;
}

/** The typical difference between neighbouring columns/rows inside a tile: how busy its texture is */
function interiorDiff(img: Rgba): number {
  const d: number[] = [];
  for (let x = 0; x < img.width - 1; x++) d.push(lineDiff(img, x, x + 1, true) ?? 0);
  for (let y = 0; y < img.height - 1; y++) d.push(lineDiff(img, y, y + 1, false) ?? 0);
  d.sort((a, b) => a - b);
  return d[Math.floor(d.length / 2)] ?? 0;
}

export type SeamIssue = { where: string; ratio: number; diff: number };

/**
 * Seams: a pure terrain tile must tile with itself (right edge → left edge,
 * bottom → top), and Wang tiles that share corners must meet without a jump.
 * An edge counts as a seam when its difference is well above the tiles' own
 * texture (×2.5) and visible (> 12 levels).
 */
export async function tileSeams(project: Project, asset: AssetRecord): Promise<SeamIssue[]> {
  const onDisk = project.framesOnDisk(asset.id, 'frames');
  const ts = asset.tileset;
  const imgs = new Map<string, Rgba>();
  for (const [name, dirs] of Object.entries(onDisk)) if (dirs[TILE_DIRECTION]) imgs.set(name, await decode(dirs[TILE_DIRECTION][0]));
  const busy = new Map([...imgs].map(([n, img]) => [n, Math.max(4, interiorDiff(img))]));
  const issues: SeamIssue[] = [];
  const check = (where: string, diff: number | undefined, a: string, b: string) => {
    if (diff === undefined) return;
    const ratio = diff / Math.max(busy.get(a)!, busy.get(b)!);
    if (ratio > 2.5 && diff > 12) issues.push({ where, ratio: Math.round(ratio * 10) / 10, diff: Math.round(diff) });
  };
  for (const [name, img] of imgs) {
    const c = ts?.tiles[name]?.corners;
    const pure = !c || CORNERS.every(k => c[k] === c.NW);
    if (!pure) continue;
    check(`${name}: right → left edge`, lineDiff(img, img.width - 1, 0, true), name, name);
    check(`${name}: bottom → top edge`, lineDiff(img, img.height - 1, 0, false), name, name);
  }
  const wang = [...imgs.keys()].filter(n => ts?.tiles[n]?.corners);
  for (const a of wang) {
    for (const b of wang) {
      const ca = ts!.tiles[a].corners!;
      const cb = ts!.tiles[b].corners!;
      const A = imgs.get(a)!;
      const B = imgs.get(b)!;
      if (ca.NE === cb.NW && ca.SE === cb.SW) check(`${a} | ${b}`, lineDiff(A, A.width - 1, 0, true, B), a, b);
      if (ca.SW === cb.NW && ca.SE === cb.NE) check(`${a} / ${b}`, lineDiff(A, A.height - 1, 0, false, B), a, b);
    }
  }
  return issues.sort((x, y) => y.ratio - x.ratio);
}
