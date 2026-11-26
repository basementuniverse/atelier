import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Project } from '../src/core/project.js';
import { Providers } from '../src/providers/registry.js';
import { PixelLabClient } from '../src/providers/pixellab.js';
import { FalClient } from '../src/providers/fal.js';
import { createServer } from '../src/mcp/server.js';
import { generateTileset, generateTilesPro, tilesFromModel } from '../src/core/tiles.js';
import { ensureSceneAsset, extractObjects } from '../src/core/layers.js';
import { latestMatte, matteScene, sceneBlockout, sceneLayout, scenePlacements } from '../src/core/scene.js';
import { normaliseAsset } from '../src/core/ops.js';
import { exportAsset, exportProject } from '../src/export/export.js';
import { collectPending } from '../src/core/pipeline.js';
import { blank, decode, encode, type Rgba } from '../src/image/raw.js';
import { writeGlb } from '../web/render/gltf.js';
import { primitiveMeshes } from '../web/render/primitives.js';
import { fakeReplicate } from './fakes.js';
import { fillRect, tempDir } from './helpers.js';

const json = (status: number, v: unknown) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } });
const solid = (w: number, h: number, rgb: [number, number, number]) => {
  const img = blank(w, h);
  fillRect(img, 0, 0, w, h, rgb);
  return encode(img);
};
const textOf = (r: any) => r.content.filter((c: any) => c.type === 'text').map((c: any) => c.text).join('\n');

/**
 * PixelLab's tileset and tiles-pro endpoints: /create-tileset answers with a
 * Wang set whose metadata names its terrains' base tile ids (base-lower-<n>,
 * base-upper-<n>); /create-tiles-pro starts a job whose tiles are fetched from
 * GET /tiles-pro/{id} as download URLs, with the rules `rules` gives.
 */
function fakePixelLab(opts: { rules?: Record<string, unknown>; tile?: { width: number; height: number }; count?: number } = {}) {
  const calls: { method: string; url: string; body?: any }[] = [];
  const results = new Map<string, unknown>();
  const files = new Map<string, Buffer>();
  const polls = new Map<string, number>();
  let n = 0;
  const fetchImpl = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, url, body });
    if (url.startsWith('https://files.pixellab.test/')) return new Response(new Uint8Array(files.get(url)!), { status: 200, headers: { 'content-type': 'image/png' } });
    const p = url.replace('https://api.pixellab.ai/v2', '');
    if (method === 'POST' && p === '/create-tileset') {
      const id = `ts-${++n}`;
      const size = body.tile_size.width;
      const tiles = [];
      for (let m = 0; m < 16; m++) {
        const corners = Object.fromEntries(['NW', 'NE', 'SW', 'SE'].map((k, b) => [k, (m >> (3 - b)) & 1 ? 'upper' : 'lower']));
        tiles.push({ name: `t${m}`, corners, image: { type: 'base64', base64: (await solid(size, size, [m * 15, 100, 200])).toString('base64') }, original_position: { row: Math.floor(m / 4), col: m % 4 } });
      }
      results.set(id, { tileset: { tiles }, metadata: { terrain_ids: { lower_base_tile_id: `base-lower-${n}`, upper_base_tile_id: `base-upper-${n}` } } });
      return json(202, { background_job_id: `job-${id}`, tileset_id: id, usage: { type: 'usd', usd: 0.01 } });
    }
    if (method === 'POST' && p === '/create-tiles-pro') {
      const id = `tp-${++n}`;
      const t = opts.tile ?? { width: body.tile_size, height: body.tile_height ?? body.tile_size };
      const storage: Record<string, string> = {};
      for (let i = 0; i < (opts.count ?? 4); i++) {
        const u = `https://files.pixellab.test/${id}/tile_${i}.png`;
        files.set(u, await solid(t.width, t.height, [40 * i, 80, 40]));
        storage[`tile_${i}`] = u;
      }
      results.set(id, { storage_urls: storage, kind: body.tile_feature ?? 'tiles', tile_rules: opts.rules ?? null, usage: { type: 'usd', usd: 0.04 } });
      return json(202, { background_job_id: `job-${id}`, tile_id: id, status: 'processing' });
    }
    const job = p.match(/^\/background-jobs\/job-(.+)$/);
    if (job) {
      const k = (polls.get(job[1]) ?? 0) + 1;
      polls.set(job[1], k);
      return json(200, k < 2 ? { id: job[1], status: 'processing' } : { id: job[1], status: 'completed', last_response: { id: job[1] } });
    }
    const get = p.match(/^\/(tilesets|tiles-pro)\/(.+)$/);
    if (get && results.has(get[2])) return json(200, results.get(get[2]));
    return json(404, { detail: `no route ${method} ${p}` });
  }) as typeof fetch;
  return { client: new PixelLabClient({ apiKey: 'test', fetch: fetchImpl, pollInterval: 1, retryDelays: [1] }), calls };
}

