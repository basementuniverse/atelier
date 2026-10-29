import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { Project } from '../src/core/project.js';
import { Providers } from '../src/providers/registry.js';
import { PixelLabClient, tilesetTiles } from '../src/providers/pixellab.js';
import { generateTileset, importTileSheet, wangTileName } from '../src/core/tiles.js';
import { generateImage } from '../src/core/generate.js';
import { normaliseAsset } from '../src/core/ops.js';
import { qaReport } from '../src/core/qa.js';
import { exportAsset, exportProject } from '../src/export/export.js';
import { blank, decode, encode } from '../src/image/raw.js';
import { fillRect, tempDir } from './helpers.js';
import { fakeOpenAI } from './fakes.js';

const COLOURS: Record<string, [number, number, number]> = { lower: [40, 90, 200], upper: [220, 200, 120] };
const CORNERS = ['NW', 'NE', 'SW', 'SE'] as const;

/** A Wang tile: each quadrant filled with its corner's terrain, so compatible tiles meet seamlessly */
async function wangTile(size: number, corners: Record<string, string>, broken = false) {
  const img = blank(size, size);
  const h = size / 2;
  fillRect(img, 0, 0, h, h, COLOURS[corners.NW]);
  fillRect(img, h, 0, h, h, COLOURS[corners.NE]);
  fillRect(img, 0, h, h, h, COLOURS[corners.SW]);
  fillRect(img, h, h, h, h, COLOURS[corners.SE]);
  if (broken) fillRect(img, size - 1, 0, 1, size, [255, 0, 0]);
  return encode(img);
}

/**
 * A fake of PixelLab's tileset endpoints: POST /create-tileset starts a
 * background job that finishes on its second poll; the tiles are only in GET
 * /tilesets/{id} (unless inJob), like the documented flow.
 */
function fakeTilesets(opts: { inJob?: boolean; broken?: string } = {}) {
  const calls: { method: string; url: string; body?: any }[] = [];
  const jobs = new Map<string, number>();
  let tileset: unknown;
  const json = (status: number, v: unknown) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } });
  const fetchImpl = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, url, body });
    const p = url.replace('https://api.pixellab.ai/v2', '');
    if (method === 'POST' && (p === '/create-tileset' || p === '/create-tileset-sidescroller')) {
      const size = body.tile_size.width;
      const tiles = [];
      for (let m = 0; m < 16; m++) {
        const corners = Object.fromEntries(CORNERS.map((k, b) => [k, (m >> (3 - b)) & 1 ? 'upper' : 'lower']));
        const name = CORNERS.filter(k => corners[k] === 'upper').join('+') || 'none';
        tiles.push({
          id: `t${m}`,
          name,
          image: { type: 'base64', base64: (await wangTile(size, corners, opts.broken === name)).toString('base64'), format: 'png' },
          corners,
          pattern_4x4: { row_0: [255, 255, 255, 255], row_1: [255, 0, 0, 255], row_2: [255, 0, 0, 255], row_3: [255, 255, 255, 255] },
          original_position: { row: Math.floor(m / 4), col: m % 4 },
        });
      }
      tileset = { tileset: { total_tiles: 16, tile_size: { width: size, height: size }, terrain_types: ['lower', 'upper'], tiles }, metadata: { transition_size: 0 } };
      jobs.set('job-1', 0);
      return json(202, { background_job_id: 'job-1', tileset_id: 'ts-1', status: 'processing', usage: { type: 'usd', usd: 0.012 } });
    }
    if (p.startsWith('/background-jobs/')) {
      const polls = (jobs.get('job-1') ?? 0) + 1;
      jobs.set('job-1', polls);
      return json(200, polls < 2 ? { id: 'job-1', status: 'processing' } : { id: 'job-1', status: 'completed', last_response: opts.inJob ? tileset : { tileset_id: 'ts-1' } });
    }
    if (p === '/tilesets/ts-1') return json(200, tileset);
    return json(404, { detail: `no route ${method} ${p}` });
  }) as typeof fetch;
  return { client: new PixelLabClient({ apiKey: 'test', fetch: fetchImpl, pollInterval: 1, retryDelays: [1] }), calls };
}

