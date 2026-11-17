import fs from 'node:fs';
import path from 'node:path';
import type { Project } from '../core/project.js';
import type { AssetRecord } from '../core/schema.js';
import { assembleGrid } from '../image/sheet.js';
import { blank, encode } from '../image/raw.js';
import { previewHtml, tilesetPreviewHtml } from './preview.js';
import { autotileLookup, tileFrames, tileMapOptions, tilesetSheet } from '../core/tiles.js';
import { exportKeyframes } from '../core/attachments.js';
import { collisionForExport } from '../core/effects.js';
import { buildCutout } from '../core/cutout.js';
import { ATELIER_ROOT } from '../core/env.js';

/** One row of the sheet: an animation in one direction. */
export type SheetRow = { animation: string; direction: string; files: string[] };

export type ContentItem = {
  name: string;
  type: string;
  args: unknown[];
  processors?: { name: string; args?: unknown[] }[];
};

export type ExportResult = {
  sheet: string;
  content: string;
  preview: string;
  items: ContentItem[];
  size: { columns: number; rows: number; width: number; height: number };
  warnings: string[];
  /** with a cut-out: its review sheet and what's worth knowing about it */
  cutout?: { sheet: string; review: Buffer; notes: string[] };
};

export const REPEAT_NAME_FORMAT = '{name}-{n}';

export function regionName(animation: string, direction: string) {
  return `${animation}_${direction}`;
}

export function names(assetId: string) {
  return {
    sheet: `${assetId}-sheet`,
    atlas: `${assetId}-atlas`,
    sprite: `${assetId}-sprite`,
    collision: `${assetId}-collision`,
    tilemap: `${assetId}-tilemap`,
    autotile: `${assetId}-autotile`,
    normalsSheet: `${assetId}-normals-sheet`,
    normalsAtlas: `${assetId}-normals-atlas`,
    cutoutSheet: `${assetId}-cutout-sheet`,
    cutoutAtlas: `${assetId}-cutout-atlas`,
    cutout: `${assetId}-cutout`,
  };
}

/** The name content-manager gives each frame after the textureAtlas processor runs. */
export function frameImageName(assetId: string, animation: string, direction: string, frame: number, frameCount: number) {
  const region = regionName(animation, direction);
  const atlas = names(assetId).atlas;
  return frameCount > 1
    ? `${atlas}_${REPEAT_NAME_FORMAT.replace('{name}', region).replace('{n}', String(frame + 1))}`
    : `${atlas}_${region}`;
}

export function collectRows(project: Project, asset: AssetRecord): { rows: SheetRow[]; warnings: string[] } {
  const onDisk = project.framesOnDisk(asset.id, 'frames');
  const warnings: string[] = [];
  const order = [
    ...Object.keys(asset.animations),
    ...Object.keys(onDisk).filter(a => !(a in asset.animations)),
  ];
  const rows: SheetRow[] = [];
  for (const animation of order) {
    const dirs = onDisk[animation];
    if (!dirs) {
      warnings.push(`"${animation}" has no normalised frames — run normalise_frames (skipped)`);
      continue;
    }
    const missing = asset.directions.filter(d => !dirs[d]);
    if (missing.length) warnings.push(`"${animation}" is missing directions: ${missing.join(', ')} (the sprite will fall back to another direction)`);
    for (const direction of asset.directions) {
      if (dirs[direction]) rows.push({ animation, direction, files: dirs[direction] });
    }
  }
  return { rows, warnings };
}

export function buildAtlasOptions(rows: SheetRow[], columns: number) {
  const regions: Record<string, Record<string, unknown>> = {};
  rows.forEach((row, y) => {
    regions[regionName(row.animation, row.direction)] =
      row.files.length > 1
        ? { x: 0, y, repeat: row.files.length, repeatNameFormat: REPEAT_NAME_FORMAT }
        : { x: 0, y };
  });
  return { relative: true, width: columns, height: rows.length, regions };
}

/** A frame's normal map after the normals atlas is processed: the colour frame's name in the normals atlas */
export function normalsImageName(assetId: string, animation: string, direction: string, frame: number, frameCount: number) {
  return frameImageName(assetId, animation, direction, frame, frameCount).replace(`${names(assetId).atlas}_`, `${names(assetId).normalsAtlas}_`);
}

