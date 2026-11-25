import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { Project } from '../src/core/project.js';
import { Providers } from '../src/providers/registry.js';
import { FalClient, falJobId, glbOf } from '../src/providers/fal.js';
import { editModel, fitModelView, generateModel, modelOf, renderModelImages, rotateFromModel } from '../src/core/models.js';
import { assetFrame, loadModel, passPng, renderView } from '../src/core/render.js';
import { normaliseAsset } from '../src/core/ops.js';
import { setNormalMap } from '../src/core/normals.js';
import { createModelRequest, submitRequest } from '../src/core/human.js';
import { generateRotation } from '../src/core/generate.js';
import { blank, decode, encode } from '../src/image/raw.js';
import { fakeOpenAI } from './fakes.js';
import { fillRect, tempDir } from './helpers.js';
import { houseGlb } from './render3d.test.js';
import { writeGlb } from '../web/render/gltf.js';
import { primitiveMeshes } from '../web/render/primitives.js';

type Call = { method: string; url: string; body?: unknown };

/** fal's queue: a request is in progress on the first status check and done on the second */
function fakeFal(opts: { glb?: Uint8Array; fail?: boolean } = {}) {
  const calls: Call[] = [];
  const glb = opts.glb ?? houseGlb();
  const polls = new Map<string, number>();
  let n = 0;
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const fetchImpl = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    calls.push({ method, url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (url.startsWith('https://v3.fal.media/')) return new Response(Buffer.from(glb), { status: 200 });
    const u = new URL(url);
    const parts = u.pathname.slice(1).split('/');
    if (method === 'POST') {
      const id = `req${++n}`;
      const base = parts.slice(0, 2).join('/');
      return json(200, { request_id: id, status_url: `${u.origin}/${base}/requests/${id}/status`, response_url: `${u.origin}/${base}/requests/${id}`, cancel_url: `${u.origin}/${base}/requests/${id}/cancel` });
    }
    const id = parts[3];
    if (parts[4] === 'status') {
      const k = (polls.get(id) ?? 0) + 1;
      polls.set(id, k);
      if (k < 2) return json(200, { status: 'IN_PROGRESS', logs: [] });
      return json(200, opts.fail ? { status: 'COMPLETED', error: 'Image too small', error_type: 'invalid_input' } : { status: 'COMPLETED', metrics: { inference_time: 12 } });
    }
    if (parts[4] === 'cancel') return json(200, { status: 'OK' });
    return json(200, {
      model_glb: { url: `https://v3.fal.media/files/${id}/model.glb`, content_type: 'model/gltf-binary', file_name: 'model.glb' },
      metadata: [{ object_index: 0, rotation: [[0, 0, 0, 1]], translation: [[0, 0, 2]], scale: [[1, 1, 1]] }],
    });
  }) as typeof fetch;
  return { client: new FalClient({ apiKey: 'test-fal', fetch: fetchImpl, pollInterval: 1, retryDelays: [] }), calls };
}

/** A project with a 'house' asset whose s still is the house model drawn at a known view */
async function setup(opts: { render?: 'pixel' | 'painted' | 'prerendered-3d'; pitch?: number; yaw?: number; scale?: number; mirror?: 'flip' | 'generate'; glb?: Uint8Array } = {}) {
  const root = tempDir();
  const project = new Project(root);
  project.init({ name: 'models', render: opts.render ?? 'prerendered-3d', mirror: opts.mirror });
  // the ground point is in the middle of the footprint, so a model reaches below it: leave room under the pivot
  project.createAsset({ id: 'house', description: 'a small grey house', kind: 'prop', canvas: { width: 64, height: 64 }, pivot: { x: 32, y: 44 }, baselineY: 44, directions: '8' });
  const asset = project.asset('house');
  const file = path.join(root, 'house.glb');
  fs.writeFileSync(file, opts.glb ?? houseGlb());
  const model = await loadModel(file);
  const r = renderView(model, { pitch: opts.pitch ?? 35, yaw: opts.yaw ?? 15, mode: 'orthographic', fov: 30 }, assetFrame(project, asset, opts.scale ?? 18), { passes: ['colour'], supersample: 2 });
  project.writeFrames('house', 'raw', 'stand', 's', [await passPng(r.colour!)]);
  project.updateAsset('house', { animations: { stand: { frames: 1, fps: 1 } } });
  return { root, project };
}

