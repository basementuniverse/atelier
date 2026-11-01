import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { Project } from '../src/core/project.js';
import { Providers } from '../src/providers/registry.js';
import { LUDO_VIEW, LudoClient, turnDirection } from '../src/providers/ludo.js';
import { generateImage, generateRotation } from '../src/core/generate.js';
import { collectPending } from '../src/core/pipeline.js';
import { BudgetError } from '../src/core/costs.js';
import { proxyPreview } from '../src/core/proxy.js';
import { alphaBBox, decode, imageSize } from '../src/image/raw.js';
import { figurePng, tempDir } from './helpers.js';
import { fakeLudo, type Call } from './fakes.js';

function setup(opts: Parameters<typeof fakeLudo>[0] = {}) {
  const project = new Project(tempDir());
  project.init({ name: 'test', render: 'painted' });
  project.createAsset({ id: 'hero', description: 'a red fox adventurer', canvas: { width: 32, height: 32 }, directions: '8' });
  const ludo = fakeLudo(opts);
  return { project, ...ludo, providers: Providers.of({ ludo: ludo.client }) };
}

const hits = (calls: Call[], end: string) => calls.filter(c => c.method === 'POST' && c.url.endsWith(end));
const spent = (project: Project) => project.db().ledger().reduce((t, e) => t + e.amount, 0);