function tilesProject() {
  const project = new Project(tempDir());
  project.init({ name: 'tiles', render: 'pixel' });
  return project;
}

describe('chained tilesets (Phase 17)', () => {
  it("join a set onto another along their shared terrain: its pure tile and base tile id, and its name", async () => {
    const project = tilesProject();
    const { client, calls } = fakePixelLab();
    const providers = Providers.of({ pixellab: client });
    await generateTileset(project, providers, { assetId: 'beach', lower: 'ocean water', upper: 'sandy beach', terrains: ['water', 'sand'], tileSize: 16, timeoutSec: 5 });
    expect(project.asset('beach').tileset!.provider.pixellab).toMatchObject({ terrainIds: { water: 'base-lower-1', sand: 'base-upper-1' } });
    const sandTile = fs.readFileSync(project.listFrameFiles('beach', 'raw', 'sand', 'default')[0]);

    await generateTileset(project, providers, { assetId: 'meadow', lower: 'sand', upper: 'grass', terrains: ['x', 'grass'], tileSize: 16, chainFrom: 'beach', timeoutSec: 5 });
    const second = calls.filter(c => c.url.endsWith('/create-tileset'))[1].body;
    expect(second.lower_base_tile_id).toBe('base-upper-1');
    expect(second.lower_reference_image.base64).toBe(sandTile.toString('base64'));
    const meadow = project.asset('meadow').tileset!;
    expect(meadow.terrains).toEqual(['sand', 'grass']);
    expect(meadow.chain).toEqual({ from: 'beach', terrain: 'sand' });
    expect(meadow.tiles['sand-grass-0011'].corners).toEqual({ NW: 'sand', NE: 'sand', SW: 'grass', SE: 'grass' });

    // chained into the same asset: the shared tile stays as it was
    const r = await generateTileset(project, providers, { assetId: 'beach', lower: 'sand', upper: 'grass', terrains: ['x', 'grass'], chainFrom: 'beach', timeoutSec: 5 });
    expect(r.warnings.join(' ')).toMatch(/Kept the sand tile/);
    expect(fs.readFileSync(project.listFrameFiles('beach', 'raw', 'sand', 'default')[0]).equals(sandTile)).toBe(true);
    expect(project.asset('beach').tileset!.terrains).toEqual(['water', 'sand', 'grass']);
    await expect(generateTileset(project, providers, { assetId: 'x', lower: 'a', upper: 'b', tileSize: 16, chainFrom: 'beach', chainTerrain: 'lava' })).rejects.toThrow(/no pure "lava" tile/);
  });
});