/**
 * sprite's options. With `normals`, each frame's normal map goes with it as the
 * `normals` layer (sprite ≥ 1.5: `getImage('normals')`), so the normals atlas
 * must come before the sprite in the content list.
 */
export function buildSpriteOptions(asset: AssetRecord, rows: SheetRow[], opts: { normals?: boolean } = {}) {
  const animations: Record<string, Record<string, Record<string, unknown>>> = {};
  for (const row of rows) {
    const spec = asset.animations[row.animation];
    const frameCount = row.files.length;
    const keyframes = exportKeyframes(asset, row.animation, row.direction);
    animations[row.animation] ??= {};
    animations[row.animation][row.direction] = {
      name: row.animation,
      frameCount,
      frameRate: spec?.fps ?? 10,
      mode: spec?.mode ?? 'repeat',
      imageNames: row.files.map((_, i) => frameImageName(asset.id, row.animation, row.direction, i, frameCount)),
      ...(opts.normals ? { layerImageNames: { normals: row.files.map((_, i) => normalsImageName(asset.id, row.animation, row.direction, i, frameCount)) } } : {}),
      ...(keyframes ? { attachmentPointKeyframes: keyframes } : {}),
    };
  }
  const directions = asset.directions.filter(d => rows.some(r => r.direction === d));
  const animationNames = Object.keys(animations);
  const defaultAnimation =
    asset.defaultAnimation && animationNames.includes(asset.defaultAnimation)
      ? asset.defaultAnimation
      : animationNames.includes('idle')
        ? 'idle'
        : animationNames[0];
  const defaultDirection =
    asset.defaultDirection && directions.includes(asset.defaultDirection)
      ? asset.defaultDirection
      : directions.includes('s')
        ? 's'
        : directions[0];
  const attachmentPoints = Object.entries(asset.attachmentPoints).map(([name, p]) => ({
    name,
    offset: { x: p.x - asset.pivot.x, y: p.y - asset.pivot.y },
  }));
  return {
    size: { x: asset.canvas.width, y: asset.canvas.height },
    origin: { x: asset.pivot.x, y: asset.pivot.y },
    directions,
    defaultDirection,
    defaultAnimation,
    animations,
    ...(attachmentPoints.length ? { attachmentPoints } : {}),
  };
}

/** The colour sheet's rows in normals: a variant animation uses its source's, and a missing frame is left empty */
async function normalsGrid(project: Project, asset: AssetRecord, rows: SheetRow[]): Promise<Buffer> {
  const empty = await encode(blank(asset.canvas.width, asset.canvas.height));
  const normals = project.framesOnDisk(asset.id, 'normals');
  const cells = rows.map(row => {
    const source = asset.animations[row.animation]?.derived?.from ?? row.animation;
    return row.files.map((_, i) => {
      const file = normals[source]?.[row.direction]?.[i];
      return file ? fs.readFileSync(file) : empty;
    });
  });
  return (await assembleGrid(cells, asset.canvas)).png;
}

