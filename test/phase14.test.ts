import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { Project } from '../src/core/project.js';
import { Providers } from '../src/providers/registry.js';
import { FalClient } from '../src/providers/fal.js';
import { PixelLabClient } from '../src/providers/pixellab.js';
import { editModel, generateModel, modelOf, rotateFromModel } from '../src/core/models.js';
import { assetFrame, cameraFor, directionView, loadModel, modelPath, passPng, renderView } from '../src/core/render.js';
import { directionAudit } from '../src/core/audit.js';
import { modelTournament } from '../src/core/tournament.js';
import { checkModelSheet } from '../src/core/refsheets.js';
import { projectNextSteps } from '../src/core/nextsteps.js';
import { editModelTexture } from '../src/core/modeltools.js';
import { setEffect } from '../src/core/effects.js';
import { normaliseAsset } from '../src/core/ops.js';
import { blenderPath, renderBlender } from '../src/core/blender.js';
import { blank, decode } from '../src/image/raw.js';
import { writeGlb } from '../web/render/gltf.js';
import { primitiveMeshes } from '../web/render/primitives.js';
import { frontMatrix, render } from '../web/render/raster.js';
import { fakeLudo, fakeOpenAI, fakeReplicate } from './fakes.js';
import { fillRect, figurePng, tempDir } from './helpers.js';
import { mannequin } from './rigs.js';

/** A toy car: a blue body, a white cabin set back, yellow lights at the front (+z, facing s) */
function carGlb(): Uint8Array {
  return writeGlb({
    meshes: primitiveMeshes([
      { type: 'box', position: [0, 0.35, 0], size: [1, 0.5, 2], colour: '#3060d0' },
      { type: 'box', position: [0, 0.85, -0.35], size: [0.9, 0.5, 0.9], colour: '#f0f0f0' },
      { type: 'box', position: [0, 0.45, 1.02], size: [0.9, 0.2, 0.06], colour: '#ffd000' },
    ]),
  });
}

function cubeGlb(): Uint8Array {
  return writeGlb({ meshes: primitiveMeshes([{ type: 'box', position: [0, 0.5, 0], size: [1, 1, 1], colour: '#808080' }]) });
}

type Call = { method: string; url: string; body?: any };

/** fal's queue, answering each request with the next GLB of `glbs` (the last one again after that) */
function fakeFal(glbs: Uint8Array[] = [carGlb()]) {
  const calls: Call[] = [];
  const polls = new Map<string, number>();
  const made = new Map<string, Uint8Array>();
  let n = 0;
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const fetchImpl = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    calls.push({ method, url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (url.startsWith('https://v3.fal.media/')) return new Response(Buffer.from(made.get(url.split('/')[4])!), { status: 200 });
    const u = new URL(url);
    const parts = u.pathname.slice(1).split('/');
    if (method === 'POST') {
      const id = `req${++n}`;
      made.set(id, glbs[Math.min(n - 1, glbs.length - 1)]);
      const base = parts.slice(0, 2).join('/');
      return json(200, { request_id: id, status_url: `${u.origin}/${base}/requests/${id}/status`, response_url: `${u.origin}/${base}/requests/${id}` });
    }
    const id = parts[3];
    if (parts[4] === 'status') {
      const k = (polls.get(id) ?? 0) + 1;
      polls.set(id, k);
      return json(200, k < 2 ? { status: 'IN_PROGRESS', logs: [] } : { status: 'COMPLETED', metrics: { inference_time: 3 } });
    }
    return json(200, { model_glb: { url: `https://v3.fal.media/files/${id}/model.glb`, content_type: 'model/gltf-binary', file_name: 'model.glb' } });
  }) as typeof fetch;
  return { client: new FalClient({ apiKey: 'test-fal', fetch: fetchImpl, pollInterval: 1, retryDelays: [] }), calls };
}

/** A car whose stills are the toy car drawn at known angles, keyed by direction */
async function setup(opts: { render?: 'pixel' | 'painted' | 'prerendered-3d'; pitch?: number; stills?: Record<string, number> } = {}) {
  const root = tempDir();
  const project = new Project(root);
  project.init({ name: 'p14', render: opts.render ?? 'prerendered-3d' });
  project.createAsset({ id: 'car', description: 'a toy car', kind: 'object', canvas: { width: 64, height: 64 }, pivot: { x: 32, y: 44 }, baselineY: 44, directions: '8' });
  const file = path.join(root, 'car.glb');
  fs.writeFileSync(file, carGlb());
  const model = await loadModel(file);
  const asset = project.asset('car');
  for (const [d, yaw] of Object.entries(opts.stills ?? { s: 0 })) {
    const r = renderView(model, { pitch: opts.pitch ?? 30, yaw, mode: 'orthographic', fov: 30 }, assetFrame(project, asset, 14), { passes: ['colour'], supersample: 2 });
    project.writeFrames('car', 'raw', 'stand', d, [await passPng(r.colour!)]);
  }
  project.updateAsset('car', { animations: { stand: { frames: 1, fps: 1 } } });
  project.updateStyleGuide({ views: { default: { pitch: opts.pitch ?? 30 } } } as any);
  return { root, project };
}

