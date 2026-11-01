import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { Project } from '../src/core/project.js';
import { Providers } from '../src/providers/registry.js';
import { LudoClient, LudoError } from '../src/providers/ludo.js';
import type { Provider, RotateRequest } from '../src/providers/provider.js';
import { animateFromKeyframes, animateFromPrompt, generateCharacter, normaliseAsset } from '../src/core/ops.js';
import { generateImage, generateRotation, listCandidates, removeBackground, selectCandidate } from '../src/core/generate.js';
import { decode, imageSize } from '../src/image/raw.js';
import { BudgetError } from '../src/core/costs.js';
import { figurePng, tempDir } from './helpers.js';
import { fakeLudo } from './fakes.js';

function setup(render: 'painted' | 'pixel' = 'painted', fake: Parameters<typeof fakeLudo>[0] = {}) {
  const project = new Project(tempDir());
  project.init({ name: 'test', render });
  project.createAsset({ id: 'hero', description: 'a red fox adventurer', canvas: { width: 32, height: 32 }, directions: '8' });
  const ludo = fakeLudo(fake);
  return { project, ...ludo, providers: Providers.of({ ludo: ludo.client }) };
}

describe('Ludo request bodies', () => {
  it('maps image and animate requests onto the documented fields', () => {
    expect(
      LudoClient.imageBody({ prompt: 'fox', size: { width: 64, height: 64 }, n: 2, kind: 'sprite' }, { artStyle: 'Hand-Painted', perspective: 'High Angle' })
    ).toEqual({ image_type: 'sprite', prompt: 'fox', art_style: 'Hand-Painted', perspective: 'High Angle', aspect_ratio: 'ar_1_1', n: 2 });
    const body = LudoClient.animateBody({ image: Buffer.from('x'), size: { width: 32, height: 32 }, prompt: 'walking', frames: 10, pixel: true }, {});
    expect(body).toMatchObject({ motion_prompt: 'walking', crop: false, frame_size: -9, frames: 16, model: 'forge-pixel', loop: true });
    expect(String(body.initial_image)).toMatch(/^data:image\/png;base64,/);
  });

  it('explains HTTP errors', async () => {
    const client = new LudoClient({ apiKey: 'bad', fetch: (async () => new Response('{"message":"no"}', { status: 403 })) as typeof fetch });
    await expect(client.balance()).rejects.toThrow(LudoError);
    await expect(client.balance()).rejects.toThrow(/Pro or Studio/);
  });
});