export async function exportAsset(project: Project, assetId: string): Promise<ExportResult> {
  const asset = project.asset(assetId);
  if (asset.kind === 'reference') throw new Error(`"${assetId}" is a reference: art direction for other assets (ref:${assetId}), not game content, so it isn't exported.`);
  if (asset.kind === 'tileset') return exportTileset(project, asset);
  const config = project.config();
  const { rows, warnings } = collectRows(project, asset);
  if (!rows.length) throw new Error(`"${assetId}" has no normalised frames to export. Run normalise_frames first.`);

  const grid = await assembleGrid(
    rows.map(r => r.files.map(f => fs.readFileSync(f))),
    asset.canvas
  );

  const outDir = path.join(project.exportDir(), asset.id);
  fs.mkdirSync(outDir, { recursive: true });
  const sheetFile = path.join(outDir, `${asset.id}.png`);
  fs.writeFileSync(sheetFile, grid.png);

  const n = names(asset.id);
  const p = config.export.processors;
  const imageUrl = `${config.export.imageUrlPrefix.replace(/\/?$/, '/')}${asset.id}/${asset.id}.png`;
  const items: ContentItem[] = [
    { name: n.sheet, type: 'image', args: [imageUrl] },
    {
      name: n.atlas,
      type: 'json',
      args: [buildAtlasOptions(rows, grid.columns)],
      processors: [{ name: p.textureAtlas, args: [n.sheet] }],
    },
  ];
  const outputs = [sheetFile];
  const normalsFile = path.join(outDir, `${asset.id}-normals.png`);
  if (asset.normalMap) {
    // the same cells as the colour sheet, so a frame's normals are at the same place in the same atlas layout;
    // before the sprite, whose frames name them as their `normals` layer
    const normals = await normalsGrid(project, asset, rows);
    fs.writeFileSync(normalsFile, normals);
    items.push(
      { name: n.normalsSheet, type: 'image', args: [`${config.export.imageUrlPrefix.replace(/\/?$/, '/')}${asset.id}/${asset.id}-normals.png`] },
      { name: n.normalsAtlas, type: 'json', args: [buildAtlasOptions(rows, grid.columns)], processors: [{ name: p.textureAtlas, args: [n.normalsSheet] }] }
    );
    outputs.push(normalsFile);
  } else {
    fs.rmSync(normalsFile, { force: true });
  }
  items.push({
    name: n.sprite,
    type: 'json',
    args: [buildSpriteOptions(asset, rows, { normals: !!asset.normalMap })],
    processors: [{ name: p.sprite }],
  });
  // plain JSON (no processor): the shape relative to the sprite's origin, for the game's own collision code
  if (asset.collision) items.push({ name: n.collision, type: 'json', args: [collisionForExport(asset, asset.collision)] });

  let cutout: ExportResult['cutout'];
  if (asset.cutout) {
    const build = await buildCutout(project, asset, asset.cutout);
    const cutoutFile = path.join(outDir, `${asset.id}-cutout.png`);
    fs.writeFileSync(cutoutFile, build.sheet);
    // the atlas before the rig, as for sprites; the rig itself is plain JSON for CutoutSprite
    items.push(
      { name: n.cutoutSheet, type: 'image', args: [`${config.export.imageUrlPrefix.replace(/\/?$/, '/')}${asset.id}/${asset.id}-cutout.png`] },
      { name: n.cutoutAtlas, type: 'json', args: [build.atlas], processors: [{ name: p.textureAtlas, args: [n.cutoutSheet] }] },
      { name: n.cutout, type: 'json', args: [build.rig] }
    );
    const runtime = ['cutout-runtime.js', 'cutout-runtime.d.ts'].map(file => path.join(project.exportDir(), file));
    for (const file of runtime) fs.copyFileSync(path.join(ATELIER_ROOT, 'web', path.basename(file)), file);
    outputs.push(cutoutFile, ...runtime);
    warnings.push(...build.warnings);
    cutout = { sheet: cutoutFile, review: build.review, notes: build.notes };
  } else {
    fs.rmSync(path.join(outDir, `${asset.id}-cutout.png`), { force: true });
  }

  const contentFile = path.join(outDir, `${asset.id}.content.json`);
  fs.writeFileSync(contentFile, JSON.stringify(items, null, 2) + '\n');

  const previewFile = path.join(outDir, `${asset.id}.preview.html`);
  fs.writeFileSync(previewFile, previewHtml(project, asset, items, outDir));

  project.record({
    assetId: asset.id,
    op: 'export_asset',
    outputs: [...outputs, contentFile, previewFile].map(f => project.rel(f)),
  });

  return {
    sheet: sheetFile,
    content: contentFile,
    preview: previewFile,
    items,
    size: {
      columns: grid.columns,
      rows: grid.rows,
      width: grid.columns * asset.canvas.width,
      height: grid.rows * asset.canvas.height,
    },
    warnings,
    cutout,
  };
}

/**
 * A tileset: a compact sheet, a texture-atlas with one region per tile, and a
 * tile-map options item (tileMap processor) whose layer carries the tile
 * definitions and a demo map; plus, for Wang sets, an autotile lookup.
 */