describe('the fal adapter', () => {
  it('keys a request by the owner/app part of its endpoint, with the endpoint after #', async () => {
    expect(falJobId('fal-ai/hunyuan3d/v2', 'abc')).toBe('fal-ai/hunyuan3d/requests/abc');
    const { client, calls } = fakeFal();
    const rgba = blank(8, 8);
    fillRect(rgba, 2, 2, 4, 4, [200, 40, 40]);
    const sub = await client.imageTo3d({ image: await encode(rgba), model: 'hunyuan3d', seed: 7 });
    expect(calls[0].url).toBe('https://queue.fal.run/fal-ai/hunyuan3d/v2');
    expect(calls[0].body).toMatchObject({ textured_mesh: true, seed: 7 });
    const sent = (calls[0].body as Record<string, string>).input_image_url;
    expect(sent).toMatch(/^data:image\/png;base64,/);
    // Hunyuan3D refused an RGBA still (QA round): it goes flattened onto white
    const flat = await decode(Buffer.from(sent.split(',')[1], 'base64'));
    expect(flat.data[3]).toBe(255);
    expect([...flat.data.subarray(0, 3)]).toEqual([255, 255, 255]);
    expect(sub.jobs[0].jobId).toBe('fal-ai/hunyuan3d/requests/req1#fal-ai/hunyuan3d/v2');
    expect((await client.getJob(sub.jobs[0].jobId)).status).toBe('pending');
    const done = await client.getJob(sub.jobs[0].jobId);
    expect(done.status).toBe('completed');
    expect(done.usage).toMatchObject({ usd: 0.48, estimated: true });
    expect(glbOf(client.jobPayload(done))?.url).toMatch(/model\.glb$/);
  });

  it('turns a COMPLETED status with an error into a failed job', async () => {
    const { client } = fakeFal({ fail: true });
    const sub = await client.imageTo3d({ image: Buffer.from('png') });
    await client.getJob(sub.jobs[0].jobId);
    const job = await client.getJob(sub.jobs[0].jobId);
    expect(job.status).toBe('failed');
    expect(job.error).toMatch(/invalid_input: Image too small/);
  });

  it('cuts SAM 3D to the sprite by its alpha, since its prompt defaults to "car"', async () => {
    const { client, calls } = fakeFal();
    await client.imageTo3d({ image: Buffer.from('png'), model: 'sam3d', mask: Buffer.from('mask'), prompt: 'a house' });
    const body = calls[0].body as Record<string, unknown>;
    expect(calls[0].url).toBe('https://queue.fal.run/fal-ai/sam-3/3d-objects');
    expect(body.mask_urls).toHaveLength(1);
    expect(body.prompt).toBeUndefined();
  });
});

describe('generate_model', () => {
  it('turns the still into a GLB in models/ through runOp, with its cost and the record', async () => {
    const { project } = await setup();
    const { client, calls } = fakeFal();
    const r = await generateModel(project, Providers.of({ fal: client }), { assetId: 'house', timeoutSec: 5 });
    expect(r.pending).toEqual([]);
    expect(r.done).toHaveLength(1);
    const model = project.asset('house').model!;
    expect(model.file).toBe(`models/${r.done[0]}.glb`);
    expect(model.source).toBe('fal:trellis-2');
    expect(model.pose).toMatchObject({ object_index: 0 });
    expect(fs.existsSync(path.join(project.assetDir('house'), model.file))).toBe(true);
    expect(fs.existsSync(path.join(project.sourcesDir('house', r.done[0]), 'input.png'))).toBe(true);
    expect((calls[0].body as Record<string, string>).image_url).toMatch(/^data:image\/png;base64,/);
    const ledger = project.db().ledger({ assetId: 'house' });
    expect(ledger.map(l => l.usd)).toEqual([0.3]);
    expect(r.sheet).toBeInstanceOf(Buffer);
    // the model's own provenance doesn't make the export stale
    expect(project.provenance('house').find(e => e.op === 'generate_model')?.affectsExport).toBe(false);
  });
});