const wrapDeg = (d: number) => ((((d % 360) + 540) % 360) - 180);
const iou = (a: { data: ArrayLike<number> }, b: { data: ArrayLike<number> }) => {
  let both = 0, either = 0;
  for (let i = 3; i < a.data.length; i += 4) {
    const x = a.data[i] > 127, y = b.data[i] > 127;
    if (x && y) both++;
    if (x || y) either++;
  }
  return either ? both / either : 0;
};

describe('the direction audit (Phase 14)', () => {
  it('finds the angle each still was drawn at, and flags one drawn as another direction', async () => {
    // s was really drawn at 45° (se); w as named
    const { project } = await setup({ stills: { s: 45, w: -90 } });
    const { client } = fakeFal();
    await generateModel(project, Providers.of({ fal: client }), { assetId: 'car', timeoutSec: 5 });
    const r = await directionAudit(project, { assetId: 'car' });
    const s = r.entries.find(e => e.direction === 's')!;
    const w = r.entries.find(e => e.direction === 'w')!;
    expect(Math.abs(wrapDeg(s.yaw - 45))).toBeLessThan(8);
    expect(Math.abs(wrapDeg(w.yaw + 90))).toBeLessThan(8);
    expect(Math.abs(s.pitch - 30)).toBeLessThanOrEqual(10);
    expect(s.really).toBe('se');
    expect(w.really).toBeUndefined();
    expect(project.asset('car').drawnAt?.['stand/s']).toMatchObject({ source: 'model' });
    expect(r.sheet).toBeDefined();
    // and next_steps says so
    expect(projectNextSteps(project).some(x => x.id === 'car:drawn:stand/s')).toBe(true);
    expect(projectNextSteps(project).some(x => x.id === 'car:drawn:stand/w')).toBe(false);
  });
});

describe('model tournaments (Phase 14)', () => {
  it('makes a model per entrant, scores each against the stills and keeps the best', async () => {
    const { project } = await setup({ stills: { s: 0, w: -90, n: 180 } });
    // the first entrant comes back a plain cube, the second the car
    const { client, calls } = fakeFal([cubeGlb(), carGlb()]);
    const r = await modelTournament(project, Providers.of({ fal: client }), {
      assetId: 'car',
      candidates: [
        { provider: 'fal', model: 'trellis-2' },
        { provider: 'fal', model: 'hunyuan3d' },
      ],
      timeoutSec: 5,
    });
    expect(calls.filter(c => c.method === 'POST')).toHaveLength(2);
    expect(r.scored?.models).toHaveLength(2);
    expect(r.scored!.models[0].source).toBe('fal:hunyuan3d');
    expect(r.scored!.models[0].score.total).toBeGreaterThan(r.scored!.models[1].score.total);
    const asset = project.asset('car');
    expect(asset.model?.source).toBe('fal:hunyuan3d');
    expect(asset.model?.tournament).toBe(r.tournament);
    expect(asset.model?.score?.stills.map(s => s.key).sort()).toEqual(['stand/n', 'stand/s', 'stand/w']);
    expect(asset.modelHistory?.some(m => m.source === 'fal:trellis-2' && m.tournament === r.tournament && m.score)).toBe(true);
  });

  it('sends Tripo the image as fal asks for it', async () => {
    const { client, calls } = fakeFal();
    await client.imageTo3d({ image: await figurePng({ size: 32 }), model: 'tripo', seed: 3 });
    expect(calls[0].url).toBe('https://queue.fal.run/tripo3d/tripo/v2.5/image-to-3d');
    expect(calls[0].body).toMatchObject({ texture: 'standard', orientation: 'align_image', seed: 3 });
    expect(calls[0].body.image_url).toMatch(/^data:image\/png;base64,/);
  });

  it("asks Ludo for a rigged model with rig: true, for a credit more, and keeps the rig", async () => {
    const { project } = await setup();
    const { client, calls } = fakeLudo({ rigGlb: mannequin({ rigged: true }) });
    expect(client.estimateModel('prop', { rig: true }).amount).toBe(client.estimateModel('prop').amount + 1);
    const r = await generateModel(project, Providers.of({ ludo: client }), { assetId: 'car', provider: 'ludo', rig: true, timeoutSec: 5 });
    expect(r.done).toHaveLength(1);
    expect(calls.find(c => c.url.endsWith('/assets/3d-model'))?.body).toMatchObject({ rig: true });
    const record = modelOf(project, project.asset('car'))!;
    expect(record.rig?.file).toBe(record.file);
  });
});