describe('tiles pro (Phase 17)', () => {
  it('names roads by the edges they join, and keeps their masks', async () => {
    const project = tilesProject();
    const { client, calls } = fakePixelLab({ rules: { rule_type: 'edge', arity: 4, connectivity: 'same', terrains: ['road', 'grass'], tiles: { tile_0: { bitmask: 5 }, tile_1: { bitmask: 10 }, tile_2: 15 } } });
    const r = await generateTilesPro(project, Providers.of({ pixellab: client }), { assetId: 'roads', description: 'dirt road on grass', feature: 'roads', tileSize: 32, timeoutSec: 5 });
    expect(r.done).toHaveLength(1);
    expect(calls.find(c => c.url.endsWith('/create-tiles-pro'))!.body).toMatchObject({ tile_type: 'square_topdown', tile_feature: 'roads', tile_size: 32 });
    const tiles = project.asset('roads').tileset!.tiles;
    expect(Object.keys(tiles).sort()).toEqual(['road-4', 'road-ew', 'road-nesw', 'road-ns']);
    expect(tiles['road-ns'].mask).toEqual({ rule: 'edge', arity: 4, bits: 5 });
    expect(tiles['road-4'].mask).toBeUndefined();
    await expect(generateTilesPro(project, Providers.of({ pixellab: client }), { assetId: 'roads', description: 'x', feature: 'roads', shape: 'hex' })).rejects.toThrow(/square tiles only/);
  });

  it('makes terrain sets Wang tiles, and hexes take the size PixelLab gives them', async () => {
    const project = tilesProject();
    const corner = fakePixelLab({ count: 3, rules: { rule_type: 'corner', arity: 4, terrains: ['grass', 'water'], tiles: { tile_0: 0, tile_1: 15, tile_2: 3 } } });
    await generateTilesPro(project, Providers.of({ pixellab: corner.client }), { assetId: 'lake', description: 'grass to water', feature: 'tileset', tileSize: 32, timeoutSec: 5 });
    const lake = project.asset('lake').tileset!;
    expect(lake.terrains).toEqual(['water', 'grass']);
    expect(Object.keys(lake.tiles).sort()).toEqual(['grass', 'water', 'water-grass-0011']);

    const hex = fakePixelLab({ count: 2, tile: { width: 32, height: 28 }, rules: { rule_type: 'edge', arity: 6, terrains: ['sand', 'sea'], tiles: { tile_0: 3, tile_1: 48 } } });
    const r = await generateTilesPro(project, Providers.of({ pixellab: hex.client }), { assetId: 'coast', description: 'sand to sea', shape: 'hex', feature: 'tileset', tileSize: 32, name: 'coast', timeoutSec: 5 });
    const coast = project.asset('coast');
    expect(coast.canvas).toEqual({ width: 32, height: 28 });
    expect(coast.tileset!.shape).toBe('hex');
    expect(Object.keys(coast.tileset!.tiles).sort()).toEqual(['coast-000011', 'coast-110000']);
    expect(r.warnings.join(' ')).toMatch(/canvas is now 32×28[\s\S]*tile-map draws square grids/);
  });
});

describe('tiles from a model (Phase 17)', () => {
  it("renders a module at the tileset's camera, standing on the tile's bottom edge, one scale for every turn", async () => {
    const project = tilesProject();
    project.createAsset({ id: 'wall', description: 'a stone wall', kind: 'prop', canvas: { width: 32, height: 32 }, directions: '1' });
    fs.mkdirSync(path.join(project.assetDir('wall'), 'models'), { recursive: true });
    fs.writeFileSync(path.join(project.assetDir('wall'), 'models', 'wall.glb'), writeGlb({ meshes: primitiveMeshes([{ type: 'box', position: [0, 0.5, 0], size: [2, 1, 0.4], colour: '#888888' }]) }));
    project.replaceAsset('wall', a => void (a.model = { file: 'models/wall.glb', source: 'test', front: { yaw: 0, source: 'default' } }), 'test');
    const r = await tilesFromModel(project, { assetId: 'walls', from: 'wall', tileSize: 32, pitch: 30, tiles: [{ name: 'wall-s', yaw: 0 }, { name: 'wall-e', yaw: 90 }] });
    expect(r.tiles).toEqual(['wall-s', 'wall-e']);
    const tiles = project.asset('walls').tileset!.tiles;
    expect(tiles['wall-e'].model).toEqual({ asset: 'wall', yaw: 90 });
    const s = await decode(project.listFrameFiles('walls', 'raw', 'wall-s', 'default')[0]);
    const e = await decode(project.listFrameFiles('walls', 'raw', 'wall-e', 'default')[0]);
    const rows = (img: Rgba, y: number) => Array.from({ length: img.width }, (_, x) => img.data[(y * img.width + x) * 4 + 3]).some(a => a > 0);
    // the turns share one ground point: the deepest (end on) reaches the bottom edge, the other stands above it
    expect(rows(e, 31)).toBe(true);
    expect(rows(s, 31)).toBe(false);
    const cols = Array.from({ length: 32 }, (_, x) => Array.from({ length: 32 }, (_, y) => s.data[(y * 32 + x) * 4 + 3]).some(a => a > 0));
    expect(cols.filter(Boolean).length).toBeGreaterThanOrEqual(30); // the wall's long side fills the tile
    expect(project.provenance('walls').at(-1)!.op).toBe('tile_from_model');
  });
});

/** A mockup with two coloured boxes on a transparent ground (or an opaque one) */
async function sceneProject(opts: { opaque?: boolean } = {}) {
  const root = tempDir();
  const project = new Project(root);
  project.init({ name: 'scene', render: 'painted' });
  const img = blank(120, 80);
  if (opts.opaque) fillRect(img, 0, 0, 120, 80, [230, 220, 200]);
  fillRect(img, 10, 30, 20, 20, [200, 40, 40]);
  fillRect(img, 70, 20, 30, 40, [40, 40, 200]);
  fs.writeFileSync(path.join(root, 'tavern.png'), await encode(img));
  await ensureSceneAsset(project, { assetId: 'tavern', image: 'tavern.png' });
  return { root, project };
}

