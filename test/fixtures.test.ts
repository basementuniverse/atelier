import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { Project } from '../src/core/project.js';
import { generateImage } from '../src/core/generate.js';
import { importProxyStep } from '../src/core/proxy.js';
import { budgetStatus } from '../src/core/costs.js';
import { ensureTilesetAsset, importPixelLabTileset } from '../src/core/tiles.js';
import { LudoClient } from '../src/providers/ludo.js';
import { OpenAIClient } from '../src/providers/openai.js';
import { PixelLabClient } from '../src/providers/pixellab.js';
import { ReplicateClient } from '../src/providers/replicate.js';
import { decomposeLayers, listLayerSets } from '../src/core/layers.js';
import { blank, encode } from '../src/image/raw.js';
import { Providers } from '../src/providers/registry.js';
import { fillRect, figurePng, tempDir } from './helpers.js';

/** Real responses from the live runs of 1 Nov 2026, with images cut down. These shapes were guesses until then. */
const fixture = (name: string) => fs.readFileSync(path.join(import.meta.dirname, 'fixtures', name), 'utf8');
const answering = (body: string) => (async () => new Response(body, { status: 200, headers: { 'content-type': 'application/json' } })) as unknown as typeof fetch;

describe('real responses', () => {
  it('OpenAI: gpt-image-2.5-flare, a 1024×1024 PNG priced from its tokens', async () => {
    const project = new Project(tempDir());
    project.init({ name: 'real', render: 'painted' });
    project.createAsset({ id: 'lantern', kind: 'prop', description: 'a brass lantern', canvas: { width: 128, height: 128 }, directions: '1' });
    const client = new OpenAIClient({ apiKey: 't', fetch: answering(fixture('openai-image.json')) });
    const r = await generateImage(project, Providers.of({ openai: client }), { assetId: 'lantern', timeoutSec: 5 });
    expect(r.done).toHaveLength(1);
    expect(project.listFrameFiles('lantern', 'raw', 'stand', 'default')).toHaveLength(1);
    // 54 text tokens in, 439 image tokens out: what the ledger showed live
    expect(budgetStatus(project).session.usd).toBeCloseTo(0.01344, 5);
  });

  it('Replicate: 8 layers billed, 7 delivered at half size after the safety filter', async () => {
    const real = JSON.parse(fixture('replicate-layers.json'));
    const layer = blank(16, 8);
    fillRect(layer, 2, 2, 4, 4, [150, 100, 50]);
    const png = await encode(layer);
    const fetchImpl = (async (input: string | URL, init?: RequestInit) => {
      if (String(input).includes('replicate.delivery')) return new Response(new Uint8Array(png));
      const body = init?.method === 'POST' ? { ...real, status: 'starting', output: null } : real;
      return new Response(JSON.stringify(body), { status: init?.method === 'POST' ? 201 : 200 });
    }) as unknown as typeof fetch;

    const project = new Project(tempDir());
    project.init({ name: 'real', render: 'painted' });
    const scene = blank(32, 16);
    fillRect(scene, 0, 0, 32, 16, [90, 140, 90]);
    const file = path.join(project.styleDir, 'refs', 'tavern.png');
    fs.writeFileSync(file, await encode(scene));
    const client = new ReplicateClient({ apiKey: 't', fetch: fetchImpl, pollInterval: 1 });
    const r = await decomposeLayers(project, Providers.of({ replicate: client }), { assetId: 'tavern', image: project.rel(file), layers: 8, timeoutSec: 5 });

    expect(r.warnings.join('\n')).toMatch(/Asked for 8 layers and got 7/);
    expect(listLayerSets(project, 'tavern')[0].layers).toHaveLength(7);
    // $0.03 + 8 × $0.01: metrics.image_output_count, not the 7 URLs
    expect(budgetStatus(project).session.usd).toBeCloseTo(0.11, 5);
    expect(real.model).toBe('qwen/qwen-image-layered');
  });

  it('Ludo: a finished animate job is one sheet, 16 frames on a 4×4 grid', async () => {
    const png = await figurePng({ size: 64 });
    const client = new LudoClient({ apiKey: 't', fetch: (async () => new Response(new Uint8Array(png))) as unknown as typeof fetch });
    const images = await client.resultImages(JSON.parse(fixture('ludo-animate-result.json')));
    expect(images).toHaveLength(1);
    expect(images[0].sheet).toEqual({ columns: 4, rows: 4, count: 16 });
  });

  it('Ludo: directional stills are one image per view, keyed by the way the figure faces', async () => {
    const png = await figurePng({ size: 64 });
    const client = new LudoClient({ apiKey: 't', fetch: (async () => new Response(new Uint8Array(png))) as unknown as typeof fetch });
    const images = await client.resultImages(JSON.parse(fixture('ludo-directional-stills.json')));
    expect(images.map(i => i.direction)).toEqual(['south-west', 'west', 'north-west', 'north']);
  });

  it('Ludo: a finished create3DModel job lands as a GLB in sources/, with its snapshots', async () => {
    const project = new Project(tempDir());
    project.init({ name: 'real', render: 'painted' });
    project.createAsset({ id: 'dwarf', description: 'a dwarf', canvas: { width: 128, height: 128 }, directions: '8' });
    const png = await figurePng({ size: 64 });
    const client = new LudoClient({ apiKey: 't', fetch: (async () => new Response(new Uint8Array(png))) as unknown as typeof fetch });
    const job = { id: 'j', status: 'completed', raw: { result: JSON.parse(fixture('ludo-3d-model.json')) } } as const;
    const op = { id: 'gen_1', kind: 'proxy', provider: 'ludo', proxy: { step: 'model', sourceHash: 'h', model: 'prop', redrawn: false } };
    expect(await importProxyStep(project, client, 'dwarf', op as never, [job])).toEqual([]);
    const model = project.asset('dwarf').proxy!.model!;
    expect(model.file).toMatch(/sources\/gen_1\/model\.glb$/);
    expect(model.url).toMatch(/\.glb$/);
    expect(fs.readdirSync(project.sourcesDir('dwarf', 'gen_1')).filter(f => f.startsWith('snapshot-'))).toHaveLength(4);
  });

  it('PixelLab: a tileset read from GET /tilesets/{id}, tiles named by their corners', async () => {
    const project = new Project(tempDir());
    project.init({ name: 'real' });
    await ensureTilesetAsset(project, { assetId: 'beach', tileSize: 16, description: 'd' });
    const client = new PixelLabClient({ apiKey: 't', fetch: answering(fixture('pixellab-tileset.json')), pollInterval: 1 });
    const op = { id: 'gen_1', kind: 'tileset', provider: 'pixellab', jobs: [], tilesetId: 'dd88cec9', terrains: ['water', 'sand'] };
    const warnings = await importPixelLabTileset(project, client, 'beach', op as never, []);
    // cut down to four of the real sixteen
    expect(warnings).toEqual(['Expected 16 tiles (25 for cliff sets), got 4.']);
    const { tiles, terrains } = project.asset('beach').tileset!;
    expect(terrains).toEqual(['water', 'sand']);
    expect(Object.keys(tiles)).toHaveLength(4);
    for (const [name, tile] of Object.entries(tiles)) {
      expect(name).toMatch(/^(water|sand|water-sand-[01]{4})$/);
      for (const corner of Object.values(tile.corners!)) expect(['water', 'sand']).toContain(corner);
    }
  });
});