describe('model_fit_view', () => {
  it('finds the pitch, turn and scale the still was drawn at', async () => {
    const { project } = await setup({ pitch: 35, yaw: 15, scale: 18 });
    const { client } = fakeFal();
    await generateModel(project, Providers.of({ fal: client }), { assetId: 'house', timeoutSec: 5 });
    const r = await fitModelView(project, { assetId: 'house' });
    expect(Math.abs(r.fit.pitch - 35)).toBeLessThanOrEqual(2.5);
    expect(r.front.yaw).toBe(0);
    expect(Math.abs(r.fit.yaw - 15)).toBeLessThanOrEqual(2.5);
    expect(Math.abs(r.fit.scale / 18 - 1)).toBeLessThan(0.05);
    expect(r.fit.iou).toBeGreaterThan(0.9);
    expect(project.asset('house').model!.fit).toMatchObject({ direction: 's', source: 'fit' });
  });

  it('turns a model that came back a quarter-turn round so its front faces s, by colour as well as outline', async () => {
    const { project } = await setup({ pitch: 30, yaw: 95, scale: 16 });
    const { client } = fakeFal();
    await generateModel(project, Providers.of({ fal: client }), { assetId: 'house', timeoutSec: 5 });
    const r = await fitModelView(project, { assetId: 'house', pitch: 30 });
    expect(r.front.yaw).toBe(90);
    expect(Math.abs(r.fit.yaw - 5)).toBeLessThanOrEqual(2.5);
    expect(r.fit.pitch).toBe(30);
  });
});