describe('scenes (Phase 17)', () => {
  it('keep where each prop stood, and export as a layout', async () => {
    const { project } = await sceneProject();
    // objects come in reading order: the blue box (top 20) first
    const r = await extractObjects(project, { assetId: 'tavern', names: ['barrel', 'crate'] });
    expect(r.objects.map(o => o.assetId)).toEqual(['barrel', 'crate']);
    expect(project.asset('crate').placement).toMatchObject({ scene: 'tavern', bbox: { left: 10, top: 30, width: 20, height: 20 }, x: 20, y: 50, scale: 1 });
    expect(scenePlacements(project, 'tavern').map(a => a.id)).toEqual(['crate', 'barrel']); // back to front: the crate's bottom is higher
    const layout = sceneLayout(project, 'tavern');
    expect(layout).toEqual({ scene: 'tavern', width: 120, height: 80, objects: [{ id: 'crate', sprite: 'crate-sprite', x: 20, y: 50, z: 50 }, { id: 'barrel', sprite: 'barrel-sprite', x: 85, y: 60, z: 60 }] });
    // with the props and no frames of its own, the scene still sends its layout
    for (const id of ['crate', 'barrel']) await normaliseAsset(project, { assetId: id });
    const all = await exportProject(project);
    const content = JSON.parse(fs.readFileSync(path.join(project.exportDir(), 'content.json'), 'utf8'));
    expect(content.find((i: any) => i.name === 'tavern-layout').args[0].objects).toHaveLength(2);
    expect(all.exported.map(e => e.assetId).sort()).toEqual(['barrel', 'crate']);
    // with frames, its own export carries it too
    await normaliseAsset(project, { assetId: 'tavern' });
    const scene = await exportAsset(project, 'tavern');
    expect(scene.items.some(i => i.name === 'tavern-layout')).toBe(true);
    expect(fs.existsSync(path.join(project.exportDir(), 'tavern', 'tavern-layout.json'))).toBe(true);
  });

  it('matte an opaque mockup into one layer, so extract_objects cuts from it', async () => {
    const { root, project } = await sceneProject({ opaque: true });
    const { client: replicate, calls } = fakeReplicate();
    const providers = Providers.of({ replicate });
    const r = await matteScene(project, providers, { assetId: 'tavern', timeoutSec: 5 });
    expect(r.done).toHaveLength(1);
    expect(calls.find(c => c.method === 'POST')!.url).toMatch(/bria\/remove-background/);
    expect(latestMatte(project, 'tavern')).toBe(`layers:${r.done[0]}/1`);

    // through MCP: matte: true reuses it, and refuses an image that has transparency already
    const server = createServer(root, { providers });
    const client = new Client({ name: 'test', version: '0' });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    const cut = await client.callTool({ name: 'extract_objects', arguments: { assetId: 'tavern', matte: true, dryRun: true } });
    expect(cut.isError).toBeFalsy();
    expect(textOf(cut)).toMatch(/object\(s\)/);
    expect(calls.filter(c => c.method === 'POST')).toHaveLength(1);
    await client.close();
    const { project: clear } = await sceneProject();
    const s2 = createServer(clear.root, { providers });
    const c2 = new Client({ name: 'test', version: '0' });
    const [a2, b2] = InMemoryTransport.createLinkedPair();
    await Promise.all([s2.connect(a2), c2.connect(b2)]);
    expect(textOf(await c2.callTool({ name: 'extract_objects', arguments: { assetId: 'tavern', matte: true } }))).toMatch(/transparency already/);
    await c2.close();
  });

  it('build the props in 3D at once, laid out (SAM 3D with a mask each)', async () => {
    const { project } = await sceneProject();
    await extractObjects(project, { assetId: 'tavern', names: ['barrel', 'crate'] });
    const glb = writeGlb({ meshes: primitiveMeshes([{ type: 'box', position: [0, 0.5, 0], size: [1, 1, 1] }]) });
    const calls: { url: string; body?: any }[] = [];
    let polls = 0;
    const fetchImpl = (async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (url.startsWith('https://v3.fal.media/')) return new Response(new Uint8Array(glb), { status: 200 });
      if ((init?.method ?? 'GET') === 'POST') return json(200, { request_id: 'r1', status_url: 'https://queue.fal.run/fal-ai/sam-3/requests/r1/status', response_url: 'https://queue.fal.run/fal-ai/sam-3/requests/r1' });
      if (url.endsWith('/status')) return json(200, ++polls < 2 ? { status: 'IN_PROGRESS' } : { status: 'COMPLETED' });
      return json(200, {
        model_glb: { url: 'https://v3.fal.media/files/scene.glb', file_name: 'scene.glb' },
        individual_glbs: [{ url: 'https://v3.fal.media/files/0.glb' }, { url: 'https://v3.fal.media/files/1.glb' }],
        metadata: [
          { object_index: 0, rotation: [[0, 0, 0, 1]], translation: [[-1, 0, 2]], scale: [[1, 1, 1]] },
          { object_index: 1, rotation: [[0, 0.7, 0, 0.7]], translation: [[1, 0, 2]], scale: [[1, 1, 1]] },
        ],
      });
    }) as typeof fetch;
    const fal = new FalClient({ apiKey: 'test', fetch: fetchImpl, pollInterval: 1, retryDelays: [] });
    const r = await sceneBlockout(project, Providers.of({ fal }), { assetId: 'tavern', timeoutSec: 5 });
    if (r.pending.length) await collectPending(project, Providers.of({ fal }), 'tavern', 5);
    const sent = calls.find(c => c.body?.image_url)!.body;
    expect(sent.mask_urls).toHaveLength(2);
    expect(sent.prompt).toBeUndefined();
    expect(project.asset('tavern').model).toMatchObject({ source: 'fal:sam3d' });
    // scenePlacements' order is the masks' order: crate, then barrel
    expect(project.asset('crate').model).toMatchObject({ source: 'fal:sam3d:tavern', pose: { object_index: 0 } });
    expect(project.asset('barrel').model!.pose).toMatchObject({ object_index: 1 });
    expect(fs.existsSync(path.join(project.assetDir('crate'), project.asset('crate').model!.file))).toBe(true);
    await expect(sceneBlockout(project, Providers.of({ fal }), { assetId: 'crate' })).rejects.toThrow(/not a scene/);
  });
});