describe('model sheets (Phase 14)', () => {
  const view = (w: number, h: number) => {
    const img = blank(80, 80);
    fillRect(img, 40 - Math.floor(w / 2), 75 - h, w, h, [90, 90, 200]);
    return img;
  };
  it('pass with one height and a plausible side; fail at two scales or a wrong label', () => {
    expect(checkModelSheet([{ label: 'front', img: view(20, 60) }, { label: 'side', img: view(30, 60) }, { label: 'back', img: view(20, 59) }]).ok).toBe(true);
    const scales = checkModelSheet([{ label: 'front', img: view(20, 60) }, { label: 'side', img: view(30, 45) }, { label: 'back', img: view(20, 60) }]);
    expect(scales.ok).toBe(false);
    expect(scales.warnings.join(' ')).toMatch(/aren't one height/);
    expect(checkModelSheet([{ label: 'front', img: view(20, 60) }, { label: 'back', img: view(20, 60) }]).warnings.join(' ')).toMatch(/no "side" view/);
  });
});

describe('shadows from the model (Phase 14)', () => {
  it('renders the shadow beside each direction, flips included, and drop_shadow { shape: model } bakes it in', async () => {
    const { project } = await setup();
    const { client } = fakeFal();
    const providers = Providers.of({ fal: client });
    await generateModel(project, providers, { assetId: 'car', timeoutSec: 5 });
    await rotateFromModel(project, providers, { assetId: 'car', output: 'direct' });
    const asset = project.asset('car');
    for (const d of asset.directions) expect(project.listFrameFiles('car', 'shadow', 'stand', d)).toHaveLength(1);
    await setEffect(project, { assetId: 'car', effect: { type: 'drop_shadow', shape: 'model', colour: '#000000', opacity: 0.6, offset: { x: 0, y: 0 } } as any, as: 'bake' }, id => normaliseAsset(project, { assetId: id }));
    await normaliseAsset(project, { assetId: 'car' });
    // the light is top-left: the shadow falls right of the pivot in w and in e, which is w flipped
    for (const d of ['w', 'e', 's']) {
      const base = await decode(project.listFrameFiles('car', 'base', 'stand', d)[0]);
      const done = await decode(project.listFrameFiles('car', 'frames', 'stand', d)[0]);
      let sx = 0, n = 0;
      for (let i = 0; i < 64 * 64; i++) if (base.data[i * 4 + 3] === 0 && done.data[i * 4 + 3] > 0) {
        sx += i % 64;
        n++;
      }
      expect(n).toBeGreaterThan(10);
      expect(sx / n).toBeGreaterThan(asset.pivot.x);
    }
  });

  it.skipIf(!blenderPath())(
    'renders in Blender on the same pixels as the built-in renderer, with its shadows',
    async () => {
      const { project } = await setup();
      const { client } = fakeFal();
      await generateModel(project, Providers.of({ fal: client }), { assetId: 'car', timeoutSec: 5 });
      const asset = project.asset('car');
      const record = modelOf(project, asset)!;
      const model = await loadModel(modelPath(project, asset, record));
      const frame = assetFrame(project, asset, 14);
      const views = ['s', 'sw', 'e'].map(d => ({ name: d, yaw: directionView(project, asset, d).yaw, pitch: 30 }));
      const b = await renderBlender(project, asset, record, views, frame, { shadow: true, samples: 4 });
      for (const v of views) {
        const builtin = renderView(model, { pitch: 30, yaw: v.yaw, mode: 'orthographic', fov: 30 }, frame, { passes: ['colour'] }).colour!;
        expect(iou(builtin, b.frames.get(v.name)!)).toBeGreaterThan(0.93);
        expect(b.shadows.has(v.name)).toBe(true);
      }
      // nothing left behind
      expect(fs.readdirSync(path.join(project.internalDir, 'blender'))).toEqual([]);
    },
    180000
  );
});

describe('redraw routes (Phase 14)', () => {
  it('puts several directions in one edit (perImage) and slices them back', async () => {
    const { project } = await setup({ render: 'painted' });
    const { client: fal } = fakeFal();
    const { client: openai, calls } = fakeOpenAI({ imageSize: 1024 });
    const providers = Providers.of({ fal, openai });
    await generateModel(project, providers, { assetId: 'car', timeoutSec: 5 });
    const r = await rotateFromModel(project, providers, { assetId: 'car', directions: ['s', 'w'], output: 'redraw', perImage: 2, provider: 'openai', timeoutSec: 5 });
    expect(r.done).toHaveLength(1);
    expect(calls.filter(c => c.method === 'POST')).toHaveLength(1);
    const sheet = await decode(path.join(project.sourcesDir('car', r.done[0]), 'render.png'));
    expect(sheet.width).toBeGreaterThan(128);
    for (const d of ['s', 'w']) expect(project.listFrameFiles('car', 'raw', 'stand', d)).toHaveLength(1);
  });

  it('redraws through Qwen on Replicate: the render and the style in one call, its opaque background keyed out', async () => {
    const { project } = await setup({ render: 'painted' });
    const { client: fal } = fakeFal();
    const { client: replicate, calls } = fakeReplicate();
    const providers = Providers.of({ fal, replicate });
    await generateModel(project, providers, { assetId: 'car', timeoutSec: 5 });
    const r = await rotateFromModel(project, providers, { assetId: 'car', directions: ['w'], output: 'redraw', provider: 'replicate', timeoutSec: 5 });
    expect(r.done).toHaveLength(1);
    const create = calls.find(c => c.method === 'POST')!;
    expect(create.url).toBe('https://api.replicate.com/v1/models/qwen/qwen-image-edit-2511/predictions');
    expect(create.body.input).toMatchObject({ output_format: 'png', aspect_ratio: 'match_input_image' });
    expect(create.body.input.image).toHaveLength(2);
    expect(create.body.input.prompt).toMatch(/Plain flat white background/);
    // sent on white: Qwen reads transparency as black
    const sent = await decode(Buffer.from(create.body.input.image[0].split(',')[1], 'base64'));
    expect(sent.data[3]).toBe(255);
    const frame = await decode(project.listFrameFiles('car', 'raw', 'stand', 'w')[0]);
    expect(frame.data[3]).toBe(0);
    expect(frame.data.some((v, i) => i % 4 === 3 && v === 255)).toBe(true);
    expect(project.db().ledger().some(e => e.provider === 'replicate' && Math.abs((e.usd ?? 0) - 0.03) < 1e-9)).toBe(true);
  });

  it("makes pixel output through PixelLab's /image-to-pixelart at the canvas size", async () => {
    const { project } = await setup({ render: 'pixel' });
    const { client: fal } = fakeFal();
    const calls: Call[] = [];
    const fetchImpl = (async (input: string | URL, init?: RequestInit) => {
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ method: init?.method ?? 'GET', url: String(input), body });
      const out = await figurePng({ size: 40, canvas: body.output_size.width });
      return new Response(JSON.stringify({ usage: { type: 'usd', usd: 0.02 }, image: { type: 'base64', base64: `data:image/png;base64,${out.toString('base64')}` } }), { status: 200, headers: { 'content-type': 'application/json' } });
    }) as typeof fetch;
    const pixellab = new PixelLabClient({ apiKey: 'test', fetch: fetchImpl, pollInterval: 1 });
    const providers = Providers.of({ fal, pixellab });
    await generateModel(project, providers, { assetId: 'car', timeoutSec: 5 });
    const ws = project.styleGuide().resolution.workingScale;
    const r = await rotateFromModel(project, providers, { assetId: 'car', directions: ['w'], output: 'pixel', pixel: 'pixellab', timeoutSec: 5 });
    expect(r.done).toHaveLength(1);
    expect(calls[0].url).toBe('https://api.pixellab.ai/v2/image-to-pixelart');
    expect(calls[0].body.output_size).toEqual({ width: 64, height: 64 });
    expect(calls[0].body.image_size).toEqual({ width: 64 * ws, height: 64 * ws });
    expect(project.listFrameFiles('car', 'raw', 'stand', 'w')).toHaveLength(1);
    // PixelLab's pixels aren't pixelated again
    expect(project.asset('car').pixelate).toBeUndefined();
  });
});