describe('a camera per kind of asset (Phase 11)', () => {
  it("renders a prop at its kind's pitch, and an asset's own view over that", async () => {
    const { project } = await setup({ pitch: 55, yaw: 0 });
    const { client } = fakeFal();
    await generateModel(project, Providers.of({ fal: client }), { assetId: 'house', timeoutSec: 5 });
    expect((await renderModelImages(project, { assetId: 'house', direction: 's', size: 32 })).view.pitch).toBe(30);
    project.updateStyleGuide({ views: { byKind: { prop: { pitch: 55 } } } });
    expect((await renderModelImages(project, { assetId: 'house', direction: 's', size: 32 })).view.pitch).toBe(55);
    project.updateAsset('house', { view: { pitch: 40 } });
    expect((await renderModelImages(project, { assetId: 'house', direction: 's', size: 32 })).view.pitch).toBe(40);
  });

  it('says when a fitted pitch is far from the camera, and proposes the kind whose camera it matches', async () => {
    const { project } = await setup({ pitch: 55, yaw: 0, scale: 16 });
    const { client } = fakeFal();
    await generateModel(project, Providers.of({ fal: client }), { assetId: 'house', timeoutSec: 5 });
    let r = await fitModelView(project, { assetId: 'house' });
    expect(Math.abs(r.fit.pitch - 55)).toBeLessThanOrEqual(2.5);
    expect(r.warnings.join(' ')).toMatch(/game's default camera.*byKind: \{ prop: \{ pitch: 5\d \} \}/);
    project.updateStyleGuide({ views: { byKind: { object: { pitch: 55 } } } });
    r = await fitModelView(project, { assetId: 'house' });
    expect(r.warnings.join(' ')).toMatch(/camera for object assets \(55°\).*asset_update \{ kind: 'object' \}/);
    project.updateAsset('house', { kind: 'object' });
    r = await fitModelView(project, { assetId: 'house' });
    expect(r.warnings.join(' ')).not.toMatch(/drawn from/);
  });

  it('searches the whole turn when the ±30° round a hand-set front overlaps under half', async () => {
    // a long low car, drawn side-on, with its front set by hand as if it faced the camera (the review's car)
    // two posts, a tall one and a short one, far apart along the car's length: side-on they're two shapes, end-on one
    const car = writeGlb({ meshes: primitiveMeshes([{ type: 'box', position: [0, 0.75, 1.6], size: [0.5, 1.5, 0.5], colour: '#c03030' }, { type: 'box', position: [0, 0.3, -1.6], size: [0.5, 0.6, 0.5], colour: '#3050c0' }, { type: 'box', position: [0, 0.05, 0], size: [0.1, 0.1, 3.7], colour: '#303030' }]) });
    const { project } = await setup({ pitch: 10, yaw: 90, scale: 12, glb: car });
    const { client } = fakeFal({ glb: car });
    await generateModel(project, Providers.of({ fal: client }), { assetId: 'house', timeoutSec: 5 });
    project.updateAsset('house', { model: { front: { yaw: 0, source: 'human' } } });
    const r = await fitModelView(project, { assetId: 'house', pitch: 10 });
    expect(r.warnings.join(' ')).toMatch(/±30° round the front only reached \d+% overlap, so the whole turn was searched too/);
    expect(r.front).toMatchObject({ yaw: 0, source: 'human' });
    expect(r.fit.iou).toBeGreaterThan(0.85);
    expect(Math.abs(Math.abs(r.fit.yaw) - 90)).toBeLessThanOrEqual(12);
  });
});

describe("generate_rotation { method: 'model' }", () => {
  it('renders 32 directions with one scale, flipping the east half, and normalising only scales them', async () => {
    const { project } = await setup({ pitch: 30, yaw: 0 });
    const { client } = fakeFal();
    const providers = Providers.of({ fal: client });
    await generateModel(project, providers, { assetId: 'house', timeoutSec: 5 });
    await fitModelView(project, { assetId: 'house', pitch: 30 });
    const r = await generateRotation(project, providers, { assetId: 'house', method: 'model', directionPreset: 'yaw-32', model: { output: 'direct' } });
    expect(r.pending).toEqual([]);
    const asset = project.asset('house');
    expect(asset.directions).toHaveLength(32);
    expect(Object.keys(asset.mirror)).toHaveLength(15);
    const rendered = asset.animations.stand.rendered!;
    expect(rendered.directions).toHaveLength(17);
    expect(rendered.scale).toBe(asset.model!.fit!.scale);
    await normaliseAsset(project, { assetId: 'house', animation: 'stand' });
    // working scale 1: the normalised frame is the render, untouched by alignment
    // drawn directions (flips are mirrored about the whole raw image, but about the pivot once normalised)
    for (const d of ['y000', 'y180', 'y270']) {
      const raw = fs.readFileSync(project.listFrameFiles('house', 'raw', 'stand', d)[0]);
      const frame = fs.readFileSync(project.listFrameFiles('house', 'frames', 'stand', d)[0]);
      expect((await decode(raw)).data.equals((await decode(frame)).data)).toBe(true);
    }
    expect(project.listFrameFiles('house', 'frames', 'stand', 'y090')).toHaveLength(1);
    expect(project.provenance('house').some(e => e.op === 'render_model')).toBe(true);
  });

  it('gives normal_map { method: model } the model\'s own normals, turned round for flipped directions', async () => {
    const { project } = await setup({ pitch: 30, yaw: 0 });
    const { client } = fakeFal();
    const providers = Providers.of({ fal: client });
    await generateModel(project, providers, { assetId: 'house', timeoutSec: 5 });
    await rotateFromModel(project, providers, { assetId: 'house', output: 'direct' });
    await normaliseAsset(project, { assetId: 'house', animation: 'stand' });
    const r = await setNormalMap(project, { assetId: 'house', method: 'model' });
    expect(r.frames).toBe(8);
    const w = await decode(project.listFrameFiles('house', 'normals', 'stand', 'w')[0]);
    const e = await decode(project.listFrameFiles('house', 'normals', 'stand', 'e')[0]);
    // e is w flipped about the pivot column: red (x) is mirrored, so they sum to about 255
    const pivot = project.asset('house').pivot.x;
    let compared = 0;
    for (let y = 0; y < 64; y++) for (let x = 20; x < 44; x++) {
      const a = (y * 64 + x) * 4;
      const mx = 2 * pivot - x;
      const b = (y * 64 + mx) * 4;
      if (mx < 0 || mx >= 64 || w.data[a + 3] < 255 || e.data[b + 3] < 255) continue;
      expect(Math.abs(w.data[a] + e.data[b] - 255)).toBeLessThanOrEqual(2);
      compared++;
    }
    expect(compared).toBeGreaterThan(50);
  });

  it('redraws renders through an edit model, laid back on the render, and warns when the outline strays', async () => {
    const { project } = await setup({ render: 'painted', pitch: 30, yaw: 0 });
    const { client: fal } = fakeFal();
    const { client: openai, calls } = fakeOpenAI({ imageSize: 1024 });
    const providers = Providers.of({ fal, openai });
    await generateModel(project, providers, { assetId: 'house', timeoutSec: 5 });
    const r = await rotateFromModel(project, providers, { assetId: 'house', directions: ['w'], provider: 'openai', timeoutSec: 5 });
    expect(r.done).toHaveLength(1);
    expect(calls).toHaveLength(1);
    expect(fs.existsSync(path.join(project.sourcesDir('house', r.done[0]), 'render.png'))).toBe(true);
    expect(fs.existsSync(path.join(project.sourcesDir('house', r.done[0]), 'redraw.png'))).toBe(true);
    expect(project.listFrameFiles('house', 'raw', 'stand', 'w')).toHaveLength(1);
    // the fake draws a little figure, not a house: its outline can't match
    expect(r.warnings.join(' ')).toMatch(/overlaps its render by only/);
    expect(project.asset('house').animations.stand.rendered).toMatchObject({ output: 'redraw', directions: ['w'] });
  });
});

describe('render_model', () => {
  it('returns the passes asked for, framed as frames are', async () => {
    const { project } = await setup();
    const { client } = fakeFal();
    await generateModel(project, Providers.of({ fal: client }), { assetId: 'house', timeoutSec: 5 });
    const r = await renderModelImages(project, { assetId: 'house', direction: 'se', passes: ['lit', 'depth', 'parts'] });
    expect(r.images.map(i => i.pass)).toEqual(['lit', 'depth', 'parts']);
    expect(r.view.yaw).toBe(45);
    const lit = await decode(r.images[0].png);
    expect([lit.width, lit.height]).toEqual([64, 64]);
  });
});

describe('the Model page edits', () => {
  it('builds a textured model from boxes over the still, measuring how well it covers it', async () => {
    const { project } = await setup({ pitch: 30, yaw: 0, scale: 18 });
    const { record } = await editModel(project, 'house', {
      primitives: {
        shapes: [{ type: 'box', position: [0, 0.5, 0], size: [2, 1, 1], rotation: [0, 0, 0] }],
        texture: { frame: 'stand/s/1', pitch: 30, yaw: 0, scale: 18, offset: [0, 0] },
      },
    });
    expect(record.source).toBe('primitives');
    expect(record.file).toMatch(/^models\/primitives-[0-9a-f]{12}\.glb$/);
    expect(record.fit!.iou).toBeGreaterThan(0.6);
    const model = await loadModel(path.join(project.assetDir('house'), record.file));
    expect(model.scene.images).toHaveLength(1);
    expect(model.scene.meshes.some(m => m.material.extras.unseen)).toBe(true);
  });

  it('sets the front by hand, which fitting then keeps', async () => {
    const { project } = await setup();
    const { client } = fakeFal();
    await generateModel(project, Providers.of({ fal: client }), { assetId: 'house', timeoutSec: 5 });
    await editModel(project, 'house', { front: { yaw: 10 } });
    expect(project.asset('house').model!.front).toEqual({ yaw: 10, source: 'human' });
    const r = await fitModelView(project, { assetId: 'house', pitch: 35 });
    expect(r.front).toEqual({ yaw: 10, source: 'human' });
    expect(Math.abs(r.fit.yaw - 5)).toBeLessThanOrEqual(2.5);
  });

  it('takes a proxy rotation\'s GLB as the model when there is no other', async () => {
    const { project } = await setup();
    const dir = project.sourcesDir('house', 'gen_proxy');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'model.glb'), houseGlb());
    project.updateAsset('house', { proxy: { sourceHash: 'x', model: { file: project.rel(path.join(dir, 'model.glb')), generator: 'prop', redrawn: false, yaw: 90 } } });
    const model = modelOf(project, project.asset('house'))!;
    expect(model).toMatchObject({ source: 'ludo:prop', front: { yaw: -90, source: 'fit' } });
    expect(fs.existsSync(path.join(project.assetDir('house'), model.file))).toBe(true);
    const r = await renderModelImages(project, { assetId: 'house', direction: 's' });
    expect(r.images).toHaveLength(1);
  });

  it('human_model: the request returns the model as saved', async () => {
    const { project } = await setup();
    const { client } = fakeFal();
    await generateModel(project, Providers.of({ fal: client }), { assetId: 'house', timeoutSec: 5 });
    const req = createModelRequest(project, { assetId: 'house', focus: 'check the front' });
    expect(req.kind).toBe('model');
    await editModel(project, 'house', { front: { yaw: 180 } });
    const done = await submitRequest(project, req.id, { note: 'it was backwards' });
    expect(done.result).toMatchObject({ note: 'it was backwards', model: { front: { yaw: 180, source: 'human' } } });
  });
});