async function exportTileset(project: Project, asset: AssetRecord): Promise<ExportResult> {
  const config = project.config();
  const { tiles, warnings } = tileFrames(project, asset);
  if (!tiles.length) throw new Error(`"${asset.id}" has no normalised tiles to export. Run normalise_frames first.`);
  const { grid, atlas } = await tilesetSheet(asset, tiles);
  const outDir = path.join(project.exportDir(), asset.id);
  fs.mkdirSync(outDir, { recursive: true });
  const sheetFile = path.join(outDir, `${asset.id}.png`);
  fs.writeFileSync(sheetFile, grid.png);

  const n = names(asset.id);
  const p = config.export.processors;
  const imageUrl = `${config.export.imageUrlPrefix.replace(/\/?$/, '/')}${asset.id}/${asset.id}.png`;
  const items: ContentItem[] = [
    { name: n.sheet, type: 'image', args: [imageUrl] },
    { name: n.atlas, type: 'json', args: [atlas], processors: [{ name: p.textureAtlas, args: [n.sheet] }] },
    // after the atlas: tile-map's processor swaps each imageName for the atlas region's image
    { name: n.tilemap, type: 'json', args: [tileMapOptions(asset, tiles, n.atlas)], processors: [{ name: p.tileMap }] },
  ];
  const autotile = autotileLookup(asset, tiles);
  if (autotile) items.push({ name: n.autotile, type: 'json', args: [autotile] });
  const contentFile = path.join(outDir, `${asset.id}.content.json`);
  fs.writeFileSync(contentFile, JSON.stringify(items, null, 2) + '\n');
  const previewFile = path.join(outDir, `${asset.id}.preview.html`);
  fs.writeFileSync(previewFile, tilesetPreviewHtml(project, asset, items, outDir));
  project.record({ assetId: asset.id, op: 'export_asset', outputs: [sheetFile, contentFile, previewFile].map(f => project.rel(f)) });
  return {
    sheet: sheetFile,
    content: contentFile,
    preview: previewFile,
    items,
    size: { columns: grid.columns, rows: grid.rows, width: grid.columns * asset.canvas.width, height: grid.rows * asset.canvas.height },
    warnings,
  };
}

export type ProjectExportResult = {
  exported: { assetId: string; result: ExportResult }[];
  skipped: { assetId: string; reason: string }[];
  /** combined content list: every exported asset's items, in asset order */
  content: string;
  items: ContentItem[];
};

/**
 * Export every asset that has normalised frames (optionally only approved
 * ones) and write a combined content list, exports/content.json, that the game
 * can load in one go.
 */
export async function exportProject(
  project: Project,
  opts: { onlyApproved?: boolean; assets?: string[] } = {}
): Promise<ProjectExportResult> {
  const exported: ProjectExportResult['exported'] = [];
  const skipped: ProjectExportResult['skipped'] = [];
  for (const asset of project.listAssets()) {
    if (opts.assets && !opts.assets.includes(asset.id)) continue;
    if (asset.kind === 'reference') {
      skipped.push({ assetId: asset.id, reason: 'a reference (art direction, not game content)' });
      continue;
    }
    if (opts.onlyApproved && asset.status !== 'approved') {
      skipped.push({ assetId: asset.id, reason: `status is ${asset.status}` });
      continue;
    }
    if (!Object.keys(project.framesOnDisk(asset.id, 'frames')).length) {
      skipped.push({ assetId: asset.id, reason: 'no normalised frames' });
      continue;
    }
    try {
      exported.push({ assetId: asset.id, result: await exportAsset(project, asset.id) });
    } catch (e) {
      skipped.push({ assetId: asset.id, reason: e instanceof Error ? e.message : String(e) });
    }
  }
  const items = exported.flatMap(e => e.result.items);
  fs.mkdirSync(project.exportDir(), { recursive: true });
  const content = path.join(project.exportDir(), 'content.json');
  fs.writeFileSync(content, JSON.stringify(items, null, 2) + '\n');
  project.record({ op: 'export_project', outputs: [project.rel(content)], note: `${exported.length} asset(s)` });
  return { exported, skipped, content, items };
}