describe('painting the texture (Phase 14)', () => {
  it('gives each pixel of a render its texture coordinates', async () => {
    const { project } = await setup();
    await editModel(project, 'car', { primitives: { shapes: [{ type: 'box', position: [0, 0.5, 0], size: [2, 1, 1] }], texture: { frame: 'stand/s/1', pitch: 30, yaw: 0, scale: 14, offset: [0, 0] } } } as any);
    const asset = project.asset('car');
    const record = modelOf(project, asset)!;
    const model = await loadModel(modelPath(project, asset, record));
    const frame = assetFrame(project, asset, 14);
    const r = render(model.scene, cameraFor(model, directionView(project, asset, 's'), frame), { passes: ['mask'], model: frontMatrix(0), uvs: true });
    expect(Number.isNaN(r.uvs![0])).toBe(true);
    const mid = (asset.pivot.y - 4) * 64 + asset.pivot.x;
    expect(r.mask!.data[mid * 4 + 3]).toBe(255);
    expect(r.uvs![mid * 2]).toBeGreaterThanOrEqual(0);
    expect(r.uvs![mid * 2]).toBeLessThanOrEqual(1);
  });

  it('recolours painted texels, or lays the fitted still on them, keeping the old model in the history', async () => {
    const { project } = await setup();
    await editModel(project, 'car', { primitives: { shapes: [{ type: 'box', position: [0, 0.5, 0], size: [2, 1, 1] }], texture: { frame: 'stand/s/1', pitch: 30, yaw: 0, scale: 14, offset: [0, 0] } } } as any);
    const before = modelOf(project, project.asset('car'))!.file;
    const dry = await editModelTexture(project, { assetId: 'car', paint: { uvs: [0.5, 0.5], radius: 4 }, to: '#ff0000', dryRun: true });
    expect(dry.notes.join(' ')).toMatch(/recoloured #ff0000/);
    expect(modelOf(project, project.asset('car'))!.file).toBe(before);
    // boxes built over the still come fitted to it
    expect(project.asset('car').model!.fit).toBeDefined();
    const all: number[] = [];
    for (let v = 0.01; v < 1; v += 0.02) for (let u = 0.01; u < 1; u += 0.02) all.push(u, v);
    const r = await editModelTexture(project, { assetId: 'car', paint: { uvs: all, radius: 1 }, fromStill: true });
    expect(r.notes.join(' ')).toMatch(/from the still/);
    const after = project.asset('car');
    expect(after.model!.file).not.toBe(before);
    expect(after.modelHistory?.some(m => m.file === before)).toBe(true);
  });
});

describe('the Model page API (Phase 14)', () => {
  it('serves the report card, audits, scores and paints the texture', async () => {
    const { startWebServer } = await import('../src/web/server.js');
    const { project } = await setup({ stills: { s: 0, w: -90 } });
    const { client } = fakeFal();
    const providers = Providers.of({ fal: client });
    await generateModel(project, providers, { assetId: 'car', timeoutSec: 5 });
    const web = await startWebServer(project, providers, { port: 0 });
    try {
      const call = async (p: string, body?: unknown) => {
        const res = await fetch(`${web.url}${p}`, body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        return { status: res.status, body: await res.json() };
      };
      expect((await call('/api/assets/car/model/report')).body).toEqual({ score: null, stills: [] });
      const audit = await call('/api/assets/car/model/audit', {});
      expect(audit.status).toBe(200);
      expect(Object.keys(audit.body.drawnAt).sort()).toEqual(['stand/s', 'stand/w']);
      expect(audit.body.drawnOff).toBe(22.5);
      const score = await call('/api/assets/car/model/score', {});
      expect(score.status).toBe(200);
      expect(score.body.standings[0].score.iou).toBeGreaterThan(0.8);
      const report = await call('/api/assets/car/model/report');
      expect(report.body.stills).toHaveLength(2);
      expect(report.body.stills[0].still).toMatch(/^data:image\/png;base64,/);
      // the fal model has no texture to paint; boxes do
      expect((await call('/api/assets/car/model/texture', { paint: { uvs: [0.5, 0.5] }, to: '#ff0000', dryRun: true })).status).toBe(400);
      await editModel(project, 'car', { primitives: { shapes: [{ type: 'box', position: [0, 0.5, 0], size: [2, 1, 1] }], texture: { frame: 'stand/s/1', pitch: 30, yaw: 0, scale: 14, offset: [0, 0] } } } as any);
      const tex = await call('/api/assets/car/model/texture', { paint: { uvs: [0.5, 0.5], radius: 3 }, to: '#ff0000', dryRun: true });
      expect(tex.status).toBe(200);
      expect(tex.body.sheet).toMatch(/^data:image\/png;base64,/);
      expect((await call('/api/assets/car/model/texture', { paint: { uvs: [0.5, 0.5] }, to: 'red' })).status).toBe(400);
    } finally {
      await web.close();
    }
  });
});