describe('the Model page API', () => {
  it('serves the model, the renderer modules and three.js, and applies fits, fronts and renders', async () => {
    const { startWebServer } = await import('../src/web/server.js');
    const { project } = await setup({ pitch: 30, yaw: 0 });
    const { client } = fakeFal();
    const providers = Providers.of({ fal: client });
    await generateModel(project, providers, { assetId: 'house', timeoutSec: 5 });
    const web = await startWebServer(project, providers, { port: 0 });
    try {
      const call = async (p: string, body?: unknown) => {
        const res = await fetch(`${web.url}${p}`, body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        const type = res.headers.get('content-type') ?? '';
        return { status: res.status, type, body: type.includes('json') ? await res.json() : await res.text() };
      };
      const view = await call('/api/assets/house/model');
      expect(view.status).toBe(200);
      expect(view.body.model.source).toBe('fal:trellis-2');
      expect(view.body.view).toEqual({ pitch: 30, mode: 'orthographic', fov: 30 });
      expect(view.body.yaws).toMatchObject({ s: 0, e: 90, w: -90 });
      expect(view.body.presets['yaw-32']).toHaveLength(32);
      expect(view.body.stills.stand.s[0].url).toMatch(/^\/files\/assets\/house\/raw\/stand\/s\/0001\.png/);
      const glb = await fetch(`${web.url}${view.body.glb}`);
      expect(glb.headers.get('content-type')).toBe('model/gltf-binary');

      for (const p of ['/render/raster.js', '/render/camera.js', '/pages/model.js', '/vendor/three/build/three.module.js', '/vendor/three/examples/jsm/controls/OrbitControls.js']) {
        expect((await call(p)).status).toBe(200);
      }
      expect((await call('/vendor/three/package.json')).status).toBe(404);

      const fit = await call('/api/assets/house/model/fit', { pitch: 30 });
      expect(fit.status).toBe(200);
      expect(fit.body.model.fit.pitch).toBe(30);
      const front = await call('/api/assets/house/model', { front: { yaw: 5 } });
      expect(front.body.model.front).toEqual({ yaw: 5, source: 'human' });
      expect(front.body.changed).toEqual(['model']);
      expect((await call('/api/assets/house/model', { front: { yaw: 'x' } })).status).toBe(400);

      const rendered = await call('/api/assets/house/model/render', { directions: 'compass-16', output: 'direct' });
      expect(rendered.status).toBe(200);
      expect(rendered.body.asset.directions).toHaveLength(16);
      expect(rendered.body.rendered.stand.directions).toHaveLength(9);
      expect(project.listFrameFiles('house', 'frames', 'stand', 'ene')).toHaveLength(1);
      // a redraw is paid: the page queues a task for it instead
      expect((await call('/api/assets/house/model/render', { output: 'redraw' })).status).toBe(400);

      const boxes = await call('/api/assets/house/model', { primitives: { shapes: [{ type: 'box', position: [0, 0.5, 0], size: [2, 1, 1] }], texture: { frame: 'stand/s/1', pitch: 30, yaw: 0, scale: 18, offset: [0, 0] } } });
      expect(boxes.status).toBe(200);
      expect(boxes.body.model.source).toBe('primitives');
      expect(boxes.body.glb).toMatch(/models\/primitives-/);
    } finally {
      await web.close();
    }
  });
});