describe('the web app (Phase 17)', () => {
  it("paints tiles' fields, cuts a scene's objects and shows its layout", async () => {
    const { startWebServer } = await import('../src/web/server.js');
    const project = tilesProject();
    const { client } = fakePixelLab({ count: 2 });
    await generateTilesPro(project, Providers.of({ pixellab: client }), { assetId: 'stones', description: '1) stone 2) moss', tileSize: 16, timeoutSec: 5 });
    const scene = await sceneProject();
    const tilesWeb = await startWebServer(project, Providers.of({}), { port: 0 });
    const sceneWeb = await startWebServer(scene.project, Providers.of({}), { port: 0 });
    const call = async (base: string, p: string, method = 'GET', body?: unknown) => {
      const res = await fetch(`${base}/api/${p}`, { method, headers: body === undefined ? {} : { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
      return { status: res.status, body: await res.json() };
    };
    try {
      const names = Object.keys(project.asset('stones').tileset!.tiles);
      const saved = await call(tilesWeb.url, 'assets/stones/tiles', 'PATCH', { tiles: { [names[0]]: { fields: { solid: true, cost: 2 } } } });
      expect(saved.status).toBe(200);
      expect(project.asset('stones').tileset!.tiles[names[0]].fields).toEqual({ solid: true, cost: 2 });
      expect((await call(tilesWeb.url, 'assets/stones/tiles', 'PATCH', { tiles: { nope: { fields: {} } } })).status).toBe(400);

      const dry = await call(sceneWeb.url, 'assets/tavern/objects', 'POST', { dryRun: true });
      expect(dry.body.objects).toHaveLength(2);
      expect(dry.body.objects[0].thumb).toMatch(/^data:image\/png;base64,/);
      const cut = await call(sceneWeb.url, 'assets/tavern/objects', 'POST', { only: [2], names: ['barrel'] });
      expect(cut.body.objects.map((o: any) => o.assetId)).toEqual(['barrel']);
      const layout = await call(sceneWeb.url, 'assets/tavern/layout');
      expect(layout.body).toMatchObject({ opaque: false, layout: { objects: [{ id: 'barrel' }] } });
    } finally {
      await tilesWeb.close();
      await sceneWeb.close();
    }
  });
});