describe('Ludo pipeline (mocked API)', () => {
  it('routes painted generation to Ludo, fits the image to the canvas and records credits', async () => {
    const { project, providers, calls } = setup();
    const r = await generateImage(project, providers, { assetId: 'hero', timeoutSec: 5 });
    expect(r.pending).toEqual([]);
    expect(r.warnings).toEqual([]);
    const call = calls.find(c => c.url.endsWith('/assets/image'))!;
    expect(call.headers?.Authorization).toBe('ApiKey test-ludo');
    expect(call.body).toMatchObject({ image_type: 'sprite', art_style: 'Hand-Painted', perspective: 'High Angle', async: true });
    expect(call.body.prompt).toMatch(/red fox.*front view/);

    const files = project.listFrameFiles('hero', 'raw', 'stand', 's');
    expect(files).toHaveLength(1);
    const img = await decode(files[0]);
    expect([img.width, img.height]).toEqual([32, 32]); // 256px provider image fitted to the canvas

    const ledger = project.db().ledger();
    expect(ledger).toHaveLength(1);
    expect(ledger[0]).toMatchObject({ provider: 'ludo', unit: 'credits', amount: 2, usd: null });
    expect(project.db().jobs({ assetId: 'hero' })[0].status).toBe('done');
  });

  it('generates variations as candidates and promotes the chosen one', async () => {
    const { project, providers } = setup();
    const r = await generateImage(project, providers, { assetId: 'hero', n: 3, direction: 'w', timeoutSec: 5 });
    const sets = listCandidates(project, 'hero');
    expect(sets).toHaveLength(1);
    expect(sets[0].genId).toBe(r.done[0]);
    expect(sets[0].files).toHaveLength(3);
    expect(sets[0].target).toMatchObject({ animation: 'stand', direction: 'w' });
    expect(project.listFrameFiles('hero', 'raw', 'stand', 'w')).toHaveLength(0);

    const picked = await selectCandidate(project, { assetId: 'hero', genId: sets[0].genId, index: 2 });
    expect(picked.direction).toBe('w');
    expect(fs.readFileSync(picked.file)).toEqual(fs.readFileSync(sets[0].files[1]));
    // w is the mirror source of e
    expect(project.listFrameFiles('hero', 'raw', 'stand', 'e')).toHaveLength(1);
  });

  it('builds a painted character: image, then one rotation job per direction', async () => {
    const { project, providers, calls } = setup();
    const r = await generateCharacter(project, providers, { assetId: 'hero', timeoutSec: 5 });
    expect(r.pending).toEqual([]);
    const rotations = calls.filter(c => c.url.endsWith('/assets/sprite/rotate')).map(c => c.body.camera_rotation).sort((a, b) => a - b);
    // s is drawn; sw, w, nw, n are rotated; ne, e, se are mirrored
    expect(rotations).toEqual([-135, -90, -45, 180]);
    expect(Object.keys(project.framesOnDisk('hero', 'raw').stand).sort()).toEqual(['e', 'n', 'ne', 'nw', 's', 'se', 'sw', 'w']);
    expect(project.provenance('hero').map(e => e.op)).toEqual(['generate_image', 'generate_rotation']);
  });

  it('rotates from the original, not the small still on the canvas', async () => {
    const { project, providers, calls } = setup('painted', { imageSize: 768 });
    await generateImage(project, providers, { assetId: 'hero', timeoutSec: 5 });
    const r = await generateRotation(project, providers, { assetId: 'hero', directions: ['w'], timeoutSec: 5 });
    expect(r.warnings).toEqual([]);
    const sent = Buffer.from(String(calls.find(c => c.url.endsWith('/assets/sprite/rotate'))!.body.image).split(',')[1], 'base64');
    expect(await imageSize(sent)).toEqual({ width: 768, height: 768 });
    expect(sent.subarray(1, 4).toString()).toBe('PNG'); // Ludo's own images are WebP
    const [raw] = project.listFrameFiles('hero', 'raw', 'stand', 'w');
    expect(await imageSize(raw)).toEqual({ width: 32, height: 32 });
  });

  it('leaves PixelLab the exact still: it draws at the size of the frame it is given', async () => {
    const { project, client } = setup('painted', { imageSize: 768 });
    let sent: Buffer | undefined;
    const pixellab = {
      name: 'pixellab',
      capabilities: ['rotate'],
      rotate: async (req: RotateRequest) => {
        sent = req.image;
        throw new Error('sent');
      },
    } as unknown as Provider;
    const providers = Providers.of({ ludo: client, pixellab });
    await generateImage(project, providers, { assetId: 'hero', provider: 'ludo', timeoutSec: 5 });
    await expect(generateRotation(project, providers, { assetId: 'hero', provider: 'pixellab', timeoutSec: 5 })).rejects.toThrow('sent');
    expect(sent).toEqual(fs.readFileSync(project.listFrameFiles('hero', 'raw', 'stand', 's')[0]));
  });

  it('warns when the only picture to rotate from is a small still', async () => {
    const { project, providers, calls } = setup();
    const still = await figurePng({ size: 32 });
    project.writeFrames('hero', 'raw', 'stand', 's', [still]);
    const r = await generateRotation(project, providers, { assetId: 'hero', directions: ['w'], timeoutSec: 5 });
    expect(r.warnings.join()).toMatch(/32×32 still, which is small for this\. Import a larger picture/);
    const sent = Buffer.from(String(calls.find(c => c.url.endsWith('/assets/sprite/rotate'))!.body.image).split(',')[1], 'base64');
    expect(await imageSize(sent)).toEqual({ width: 32, height: 32 });
  });

  it('animates each direction from its still pose and slices the sheets', async () => {
    const { project, providers, calls } = setup();
    await generateCharacter(project, providers, { assetId: 'hero', timeoutSec: 5 });
    const r = await animateFromPrompt(project, providers, { assetId: 'hero', animation: 'walk', action: 'walking', frames: 8, timeoutSec: 5 });
    expect(r.warnings).toEqual([]);
    const animCalls = calls.filter(c => c.url.endsWith('/assets/sprite/animate'));
    expect(animCalls).toHaveLength(5); // s, sw, w, nw, n
    expect(animCalls[0].body).toMatchObject({ motion_prompt: 'walking', frames: 9, crop: false, frame_size: -9 });
    const walk = project.framesOnDisk('hero', 'raw').walk;
    expect(Object.keys(walk).sort()).toEqual(['e', 'n', 'ne', 'nw', 's', 'se', 'sw', 'w']);
    expect(walk.s).toHaveLength(6);
    expect(project.asset('hero').animations.walk.frames).toBe(6);
    const results = await normaliseAsset(project, { assetId: 'hero', animation: 'walk' });
    expect(results.filter(x => !x.mirroredFrom)).toHaveLength(5);
  });

  it('animates from keyframes', async () => {
    const { project, providers, calls } = setup();
    await generateImage(project, providers, { assetId: 'hero', timeoutSec: 5 });
    await generateRotation(project, providers, { assetId: 'hero', directions: ['w'], timeoutSec: 5 });
    await animateFromKeyframes(project, providers, {
      assetId: 'hero',
      animation: 'turn',
      direction: 's',
      initial: 'raw:stand/s',
      middle: 'raw:stand/w',
      timeoutSec: 5,
    });
    const call = calls.find(c => c.url.endsWith('/animate-keyframes'))!;
    expect(call.body.initial_image).toMatch(/^data:image/);
    expect(call.body.middle_image).toMatch(/^data:image/);
    expect(project.listFrameFiles('hero', 'raw', 'turn', 's')).toHaveLength(6);
  });

  it('removes backgrounds frame by frame', async () => {
    const { project, providers, calls } = setup();
    await generateImage(project, providers, { assetId: 'hero', timeoutSec: 5 });
    await removeBackground(project, providers, { assetId: 'hero', animation: 'stand', timeoutSec: 5 });
    expect(calls.filter(c => c.url.endsWith('/remove-background'))).toHaveLength(1);
    expect(calls.find(c => c.url.endsWith('/remove-background'))!.body.creative_edit).toBe(false);
  });

  it('stops paid calls once a unit cap is reached', async () => {
    const { project, providers } = setup();
    project.updateConfig({ budgets: { perSessionUnits: { 'ludo:credits': 2 }, usdPerUnit: { 'ludo:credits': 0.05 } } });
    await generateImage(project, providers, { assetId: 'hero', timeoutSec: 5 });
    expect(project.db().ledger()[0].usd).toBeCloseTo(0.1);
    await expect(generateImage(project, providers, { assetId: 'hero', timeoutSec: 5 })).rejects.toThrow(BudgetError);
  });

  it('leaves jobs pending on timeout and cancels them', async () => {
    const { project, fetchImpl } = setup();
    const slow = Providers.of({ ludo: new LudoClient({ apiKey: 'x', fetch: fetchImpl, pollInterval: 50 }) });
    const r = await generateImage(project, slow, { assetId: 'hero', timeoutSec: 0 });
    expect(r.pending).toHaveLength(1);
    const { cancelPending } = await import('../src/core/pipeline.js');
    expect(await cancelPending(project, slow, r.pending[0].id)).toMatch(/Cancelled/);
    expect(project.db().job(r.pending[0].id)!.status).toBe('cancelled');
  });
});