function setup(opts: Parameters<typeof fakeTilesets>[0] = {}) {
  const project = new Project(tempDir());
  project.init({ name: 'tiles', render: 'pixel' });
  const fake = fakeTilesets(opts);
  return { project, ...fake, providers: Providers.of({ pixellab: fake.client }) };
}

describe('PixelLab tilesets', () => {
  it('builds the request for each kind of set', () => {
    const style = { shading: 'basic shading', detail: 'high detail', view: 'low top-down', outline: 'lineless' };
    const standard = PixelLabClient.tilesetBody({ lower: 'water', upper: 'sand', tileSize: 16, shapeStyle: 'square' }, style);
    expect(standard).toMatchObject({ lower_description: 'water', upper_description: 'sand', tile_size: { width: 16, height: 16 }, mode: 'standard', shape_style: 'square', detail: 'highly detailed', transition_size: 0 });
    expect(standard.view).toBeUndefined();
    const pro = PixelLabClient.tilesetBody({ lower: 'water', upper: 'sand', tileSize: 64, mode: 'pro', shapeStyle: 'square', palette: ['#000000', '#ffffff'] }, style);
    expect(pro).toMatchObject({ mode: 'pro', view: 'low top-down', target_palette: { colors: ['#000000', '#ffffff'] } });
    expect(pro.shape_style).toBeUndefined();
    const side = PixelLabClient.tilesetBody({ lower: 'stone bricks', transition: 'moss', tileSize: 32, sidescroller: true }, style);
    expect(side).toMatchObject({ lower_description: 'stone bricks', transition_description: 'moss', outline: 'lineless' });
    expect(side.upper_description).toBeUndefined();
  });

  it('names Wang tiles after their corners', () => {
    expect(wangTileName({ NW: 'water', NE: 'water', SW: 'water', SE: 'water' }, ['water', 'sand'])).toBe('water');
    expect(wangTileName({ NW: 'water', NE: 'water', SW: 'sand', SE: 'sand' }, ['water', 'sand'])).toBe('water-sand-0011');
    expect(tilesetTiles({ tileset: { tiles: [{ name: 'none', image: { type: 'base64', base64: 'eA==' } }] } })).toHaveLength(1);
  });

  it('generates a Wang set into a tileset asset, from GET /tilesets once the job is done', async () => {
    const { project, providers, calls } = setup();
    const r = await generateTileset(project, providers, { assetId: 'beach', lower: 'ocean water', upper: 'sandy beach', terrains: ['water', 'sand'], tileSize: 16, timeoutSec: 5 });
    expect(r.warnings).toEqual([]);
    const post = calls.find(c => c.url.endsWith('/create-tileset'))!;
    expect(post.body).toMatchObject({ lower_description: 'ocean water', upper_description: 'sandy beach', tile_size: { width: 16, height: 16 } });
    expect(calls.some(c => c.url.endsWith('/tilesets/ts-1'))).toBe(true);
    expect(fs.existsSync(path.join(project.sourcesDir('beach', r.done[0]), 'tileset.json'))).toBe(true);

    const asset = project.asset('beach');
    expect(asset).toMatchObject({ kind: 'tileset', canvas: { width: 16, height: 16 }, directions: ['default'] });
    expect(Object.keys(asset.animations)).toHaveLength(16);
    expect(asset.animations.water).toBeDefined();
    expect(asset.animations.sand).toBeDefined();
    expect(asset.tileset!.tiles['water-sand-0011'].corners).toEqual({ NW: 'water', NE: 'water', SW: 'sand', SE: 'sand' });
    expect(asset.tileset).toMatchObject({ terrains: ['water', 'sand'], provider: { pixellab: { tilesetId: 'ts-1' } } });
    expect(project.db().ledger()[0]).toMatchObject({ provider: 'pixellab', usd: 0.012 });

    // tiles are only scaled, never re-centred: normalised = raw
    await normaliseAsset(project, { assetId: 'beach' });
    const raw = await decode(project.listFrameFiles('beach', 'raw', 'water-sand-0011', 'default')[0]);
    const frame = await decode(project.listFrameFiles('beach', 'frames', 'water-sand-0011', 'default')[0]);
    expect(frame.data.equals(raw.data)).toBe(true);
  });

  it('takes the tiles from the job when they are there, and checks its arguments', async () => {
    const { project, providers, calls } = setup({ inJob: true });
    await generateTileset(project, providers, { assetId: 'beach', lower: 'water', upper: 'sand', tileSize: 32, timeoutSec: 5 });
    expect(calls.some(c => c.url.endsWith('/tilesets/ts-1'))).toBe(false);
    // default terrain names come from the descriptions; the pure upper tile is named after it
    expect(Object.keys(project.asset('beach').animations)).toContain('sand');
    await expect(generateTileset(project, providers, { assetId: 'beach', lower: 'water', timeoutSec: 5 })).rejects.toThrow(/needs upper/);
    await expect(generateTileset(project, providers, { assetId: 'big', lower: 'a', upper: 'b', tileSize: 64, timeoutSec: 5 })).rejects.toThrow(/mode "pro"/);
    project.createAsset({ id: 'odd', kind: 'tileset', description: 'x', canvas: { width: 24, height: 24 }, directions: ['default'] });
    await expect(generateTileset(project, providers, { assetId: 'odd', lower: 'a', upper: 'b', timeoutSec: 5 })).rejects.toThrow(/16, 32 or 64/);
  });
});