describe('proxy rotation (mocked API)', () => {
  it('runs the chain, keeps the GLB in sources/ and lands stills in raw/, flipping the mirrored directions', async () => {
    const { project, providers, calls } = setup();
    await generateImage(project, providers, { assetId: 'hero', timeoutSec: 5 });
    const r = await generateRotation(project, providers, { assetId: 'hero', method: 'proxy', timeoutSec: 5 });
    expect(r.pending).toEqual([]);
    expect(r.warnings).toEqual([]);

    expect(hits(calls, '/assets/3d-model/image')).toHaveLength(0); // the redraw put the character in an A-pose
    const model = hits(calls, '/assets/3d-model')[0];
    expect(model.body).toMatchObject({ model: 'prop', async: true });
    expect(model.body.image).toMatch(/^data:image\/png;base64,/);

    const stills = hits(calls, '/assets/sprite/directional-stills')[0];
    expect(stills.body.model).toMatch(/^https:\/\/cdn\.test\/model-/);
    // s is the source; ne, e and se are flips
    expect(stills.body.directions).toEqual(['SW', 'W', 'NW', 'N']);
    expect(stills.body).toMatchObject({ perspective: 'low', style_id: 'plain_3d' });

    const proxy = project.asset('hero').proxy!;
    expect(proxy.model).toMatchObject({ generator: 'prop', redrawn: false, yaw: 0 });
    expect(fs.readFileSync(path.join(project.root, proxy.model!.file)).toString()).toBe('glTF fake model');
    expect(proxy.model!.file).toContain('/sources/');

    expect(Object.keys(project.framesOnDisk('hero', 'raw').stand).sort()).toEqual(['e', 'n', 'ne', 'nw', 's', 'se', 'sw', 'w']);
    const flipped = fs.readFileSync(project.listFrameFiles('hero', 'raw', 'stand', 'e')[0]);
    expect(flipped.length).toBeGreaterThan(0);
    expect(spent(project)).toBe(2 + 4 + 2); // image, prop model, 4 stills
    expect(project.provenance('hero').map(e => e.op)).toEqual(['generate_image', 'proxy_model', 'generate_rotation']);
    expect(project.provenance('hero').find(e => e.op === 'proxy_model')!.affectsExport).toBe(false);
  });

  it('reads a view name as the way the figure faces', async () => {
    const png = await figurePng({ size: 64 });
    const client = new LudoClient({ apiKey: 't', fetch: (async () => new Response(new Uint8Array(png))) as unknown as typeof fetch });
    const images = await client.resultImages({ images: [{ direction: 'W', url: 'https://cdn.test/a.png' }] });
    expect(images[0].direction).toBe('west');
    expect(LUDO_VIEW.west).toBe('W');
  });

  it('turns directions clockwise', () => {
    expect(turnDirection('south', 90)).toBe('west');
    expect(turnDirection('north-west', 90)).toBe('north-east');
    expect(turnDirection('north', 270)).toBe('west');
    expect(turnDirection('east', 0)).toBe('east');
  });

  it('measures a model that came back turned and files each still under the way the figure really faces', async () => {
    // seen live: a hero model with its front in the W view
    const { project, providers, calls } = setup({ frontView: 'W', stillHeights: { N: 40 } });
    await generateImage(project, providers, { assetId: 'hero', timeoutSec: 5 });
    const r = await generateRotation(project, providers, { assetId: 'hero', method: 'proxy', proxy: { model: 'hero' }, directions: ['w'], timeoutSec: 5 });
    expect(r.warnings.join()).toMatch(/turned 90°/);
    expect(project.asset('hero').proxy!.model!.yaw).toBe(90);
    // a figure facing w sits in the view a quarter turn clockwise of it
    expect(hits(calls, '/assets/sprite/directional-stills')[0].body.directions).toEqual(['N']);
    expect(project.listFrameFiles('hero', 'raw', 'stand', 'w')).toHaveLength(1);
    expect(fs.readdirSync(project.sourcesDir('hero', r.done[r.done.length - 1])).filter(f => f.endsWith('.png'))).toEqual(['west-01.png']);

    // measured once: the next stills don't preview again
    const previews = hits(calls, '/assets/sprite/directional-preview').length;
    await generateRotation(project, providers, { assetId: 'hero', method: 'proxy', proxy: { model: 'hero' }, directions: ['n'], timeoutSec: 5 });
    expect(hits(calls, '/assets/sprite/directional-preview')).toHaveLength(previews);
    expect(hits(calls, '/assets/sprite/directional-stills')[1].body.directions).toEqual(['E']);
  });

  it('goes on, with a warning, when the facing cannot be checked', async () => {
    const { project, providers, calls } = setup({ failPreview: 503 });
    await generateImage(project, providers, { assetId: 'hero', timeoutSec: 5 });
    const r = await generateRotation(project, providers, { assetId: 'hero', method: 'proxy', directions: ['w'], timeoutSec: 5 });
    expect(r.warnings.join()).toMatch(/Couldn't check which way the model faces/);
    expect(hits(calls, '/assets/sprite/directional-stills')[0].body.directions).toEqual(['W']);
  });

  it('keeps one scale across the stills instead of fitting each alone', async () => {
    const { project, providers } = setup({ stillHeights: { SW: 60, W: 60, NW: 60, N: 30 } });
    await generateImage(project, providers, { assetId: 'hero', timeoutSec: 5 });
    await generateRotation(project, providers, { assetId: 'hero', method: 'proxy', timeoutSec: 5 });
    const height = async (file: string) => {
      const box = alphaBBox(await decode(file))!;
      return box.bottom - box.top + 1;
    };
    const sources = project.sourcesDir('hero', project.provenance('hero').at(-1)!.id!);
    const rendered = (await height(path.join(sources, 'north-04.png'))) / (await height(path.join(sources, 'west-02.png')));
    const raw = (await height(project.listFrameFiles('hero', 'raw', 'stand', 'n')[0])) / (await height(project.listFrameFiles('hero', 'raw', 'stand', 'w')[0]));
    expect(rendered).toBeLessThan(0.5);
    expect(raw).toBeCloseTo(rendered, 1);
  });

  it('sends the local GLB once the URL has gone', async () => {
    const { project, providers, calls, fetchImpl } = setup();
    await generateImage(project, providers, { assetId: 'hero', timeoutSec: 5 });
    await generateRotation(project, providers, { assetId: 'hero', method: 'proxy', directions: ['w'], timeoutSec: 5 });
    const gone: typeof fetch = (async (input: string | URL, init?: RequestInit) =>
      init?.method === 'HEAD' ? new Response(null, { status: 403 }) : fetchImpl(input, init)) as typeof fetch;
    const later = Providers.of({ ludo: new LudoClient({ apiKey: 'x', fetch: gone, pollInterval: 1, retryDelays: [1] }) });
    await generateRotation(project, later, { assetId: 'hero', method: 'proxy', directions: ['n'], timeoutSec: 5 });
    expect(hits(calls, '/assets/sprite/directional-stills')[1].body.model).toMatch(/^data:model\/gltf-binary;base64,/);
  });

  it('renders the source too when it is named, and the model still stands for the new still', async () => {
    const { project, providers, calls } = setup();
    await generateImage(project, providers, { assetId: 'hero', timeoutSec: 5 });
    await generateRotation(project, providers, { assetId: 'hero', method: 'proxy', directions: ['s', 'w'], timeoutSec: 5 });
    expect(hits(calls, '/assets/sprite/directional-stills')[0].body.directions).toEqual(['S', 'W']);
    await generateRotation(project, providers, { assetId: 'hero', method: 'proxy', directions: ['n'], timeoutSec: 5 });
    expect(hits(calls, '/assets/3d-model')).toHaveLength(1);
  });

  it('previews a style for free, without writing frames', async () => {
    const { project, providers, calls } = setup();
    await generateImage(project, providers, { assetId: 'hero', timeoutSec: 5 });
    await expect(proxyPreview(project, providers, { assetId: 'hero' })).rejects.toThrow(/no 3D model/);
    await generateRotation(project, providers, { assetId: 'hero', method: 'proxy', directions: ['w'], timeoutSec: 5 });
    const before = spent(project);
    const p = await proxyPreview(project, providers, { assetId: 'hero', style: 'painted', perspective: 'isometric' });
    expect((await imageSize(p.sheet)).width).toBeGreaterThan(0);
    expect(hits(calls, '/assets/sprite/directional-preview').at(-1)!.body).toMatchObject({ style_id: 'painted', perspective: 'isometric' });
    expect(spent(project)).toBe(before);
    expect(project.listFrameFiles('hero', 'raw', 'stand', 'n')).toHaveLength(0);
  });

  it('takes its defaults from the style guide', async () => {
    const { project, providers, calls } = setup();
    project.updateStyleGuide({ providerStyle: { ludo: { proxy: { model: 'hero', style: 'painted', styleParams: { ink: 'thin' }, perspective: 'isometric' } } } });
    await generateImage(project, providers, { assetId: 'hero', timeoutSec: 5 });
    await generateRotation(project, providers, { assetId: 'hero', method: 'proxy', directions: ['w'], timeoutSec: 5 });
    expect(hits(calls, '/assets/3d-model')[0].body.model).toBe('hero');
    expect(hits(calls, '/assets/sprite/directional-stills')[0].body).toMatchObject({ style_id: 'painted', style_params: { ink: 'thin' }, perspective: 'isometric' });
  });

  it('builds again when the back image changes, and can redraw first', async () => {
    const { project, providers, calls } = setup();
    await generateImage(project, providers, { assetId: 'hero', timeoutSec: 5 });
    await generateRotation(project, providers, { assetId: 'hero', method: 'proxy', directions: ['w'], timeoutSec: 5 });
    await generateRotation(project, providers, { assetId: 'hero', method: 'proxy', directions: ['n'], proxy: { backImage: 'raw:stand/w' }, timeoutSec: 5 });
    expect(hits(calls, '/assets/3d-model')).toHaveLength(2);
    expect(hits(calls, '/assets/3d-model')[1].body.back_image).toMatch(/^data:image/);

    await generateRotation(project, providers, { assetId: 'hero', method: 'proxy', directions: ['w'], proxy: { redraw: true }, timeoutSec: 5 });
    expect(hits(calls, '/assets/3d-model/image')).toHaveLength(1);
    expect(hits(calls, '/assets/3d-model')[2].body.image).toMatch(/^https:\/\/cdn\.test\/ready-/); // the redraw's URL, not a re-upload
    expect(project.asset('hero').proxy!.model).toMatchObject({ redrawn: true });
  });

  it('models the original, not the small still on the canvas', async () => {
    const { project, providers, calls } = setup({ imageSize: 768 });
    await generateImage(project, providers, { assetId: 'hero', timeoutSec: 5 });
    await generateRotation(project, providers, { assetId: 'hero', method: 'proxy', timeoutSec: 5 });
    const sent = Buffer.from(String(hits(calls, '/assets/3d-model')[0].body.image).split(',')[1], 'base64');
    expect(await imageSize(sent)).toEqual({ width: 768, height: 768 });
  });

  it('warns when the only picture is a small still', async () => {
    const { project, providers } = setup();
    project.writeFrames('hero', 'raw', 'stand', 's', [await figurePng({ size: 32 })]);
    const r = await generateRotation(project, providers, { assetId: 'hero', method: 'proxy', timeoutSec: 5 });
    expect(r.warnings.join()).toMatch(/32×32 still, which is small/);
  });

  it('reuses the model for a new style or direction, and builds again when asked or when the image changed', async () => {
    const { project, providers, calls } = setup();
    await generateImage(project, providers, { assetId: 'hero', timeoutSec: 5 });
    await generateRotation(project, providers, { assetId: 'hero', method: 'proxy', timeoutSec: 5 });
    await generateRotation(project, providers, { assetId: 'hero', method: 'proxy', proxy: { style: 'painted' }, directions: ['w'], timeoutSec: 5 });
    expect(hits(calls, '/assets/3d-model')).toHaveLength(1);
    expect(hits(calls, '/assets/sprite/directional-stills')[1].body).toMatchObject({ style_id: 'painted', directions: [LUDO_VIEW.west] });

    await generateRotation(project, providers, { assetId: 'hero', method: 'proxy', proxy: { rebuild: true }, directions: ['w'], timeoutSec: 5 });
    expect(hits(calls, '/assets/3d-model')).toHaveLength(2);

    await generateRotation(project, providers, { assetId: 'hero', method: 'proxy', proxy: { model: 'hero' }, directions: ['w'], timeoutSec: 5 });
    expect(hits(calls, '/assets/3d-model')).toHaveLength(3);
    expect(hits(calls, '/assets/3d-model')[2].body.model).toBe('hero');

    project.writeFrames('hero', 'raw', 'stand', 's', [await figurePng({ size: 28, canvas: 32 })]);
    await generateRotation(project, providers, { assetId: 'hero', method: 'proxy', directions: ['w'], timeoutSec: 5 });
    expect(hits(calls, '/assets/3d-model')).toHaveLength(4);
  });

  it('picks up after a timeout without paying twice', async () => {
    const { project, providers, calls, fetchImpl } = setup();
    await generateImage(project, providers, { assetId: 'hero', timeoutSec: 5 });
    const slow = Providers.of({ ludo: new LudoClient({ apiKey: 'x', fetch: fetchImpl, pollInterval: 50 }) });

    let r = await generateRotation(project, slow, { assetId: 'hero', method: 'proxy', proxy: { redraw: true }, timeoutSec: 0 });
    expect(r.pending).toHaveLength(1);
    expect(r.warnings.join()).toMatch(/job_wait/);
    expect(hits(calls, '/assets/3d-model')).toHaveLength(0);
    await expect(generateRotation(project, slow, { assetId: 'hero', method: 'proxy', proxy: { redraw: true }, timeoutSec: 5 })).rejects.toThrow(/still running/);

    await collectPending(project, providers, 'hero', 5);
    expect(hits(calls, '/assets/3d-model')).toHaveLength(0); // job_wait spends nothing
    expect(project.asset('hero').proxy?.image).toBeDefined();

    r = await generateRotation(project, providers, { assetId: 'hero', method: 'proxy', proxy: { redraw: true }, timeoutSec: 5 });
    expect(r.pending).toEqual([]);
    expect(hits(calls, '/assets/3d-model/image')).toHaveLength(1);
    expect(hits(calls, '/assets/3d-model')).toHaveLength(1);
  });

  it('refuses a chain the budget cannot finish before paying for any of it', async () => {
    const { project, providers, calls } = setup();
    project.updateConfig({ budgets: { perSessionUnits: { 'ludo:credits': 8 } } });
    await generateImage(project, providers, { assetId: 'hero', timeoutSec: 5 }); // 2
    await expect(generateRotation(project, providers, { assetId: 'hero', method: 'proxy', proxy: { model: 'hero' }, timeoutSec: 5 })).rejects.toThrow(BudgetError); // 2 + 15 + 2 > 8
    expect(hits(calls, '/assets/3d-model')).toHaveLength(0);
    await generateRotation(project, providers, { assetId: 'hero', method: 'proxy', timeoutSec: 5 }); // 2 + 4 + 2
    // once the model exists, only the stills are priced
    project.updateConfig({ budgets: { perSessionUnits: { 'ludo:credits': 8.5 } } });
    await generateRotation(project, providers, { assetId: 'hero', method: 'proxy', directions: ['w'], timeoutSec: 5 });
    expect(hits(calls, '/assets/3d-model')).toHaveLength(1);
  });

  it('reports a failed model and leaves nothing half-done', async () => {
    const { project, providers, calls } = setup({ failModel: true });
    await generateImage(project, providers, { assetId: 'hero', timeoutSec: 5 });
    const r = await generateRotation(project, providers, { assetId: 'hero', method: 'proxy', timeoutSec: 5 });
    expect(r.warnings.join()).toMatch(/could not build the model/);
    expect(hits(calls, '/assets/sprite/directional-stills')).toHaveLength(0);
    expect(project.asset('hero').proxy?.model).toBeUndefined();
  });

  it('refuses a source that is not a front view, a mistyped style, and a hero model with a back image', async () => {
    const { project, providers, calls } = setup();
    await generateImage(project, providers, { assetId: 'hero', timeoutSec: 5 });
    await expect(generateRotation(project, providers, { assetId: 'hero', method: 'proxy', from: 'w' })).rejects.toThrow(/front view/);
    await expect(generateRotation(project, providers, { assetId: 'hero', method: 'proxy', proxy: { style: 'paintd' } })).rejects.toThrow(/Styles: painted, render_3d/);
    await expect(generateRotation(project, providers, { assetId: 'hero', method: 'proxy', proxy: { model: 'hero', backImage: 'raw:stand/s' } })).rejects.toThrow(/front image only/);
    expect(hits(calls, '/assets/3d-model/image')).toHaveLength(0);
  });
});
