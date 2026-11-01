import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { Project } from '../src/core/project.js';
import { Providers } from '../src/providers/registry.js';
import { ReplicateClient, ReplicateError, outputUrls, replicateUsage } from '../src/providers/replicate.js';
import { decomposeLayers, extractObjects, listLayerSets } from '../src/core/layers.js';
import { listCandidates, removeBackground, selectCandidate } from '../src/core/generate.js';
import { importFrames, normaliseAsset } from '../src/core/ops.js';
import { cancelPending } from '../src/core/pipeline.js';
import { exportAsset } from '../src/export/export.js';
import { BudgetError } from '../src/core/costs.js';
import { blank, decode, encode } from '../src/image/raw.js';
import { fillRect, figurePng, tempDir } from './helpers.js';
import { fakeReplicate } from './fakes.js';

async function mockup(project: Project, w = 96, h = 64): Promise<string> {
  const img = blank(w, h);
  fillRect(img, 0, 0, w, h, [90, 140, 90]);
  fillRect(img, 4, h - 20, 12, 12, [150, 100, 50]);
  const file = path.join(project.styleDir, 'refs', 'tavern.png');
  fs.writeFileSync(file, await encode(img));
  return project.rel(file);
}

function setup(opts: Parameters<typeof fakeReplicate>[0] = {}, render: 'painted' | 'pixel' = 'painted') {
  const project = new Project(tempDir());
  project.init({ name: 'test', render });
  const rep = fakeReplicate(opts);
  return { project, ...rep, providers: Providers.of({ replicate: rep.client }) };
}

describe('Replicate client', () => {
  it('maps the layered request onto the model input', () => {
    const input = ReplicateClient.layersInput({ image: Buffer.from('x'), layers: 5, seed: 7 }, { layersModel: 'qwen/qwen-image-layered', mattingModel: 'bria/remove-background', depthModel: 'x', goFast: true });
    expect(input).toMatchObject({ num_layers: 5, description: 'auto', go_fast: true, seed: 7, output_format: 'png' });
    expect(String(input.image)).toMatch(/^data:image\/png;base64,/);
  });

  it('prices runs from the list prices', () => {
    expect(replicateUsage('qwen/qwen-image-layered', { go_fast: true }, 4)?.usd).toBeCloseTo(0.07);
    expect(replicateUsage('qwen/qwen-image-layered', { go_fast: false }, 4)?.usd).toBeCloseTo(0.11);
    expect(replicateUsage('bria/remove-background', {}, 1)).toMatchObject({ unit: 'usd', usd: 0.018, estimated: true });
    expect(replicateUsage('someone/other-model', {}, 1)).toBeUndefined();
  });

  it('finds output URLs in any shape', () => {
    expect(outputUrls(['https://a/1.png', 'https://a/2.png'])).toHaveLength(2);
    expect(outputUrls('https://a/1.png')).toEqual(['https://a/1.png']);
    expect(outputUrls({ image: 'https://a/1.png', meta: 'text' })).toEqual(['https://a/1.png']);
  });

  it('runs a community model by version through /predictions', async () => {
    const { client, calls } = fakeReplicate();
    const sub = await client.predict(`acme/matte:${'a'.repeat(64)}`, { image: `data:image/png;base64,${(await figurePng({ size: 8 })).toString('base64')}` });
    expect(calls[0].url).toBe('https://api.replicate.com/v1/predictions');
    expect(calls[0].body.version).toBe('a'.repeat(64));
    expect(calls[0].headers?.Authorization).toBe('Bearer test-replicate');
    expect(sub.jobs).toEqual([{ jobId: 'rep1' }]);
  });

  it('waits out a rate limit on create, which started nothing', async () => {
    const { fetchImpl, calls } = fakeReplicate();
    let throttled = 2;
    const limited = (async (input: string | URL, init?: RequestInit) => {
      if (init?.method === 'POST' && throttled-- > 0) return new Response('{"detail":"Request was throttled.","status":429,"retry_after":0}', { status: 429 });
      return fetchImpl(input, init);
    }) as typeof fetch;
    const client = new ReplicateClient({ apiKey: 'x', fetch: limited, pollInterval: 1, retryDelays: [1] });
    const sub = await client.predict('bria/remove-background', { image: `data:image/png;base64,${(await figurePng({ size: 8 })).toString('base64')}` });
    expect(sub.jobs).toEqual([{ jobId: 'rep1' }]);
    expect(calls.filter(c => c.method === 'POST')).toHaveLength(1);

    throttled = 99;
    const giveUp = new ReplicateClient({ apiKey: 'x', fetch: limited, pollInterval: 1, retryDelays: [1], createRetries: 1 });
    await expect(giveUp.predict('bria/remove-background', { image: 'x' })).rejects.toThrow(/HTTP 429/);
  });

  it('explains HTTP errors', async () => {
    const client = new ReplicateClient({ apiKey: 'bad', fetch: (async () => new Response('{"detail":"no"}', { status: 401 })) as typeof fetch });
    await expect(client.getJob('x')).rejects.toThrow(ReplicateError);
    await expect(client.getJob('x')).rejects.toThrow(/REPLICATE_API_TOKEN/);
  });
});