describe('tileset QA and export', () => {
  it('finds no seams in a matching set, and reports a broken edge', async () => {
    const good = setup();
    await generateTileset(good.project, good.providers, { assetId: 'beach', lower: 'water', upper: 'sand', tileSize: 16, timeoutSec: 5 });
    await normaliseAsset(good.project, { assetId: 'beach' });
    const report = await qaReport(good.project, 'beach');
    expect(report.issues.filter(i => i.level !== 'info')).toEqual([]);

    const bad = setup({ broken: 'none' });
    await generateTileset(bad.project, bad.providers, { assetId: 'beach', lower: 'water', upper: 'sand', tileSize: 16, timeoutSec: 5 });
    await normaliseAsset(bad.project, { assetId: 'beach' });
    const issues = (await qaReport(bad.project, 'beach')).issues.map(i => i.where);
    expect(issues).toContain('tiles water: right → left edge');
    expect(issues.some(w => w.startsWith('tiles water | '))).toBe(true);
  });

  it('exports a sheet, an atlas, a tile-map layer with the tiles and an autotiled demo, and an autotile lookup', async () => {
    const { project, providers } = setup();
    await generateTileset(project, providers, { assetId: 'beach', lower: 'water', upper: 'sand', tileSize: 16, timeoutSec: 5 });
    await normaliseAsset(project, { assetId: 'beach' });
    project.editAsset('beach', { tileset: { tiles: { water: { fields: { solid: true } } } } }, 'asset_update');
    const r = await exportAsset(project, 'beach');
    expect(r.items.map(i => [i.name, i.processors?.[0]?.name])).toEqual([
      ['beach-sheet', undefined],
      ['beach-atlas', 'textureAtlas'],
      ['beach-tilemap', 'tileMap'],
      ['beach-autotile', undefined],
    ]);
    expect(r.size).toMatchObject({ columns: 4, rows: 4, width: 64, height: 64 });
    const atlas = r.items[1].args[0] as any;
    expect(Object.keys(atlas.regions)).toHaveLength(16);
    const map = r.items[2].args[0] as any;
    expect(map).toMatchObject({ tileSize: 16, layers: [{ name: 'beach', alignment: 'center' }] });
    const layer = map.layers[0];
    const water = layer.tiles.find((t: any) => t.name === 'water');
    expect(water).toMatchObject({ imageName: 'beach-atlas_water', solid: true, corners: { NW: 'water', NE: 'water', SW: 'water', SE: 'water' } });
    // the demo: an island of sand, every cell autotiled
    expect(layer.data).toHaveLength(8);
    expect(layer.data.flat().every((i: number) => i >= 0)).toBe(true);
    expect(layer.data[0][0]).toBe(layer.tiles.indexOf(water));
    expect(new Set(layer.data.flat()).size).toBeGreaterThan(8);
    const lookup = r.items[3].args[0] as any;
    expect(Object.keys(lookup.tiles)).toHaveLength(16);
    expect(lookup.tiles['water|water|sand|sand']).toEqual([layer.tiles.findIndex((t: any) => t.name === 'water-sand-0011')]);
    expect(fs.readFileSync(r.preview, 'utf8')).toMatch(/BasementUniverseTileMap|tile-map/);
    // export_project includes it
    expect((await exportProject(project)).items.map(i => i.name)).toContain('beach-tilemap');
  });

  it('slices an existing tile sheet, skipping empty cells', async () => {
    const project = new Project(tempDir());
    project.init({ name: 'tiles', render: 'pixel' });
    // 3×2 cells of 8 px with 1 px spacing; the last cell is empty
    const sheet = blank(3 * 8 + 2, 2 * 8 + 1);
    const colours: [number, number, number][] = [[200, 0, 0], [0, 200, 0], [0, 0, 200], [200, 200, 0], [0, 200, 200]];
    colours.forEach((c, i) => fillRect(sheet, (i % 3) * 9, Math.floor(i / 3) * 9, 8, 8, c));
    fs.writeFileSync(path.join(project.root, 'sheet.png'), await encode(sheet));
    const r = await importTileSheet(project, { assetId: 'dungeon', file: 'sheet.png', tileSize: 8, spacing: 1, names: ['floor', 'grass'] });
    expect(r).toMatchObject({ tiles: ['floor', 'grass', 't-1-3', 't-2-1', 't-2-2'], skipped: 1 });
    const t = await decode(project.listFrameFiles('dungeon', 'raw', 't-2-2', 'default')[0]);
    expect([...t.data.subarray(0, 4)]).toEqual([0, 200, 200, 255]);
    await normaliseAsset(project, { assetId: 'dungeon' });
    const map = (await exportAsset(project, 'dungeon')).items.find(i => i.name === 'dungeon-tilemap')!.args[0] as any;
    expect(map.layers[0].data).toEqual([
      [0, 1, 2],
      [3, 4],
    ]);
  });

  it('generates single tiles with any provider, filling the cell', async () => {
    const project = new Project(tempDir());
    project.init({ name: 'tiles', render: 'painted' });
    const { client, calls } = fakeOpenAI();
    const providers = Providers.of({ openai: client });
    await importTileSheet(project, { assetId: 'floor', file: await (async () => {
      const img = blank(32, 32);
      fillRect(img, 0, 0, 32, 32, [90, 90, 90]);
      fs.writeFileSync(path.join(project.root, 'stone.png'), await encode(img));
      return 'stone.png';
    })(), tileSize: 32 });
    await expect(generateImage(project, providers, { assetId: 'floor', timeoutSec: 5 })).rejects.toThrow(/tile's name/);
    await generateImage(project, providers, { assetId: 'floor', animation: 'moss', timeoutSec: 5 });
    expect(calls[0].body).toMatchObject({ background: 'opaque' });
    expect(calls[0].body.prompt).toMatch(/seamless tileable/);
    const moss = await decode(project.listFrameFiles('floor', 'raw', 'moss', 'default')[0]);
    expect([moss.width, moss.height]).toEqual([32, 32]);
  });
});