describe('decompose_layers (mocked Replicate)', () => {
  it('creates a scene asset from a mockup and keeps the layers full-size', async () => {
    const { project, providers, calls } = setup();
    const image = await mockup(project);
    const r = await decomposeLayers(project, providers, { assetId: 'tavern', image, timeoutSec: 5 });
    expect(r.warnings).toEqual([]);
    const asset = project.asset('tavern');
    expect(asset).toMatchObject({ kind: 'scene', canvas: { width: 96, height: 64 }, directions: ['default'] });
    expect(project.listFrameFiles('tavern', 'raw', 'stand', 'default')).toHaveLength(1);

    const create = calls.find(c => c.url.endsWith('/models/qwen/qwen-image-layered/predictions'))!;
    expect(create.body.input).toMatchObject({ num_layers: 4, description: 'auto', go_fast: true, output_format: 'png' });

    const [set] = listLayerSets(project, 'tavern');
    expect(set.genId).toBe(r.done[0]);
    expect(set.layers).toHaveLength(4);
    expect(set.layers[0].coverage).toBe(1);
    for (const l of set.layers) {
      const img = await decode(path.resolve(project.root, l.file));
      expect([img.width, img.height]).toEqual([96, 64]);
    }
    const ledger = project.db().ledger();
    expect(ledger).toHaveLength(1);
    expect(ledger[0]).toMatchObject({ provider: 'replicate', unit: 'usd', estimated: true });
    expect(ledger[0].usd).toBeCloseTo(0.07);
    expect(project.provenance('tavern').map(e => e.op)).toEqual(['scene_import', 'decompose_layers']);
  });

  it('brings layers back to the source size when the model works at another', async () => {
    const { project, providers } = setup({ layerScale: 2 });
    const r = await decomposeLayers(project, providers, { assetId: 'tavern', image: await mockup(project), layers: 3, timeoutSec: 5 });
    expect(r.warnings.join('\n')).toMatch(/came back at 192×128; scaled up to the source's 96×64\./);
    const [set] = listLayerSets(project, 'tavern');
    expect(set.layers).toHaveLength(3);
    const img = await decode(path.resolve(project.root, set.layers[2].file));
    expect([img.width, img.height]).toEqual([96, 64]);
  });

  it('gives half-size layers the source\'s detail back', async () => {
    const { project, providers } = setup({ layerScale: 0.5 });
    const r = await decomposeLayers(project, providers, { assetId: 'tavern', image: await mockup(project, 192, 128), timeoutSec: 5 });
    expect(r.warnings.join('\n')).toMatch(/came back at 96×64; scaled up to the source's 192×128, with the source's detail put back where they match it \(\d+% of solid pixels\)/);
    const [set] = listLayerSets(project, 'tavern');
    expect(set).toMatchObject({ source: { width: 192, height: 128 }, returned: { width: 96, height: 64 } });
  });

  it('reports a failed prediction and expired outputs', async () => {
    const failed = setup({ fail: true });
    const r = await decomposeLayers(failed.project, failed.providers, { assetId: 'tavern', image: await mockup(failed.project), timeoutSec: 5 });
    expect(r.warnings.join('\n')).toMatch(/CUDA out of memory/);
    expect(failed.project.db().job(r.done[0])!.status).toBe('failed');

    const expired = setup({ dataRemoved: true });
    const e = await decomposeLayers(expired.project, expired.providers, { assetId: 'tavern', image: await mockup(expired.project), timeoutSec: 5 });
    expect(e.warnings.join('\n')).toMatch(/outputs were deleted/);
  });

  it('leaves the prediction pending on timeout and cancels it', async () => {
    const { project, fetchImpl } = setup();
    const slow = Providers.of({ replicate: new ReplicateClient({ apiKey: 'x', fetch: fetchImpl, pollInterval: 50 }) });
    const r = await decomposeLayers(project, slow, { assetId: 'tavern', image: await mockup(project), timeoutSec: 0 });
    expect(r.pending).toHaveLength(1);
    expect(await cancelPending(project, slow, r.pending[0].id)).toMatch(/Cancelled/);
  });

  it('refuses a run the session budget cannot cover', async () => {
    const { project, providers } = setup();
    project.updateConfig({ budgets: { perSessionUsd: 0.05 } });
    await expect(decomposeLayers(project, providers, { assetId: 'tavern', image: await mockup(project), timeoutSec: 5 })).rejects.toThrow(BudgetError);
  });

  it('needs an image for a new asset', async () => {
    const { project, providers } = setup();
    await expect(decomposeLayers(project, providers, { assetId: 'nothing', timeoutSec: 5 })).rejects.toThrow(/no image/);
  });
});

describe('extract_objects', () => {
  it('turns each object in the layers into a prop asset that exports', async () => {
    const { project, providers } = setup();
    await decomposeLayers(project, providers, { assetId: 'tavern', image: await mockup(project), timeoutSec: 5 });

    const dry = await extractObjects(project, { assetId: 'tavern', dryRun: true });
    expect(dry.objects.map(o => o.label)).toEqual(['layer 2 #1', 'layer 2 #2', 'layer 3 #1']);
    expect(dry.skipped.map(s => s.label)).toEqual(['layer 1 #1', 'layer 4']);
    expect(project.hasAsset('tavern-obj-01')).toBe(false);
    expect(dry.sheet).toBeInstanceOf(Buffer);

    const r = await extractObjects(project, { assetId: 'tavern', names: ['crate'] });
    expect(r.objects.map(o => o.assetId)).toEqual(['crate', 'tavern-obj-01', 'tavern-obj-02']);

    // the lamp and its floating flame are one object: 4×26 plus 2px padding
    const lamp = project.asset('tavern-obj-02');
    expect(lamp).toMatchObject({ kind: 'prop', canvas: { width: 8, height: 30 }, baselineY: 27, pivot: { x: 4, y: 27 }, directions: ['default'] });
    const crate = project.asset('crate');
    expect(crate.canvas).toEqual({ width: 16, height: 16 });
    expect(project.provenance('crate')[0].note).toMatch(/tavern layer 2 #1: 12×12 at \(4, 44\)/);

    await normaliseAsset(project, { assetId: 'crate' });
    const frame = await decode(project.listFrameFiles('crate', 'frames', 'stand', 'default')[0]);
    // the crate's lowest row sits on the baseline, centred on the pivot
    let lowest = -1;
    for (let y = 0; y < frame.height; y++) for (let x = 0; x < frame.width; x++) if (frame.data[(y * frame.width + x) * 4 + 3]) lowest = y;
    expect(lowest).toBe(crate.baselineY);
    const exported = await exportAsset(project, 'crate');
    expect(fs.existsSync(exported.sheet)).toBe(true);
  });

  it('can scale a mockup drawn bigger than the game', async () => {
    const { project, providers } = setup();
    await decomposeLayers(project, providers, { assetId: 'tavern', image: await mockup(project), timeoutSec: 5 });
    await extractObjects(project, { assetId: 'tavern', sources: ['layers:2'], scale: 0.5, padding: 1 });
    expect(project.asset('tavern-obj-01').canvas).toEqual({ width: 8, height: 8 });
  });

  it('offers objects as candidates for an existing asset', async () => {
    const { project, providers } = setup();
    await decomposeLayers(project, providers, { assetId: 'tavern', image: await mockup(project), timeoutSec: 5 });
    project.createAsset({ id: 'barrel', kind: 'prop', description: 'a barrel', canvas: { width: 24, height: 24 }, directions: '1' });
    const r = await extractObjects(project, { assetId: 'tavern', into: 'candidates', targetAssetId: 'barrel', sources: ['layers:2'] });
    const [set] = listCandidates(project, 'barrel');
    expect(set.genId).toBe(r.candidates);
    expect(set.files).toHaveLength(2);
    expect((await decode(set.files[0])).width).toBe(24);
    const picked = await selectCandidate(project, { assetId: 'barrel', genId: set.genId, index: 2 });
    expect(picked.direction).toBe('default');
  });

  it('skips faint objects: shadows, glows and ghosts of other layers', async () => {
    const layers = async (w: number, h: number) => {
      const crate = blank(w, h);
      fillRect(crate, 4, 4, 12, 12, [150, 100, 50]);
      const shadow = blank(w, h);
      fillRect(shadow, 30, 10, 30, 20, [10, 10, 10]);
      for (let i = 3; i < shadow.data.length; i += 4) if (shadow.data[i]) shadow.data[i] = 90;
      return Promise.all([crate, shadow].map(encode));
    };
    const { project, providers } = setup({ layers });
    await decomposeLayers(project, providers, { assetId: 'tavern', image: await mockup(project), layers: 2, timeoutSec: 5 });
    const r = await extractObjects(project, { assetId: 'tavern', dryRun: true });
    expect(r.objects.map(o => o.label)).toEqual(['layer 1 #1']);
    expect(r.skipped).toEqual([{ label: 'layer 2 #1', reason: expect.stringMatching(/^faint \(0% solid/) }]);
    const kept = await extractObjects(project, { assetId: 'tavern', dryRun: true, minSolid: 0 });
    expect(kept.objects).toHaveLength(2);
  });

  it('keeps the copy closest to the source of an object on two layers', async () => {
    // qwen drew the stool twice, one copy darker than the mockup
    const layers = async (w: number, h: number) => {
      const dark = blank(w, h);
      fillRect(dark, 4, h - 20, 12, 12, [60, 40, 20]);
      const lit = blank(w, h);
      fillRect(lit, 4, h - 20, 13, 12, [150, 100, 50]);
      const other = blank(w, h);
      fillRect(other, 40, 4, 10, 10, [0, 0, 200]);
      return Promise.all([dark, lit, other].map(encode));
    };
    const { project, providers } = setup({ layers });
    await decomposeLayers(project, providers, { assetId: 'tavern', image: await mockup(project), layers: 3, timeoutSec: 5 });
    const r = await extractObjects(project, { assetId: 'tavern', dryRun: true });
    expect(r.objects.map(o => o.label)).toEqual(['layer 2 #1', 'layer 3 #1']);
    expect(r.skipped).toEqual([{ label: 'layer 1 #1', reason: 'the same object as layer 2 #1, further from the source' }]);
  });

  it('cuts objects from any image with transparency, without layers', async () => {
    const project = new Project(tempDir());
    project.init({ name: 'test', render: 'pixel' });
    project.createAsset({ id: 'sheet', kind: 'scene', description: 'props on transparency', canvas: { width: 64, height: 32 }, directions: ['default'] });
    const img = blank(64, 32);
    fillRect(img, 2, 2, 10, 10, [200, 0, 0]);
    fillRect(img, 40, 10, 8, 20, [0, 0, 200]);
    const file = path.join(project.root, 'props.png');
    fs.writeFileSync(file, await encode(img));
    await importFrames(project, { assetId: 'sheet', animation: 'stand', direction: 'default', files: ['props.png'] });
    const r = await extractObjects(project, { assetId: 'sheet', prefix: 'item' });
    expect(r.objects.map(o => o.assetId)).toEqual(['item-01', 'item-02']);
    expect(project.asset('item-02').canvas).toEqual({ width: 12, height: 24 });
  });
});

describe('remove_background via Replicate', () => {
  it('is the fallback when no other provider can remove backgrounds', async () => {
    const { project, providers, calls } = setup();
    project.createAsset({ id: 'hero', description: 'fox', canvas: { width: 32, height: 32 }, directions: '1' });
    await importFrames(project, { assetId: 'hero', animation: 'stand', direction: 'default', files: [await (async () => {
      fs.writeFileSync(path.join(project.root, 'hero.png'), await figurePng({ size: 32 }));
      return 'hero.png';
    })()] });
    const r = await removeBackground(project, providers, { assetId: 'hero', animation: 'stand', timeoutSec: 5 });
    expect(r.warnings).toEqual([]);
    const create = calls.find(c => c.url.endsWith('/models/bria/remove-background/predictions'))!;
    expect(create.body.input.preserve_alpha).toBe(true);
    expect(project.db().ledger()[0].usd).toBeCloseTo(0.018);
  });
});
