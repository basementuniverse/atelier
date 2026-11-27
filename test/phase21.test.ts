import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import sharp from 'sharp';
import { Project } from '../src/core/project.js';
import { Providers } from '../src/providers/registry.js';
import { animateFromPrompt, generateCharacter } from '../src/core/ops.js';
import { generateImage, listCandidates } from '../src/core/generate.js';
import { editLudoSheet, ludoSheets, upscaleStill } from '../src/core/sheets.js';
import { framedForStyle, styleCharacter } from '../src/core/styleFrom.js';
import { largestSource } from '../src/core/proxy.js';
import { animateFromModel } from '../src/core/rigmodel.js';
import { LudoClient, ludoTransferModel, sheetEditCredits } from '../src/providers/ludo.js';
import { PixelLabClient, characterEndpoint, styleImageCount } from '../src/providers/pixellab.js';
import { alphaBBox, blank, decode, encode, imageSize } from '../src/image/raw.js';
import { BONES, BONE_NAMES, defaultBody, fk, mannequinMeshes } from '../web/render/humanoid.js';
import { writeGlb } from '../web/render/gltf.js';
import { fakeLudo } from './fakes.js';
import { figurePng, fillRect, tempDir } from './helpers.js';

const b64 = (buf: Buffer) => ({ type: 'base64', base64: buf.toString('base64'), format: 'png' });
const json = (status: number, v: unknown) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } });
const ORDER = ['south', 'south-east', 'east', 'north-east', 'north', 'north-west', 'west', 'south-west'];

/**
 * PixelLab as seen live (27 Nov 2026): an 8-direction character, a pro
 * character in another's style (images as a plain list, in
 * uploaded_directions' order, and again as quantized_images; a too-small
 * image_size fails the job, free, naming the figure's size), and
 * /generate-with-style-v2 (square images as wide as the style image, as many
 * as that size allows, twice over).
 */
function fakePixelLab(opts: { figure?: number } = {}) {
  const calls: { method: string; url: string; body?: any }[] = [];
  const jobs = new Map<string, { polls: number; status: 'completed' | 'failed'; result: unknown }>();
  const files = new Map<string, Buffer>();
  let n = 0;
  const fetchImpl = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, url, body });
    if (url.startsWith('https://storage.test/')) return new Response(new Uint8Array(files.get(url)!), { status: 200 });
    if (url.endsWith('/create-character-with-8-directions')) {
      const images: Record<string, unknown> = {};
      for (const d of ORDER) images[d] = b64(await figurePng({ size: opts.figure ?? 40, canvas: 48, facing: d.includes('west') ? 'left' : 'right' }));
      const id = `job${++n}`;
      jobs.set(id, { polls: 0, status: 'completed', result: { images } });
      return json(200, { character_id: 'char-hero', background_job_id: id, status: 'processing' });
    }
    if (url.endsWith('/create-character-pro')) {
      const id = `job${++n}`;
      const character = `char-${n}`;
      // the helper's figure is 14 units and a pixel tall
      const content = 14 * Math.floor((opts.figure ?? 40) / 16) + 1;
      if (body.image_size.height < content) {
        jobs.set(id, { polls: 0, status: 'failed', result: { type: 'error', detail: `The selected style character is 20x${content} cropped to content, but the requested output size is ${body.image_size.width}x${body.image_size.height}.` } });
      } else {
        const images = [];
        for (const d of ORDER) {
          const png = await figurePng({ size: 36, canvas: body.image_size.width, facing: d.includes('west') ? 'left' : 'right', colour: [60, 160, 60] });
          images.push({ type: 'base64', width: body.image_size.width, height: body.image_size.width, base64: png.toString('base64') });
          files.set(`https://storage.test/${character}/${d}.png`, png);
        }
        jobs.set(id, { polls: 0, status: 'completed', result: { type: 'done', images, quantized_images: images, uploaded_directions: ORDER, character_id: character } });
      }
      return json(200, { usage: null, background_job_id: id, character_id: character, status: 'processing' });
    }
    const c = url.match(/\/characters\/([^/]+)$/);
    if (c) return json(200, { id: c[1], status: 'completed', rotation_urls: Object.fromEntries(ORDER.map(d => [d, `https://storage.test/${c[1]}/${d}.png`])) });
    if (url.endsWith('/generate-with-style-v2')) {
      const side = Math.max(...body.style_images.map((s: { width: number; height: number }) => Math.max(s.width, s.height)));
      const images = [];
      for (let i = 0; i < styleImageCount(side); i++) images.push({ type: 'base64', width: side, height: side, base64: (await figurePng({ size: Math.round(side * 0.7), canvas: side, colour: [120, 80 + i * 8, 40] })).toString('base64') });
      const id = `job${++n}`;
      jobs.set(id, { polls: 0, status: 'completed', result: { type: 'message_done', images, quantized_images: images, billing_usage: { type: 'generations', generations: 15 } } });
      return json(202, { usage: null, background_job_id: id, status: 'processing' });
    }
    const m = url.match(/\/background-jobs\/(.+)$/);
    if (m) {
      const job = jobs.get(m[1])!;
      job.polls++;
      if (job.polls < 2) return json(200, { id: m[1], status: 'processing' });
      return json(200, { id: m[1], status: job.status, last_response: job.result, usage: job.status === 'failed' ? { type: 'usd', usd: 0 } : { type: 'generations', generations: 10 } });
    }
    return json(404, { detail: `no route ${method} ${url}` });
  }) as typeof fetch;
  const client = new PixelLabClient({ apiKey: 'test', fetch: fetchImpl, pollInterval: 1 });
  return { client, providers: Providers.of({ pixellab: client }), calls };
}

function pixelProject() {
  const project = new Project(tempDir());
  project.init({ name: 'p21', render: 'pixel' });
  project.createAsset({ id: 'hero', kind: 'character', description: 'a dwarf', canvas: { width: 48, height: 48 }, pivot: { x: 24, y: 45 }, baselineY: 45, directions: '8' });
  return project;
}

describe('PixelLab: a character in another one\'s style (style_character_id)', () => {
  it('sends the style character to /create-character-pro, sized to fit its figure', async () => {
    const project = pixelProject();
    const { providers, calls } = fakePixelLab({ figure: 48 });
    await generateCharacter(project, providers, { assetId: 'hero', timeoutSec: 5 });
    expect(project.asset('hero').provider.pixellab?.characterId).toBe('char-hero');
    project.createAsset({ id: 'goblin', kind: 'character', description: 'a goblin tinkerer', canvas: { width: 48, height: 48 }, pivot: { x: 24, y: 45 }, baselineY: 45, directions: '8' });

    // the figure is measured on PixelLab's own rotations, kept in sources/
    const styled = await styleCharacter(project, 'hero');
    expect(styled).toMatchObject({ characterId: 'char-hero', content: { height: 43 } });

    const r = await generateCharacter(project, providers, { assetId: 'goblin', styleFrom: 'hero', timeoutSec: 5 });
    expect(r.pending).toEqual([]);
    const post = calls.find(c => c.url.endsWith('/create-character-pro'))!;
    expect(post.body).toMatchObject({ method: 'create_with_style', style_character_id: 'char-hero', no_background: true });
    expect(post.body.reference_image).toBeUndefined();
    // 0.85 of the 46 px above the baseline is 39; the 43 px figure (and a little room) wins
    expect(post.body.image_size.height).toBe(46);
    expect(r.warnings.join(' ')).toMatch(/so hero's \d+×43 px figure fits/);
    // every direction, the right way round (the plain image list reads from rotation_urls), and the new character is the goblin's
    expect(project.asset('goblin').provider.pixellab?.characterId).toBe('char-2');
    for (const d of ['s', 'sw', 'w', 'nw', 'n']) expect(project.listFrameFiles('goblin', 'raw', 'stand', d)).toHaveLength(1);
  });

  it('refuses a style source with no PixelLab character, or another provider', async () => {
    const project = pixelProject();
    project.createAsset({ id: 'goblin', kind: 'character', description: 'a goblin', canvas: { width: 48, height: 48 }, directions: '8' });
    const { providers } = fakePixelLab();
    await expect(generateCharacter(project, providers, { assetId: 'goblin', styleFrom: 'hero' })).rejects.toThrow(/no PixelLab character/);
    await expect(generateCharacter(project, providers, { assetId: 'goblin', styleFrom: 'hero', provider: 'ludo' })).rejects.toThrow(/styleReferences/);
    await expect(generateCharacter(project, providers, { assetId: 'goblin', styleFrom: 'nobody' })).rejects.toThrow(/no asset "nobody"/);
  });

  it('picks the pro endpoint for a style character', () => {
    expect(characterEndpoint({ description: 'x', imageSize: { width: 64, height: 64 }, directions: 8, styleCharacterId: 'c' })).toBe('/create-character-pro');
  });
});

describe('PixelLab: images in another asset\'s style (/generate-with-style-v2)', () => {
  it('frames the style still at the canvas size, so the candidates come back at it', async () => {
    const project = pixelProject();
    const { providers, calls } = fakePixelLab();
    await generateCharacter(project, providers, { assetId: 'hero', timeoutSec: 5 });
    project.createAsset({ id: 'barrel', kind: 'prop', description: 'a barrel', canvas: { width: 40, height: 40 }, directions: ['s'] });
    const r = await generateImage(project, providers, { assetId: 'barrel', styleFrom: 'hero', n: 4, timeoutSec: 5 });
    expect(r.pending).toEqual([]);
    const post = calls.find(c => c.url.endsWith('/generate-with-style-v2'))!;
    // the front first, then three more views, each a 40 px square at its own pixels
    expect(post.body.style_images).toHaveLength(4);
    expect(post.body.style_images.every((s: { width: number; height: number }) => s.width === 40 && s.height === 40)).toBe(true);
    expect(post.body.description).toMatch(/a barrel/);
    // 36 at 40 px, counted once though the job sends them twice
    const set = listCandidates(project, 'barrel').at(-1)!;
    expect(set.files).toHaveLength(36);
    expect(await imageSize(fs.readFileSync(set.files[0]))).toEqual({ width: 40, height: 40 });
    expect(r.warnings.join(' ')).toMatch(/n wasn't used/);
  });

  it('gives another provider the stills as style references', async () => {
    const project = pixelProject();
    project.updateStyleGuide({ render: 'painted' });
    const still = blank(48, 48);
    fillRect(still, 18, 8, 12, 37, [200, 40, 40]);
    project.writeFrames('hero', 'raw', 'stand', 's', [await encode(still)]);
    project.createAsset({ id: 'barrel', kind: 'prop', description: 'a barrel', canvas: { width: 40, height: 40 }, directions: ['s'] });
    const { client, calls } = fakeLudo({ imageSize: 64 });
    await generateImage(project, Providers.of({ ludo: client }), { assetId: 'barrel', styleFrom: 'hero/stand/s', provider: 'ludo', timeoutSec: 5 });
    expect(calls.find(c => c.url.endsWith('/assets/image/style'))!.body.style_image).toMatch(/^data:image\/png;base64,/);
    await expect(generateImage(project, Providers.of({ ludo: client }), { assetId: 'barrel', styleFrom: 'hero', styleReferences: [] })).rejects.toThrow(/not both/);
  });

  it('crops round the middle of a figure bigger than the square, and pads a smaller one', async () => {
    const big = blank(30, 60);
    fillRect(big, 5, 0, 20, 60, [10, 20, 30]);
    const cropped = await decode(await framedForStyle(await encode(big), 32));
    expect([cropped.width, cropped.height]).toEqual([32, 32]);
    expect(alphaBBox(cropped)).toMatchObject({ left: 6, right: 25, top: 0, bottom: 31 });
    const padded = await decode(await framedForStyle(await encode(big), 80));
    expect(alphaBBox(padded)).toMatchObject({ left: 30, right: 49, top: 10, bottom: 69 });
  });

  it('counts images by size as the docs and the live run say', () => {
    expect([32, 40, 64, 80, 85, 120, 200].map(styleImageCount)).toEqual([64, 36, 16, 9, 16, 4, 1]);
  });
});

/** A painted project whose hero has a south still, animated by the fake Ludo */
async function ludoProject(fake = fakeLudo({ frames: 9 })) {
  const project = new Project(tempDir());
  project.init({ name: 'p21', render: 'painted' });
  project.createAsset({ id: 'hero', kind: 'character', description: 'a dwarf', canvas: { width: 48, height: 48 }, pivot: { x: 24, y: 45 }, baselineY: 45, directions: '4' });
  for (const d of ['s', 'w', 'n']) project.writeFrames('hero', 'raw', 'stand', d, [await figurePng({ size: 40, canvas: 48 })]);
  project.updateAsset('hero', { animations: { stand: { frames: 1, fps: 1 } } });
  const providers = Providers.of({ ludo: fake.client });
  await animateFromPrompt(project, providers, { assetId: 'hero', animation: 'wave', action: 'waves', directions: ['s'], provider: 'ludo', timeoutSec: 5 });
  return { project, providers, ...fake };
}

describe("Ludo: changing the sheets it made (edit, adjust, rotate)", () => {
  it('finds each direction\'s sheet in sources/', async () => {
    const { project } = await ludoProject();
    const sheets = ludoSheets(project, 'hero', 'wave');
    expect(sheets).toHaveLength(1);
    expect(sheets[0]).toMatchObject({ direction: 's', frames: 9 });
    expect(sheets[0].url).toMatch(/^https:\/\/cdn\.test\/sheet-/);
  });

  it('cuts a sheet again for free, recording the edit and the new fps', async () => {
    const { project, providers, calls } = await ludoProject();
    const r = await editLudoSheet(project, providers, { assetId: 'hero', animation: 'wave', mode: 'adjust', frames: 4, timeoutSec: 5 });
    expect(r.done).toHaveLength(1);
    const post = calls.find(c => c.url.endsWith('/assets/sprite/adjust'))!;
    expect(post.body).toMatchObject({ spritesheet_url: ludoSheets(project, 'hero', 'wave')[1].url, frames: 4 });
    expect(project.listFrameFiles('hero', 'raw', 'wave', 's')).toHaveLength(4);
    // 4 frames over the video's 2.2 s
    expect(project.asset('hero').animations.wave).toMatchObject({ frames: 4, fps: 2 });
    expect(ludoSheets(project, 'hero', 'wave')[0]).toMatchObject({ edit: 'adjust', frames: 4 });
    expect(project.db().ledger({ assetId: 'hero' }).filter(l => l.op === 'animate_edit').reduce((t, l) => t + l.amount, 0)).toBe(0);
  });

  it('re-prompts from the original sheet, not an earlier edit, and checks the budget first', async () => {
    const { project, providers, calls } = await ludoProject();
    const original = ludoSheets(project, 'hero', 'wave')[0].url;
    await editLudoSheet(project, providers, { assetId: 'hero', animation: 'wave', mode: 'adjust', frames: 4, timeoutSec: 5 });
    await editLudoSheet(project, providers, { assetId: 'hero', animation: 'wave', mode: 'prompt', prompt: 'wave with the left hand', timeoutSec: 5 });
    const post = calls.filter(c => c.url.endsWith('/assets/sprite/edit')).at(-1)!;
    expect(post.body).toMatchObject({ spritesheet_url: original, edit_mode: 'prompt', prompt: 'wave with the left hand', frames: 4 });
    await expect(editLudoSheet(project, providers, { assetId: 'hero', animation: 'wave', mode: 'prompt' })).rejects.toThrow(/needs a prompt/);
    await expect(editLudoSheet(project, providers, { assetId: 'hero', animation: 'wave', mode: 'fix_loop', prompt: 'x' })).rejects.toThrow(/takes no prompt/);
  });

  it('turns a sheet to another view, from that view\'s still, fitted like a transfer', async () => {
    const { project, providers, calls } = await ludoProject();
    const r = await editLudoSheet(project, providers, { assetId: 'hero', animation: 'wave', mode: 'rotate', timeoutSec: 5 });
    expect(r.done).toHaveLength(1);
    const posts = calls.filter(c => c.url.endsWith('/assets/sprite/rotate-spritesheet'));
    // every direction without frames yet: w and n (e is w's flip)
    expect(posts).toHaveLength(2);
    expect(posts[0].body).toMatchObject({ crop: false, frame_size: 0 });
    expect(posts[0].body.image).toMatch(/^data:image\/png;base64,/);
    for (const d of ['w', 'n', 'e']) expect(project.listFrameFiles('hero', 'raw', 'wave', d)).toHaveLength(9);
    expect(ludoSheets(project, 'hero', 'wave').filter(s => s.edit === 'rotate').map(s => s.direction).sort()).toEqual(['n', 'w']);
    // estimated before sending: hydra's 3 credits a second for at least 3 s, each
    expect(sheetEditCredits({ mode: 'rotate', image: Buffer.alloc(0) }, 2.2)).toBe(9);
  });

  it('refuses a sheet Ludo no longer accepts, and an animation Ludo didn\'t draw', async () => {
    const { project, providers } = await ludoProject();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 9.5 * 86_400_000);
    try {
      await expect(editLudoSheet(project, providers, { assetId: 'hero', animation: 'wave', mode: 'fix_loop' })).rejects.toThrow(/9 days old/);
    } finally {
      vi.useRealTimers();
    }
    project.updateAsset('hero', { animations: { idle: { frames: 1, fps: 1 } } });
    await expect(editLudoSheet(project, providers, { assetId: 'hero', animation: 'idle', mode: 'fix_loop' })).rejects.toThrow(/no sheet from Ludo/);
  });

  it('prices each mode as Ludo does', () => {
    expect(sheetEditCredits({ mode: 'adjust' }, 3)).toBe(0);
    expect(sheetEditCredits({ mode: 'fix_loop' }, 2.2)).toBe(2.2);
    expect(sheetEditCredits({ mode: 'prompt', prompt: 'x' }, 2)).toBe(9);
    expect(sheetEditCredits({ mode: 'prompt', prompt: 'x', model: 'griffin-hd' }, 2)).toBe(10);
    expect(sheetEditCredits({ mode: 'rotate', image: Buffer.alloc(0), model: 'hydra-plus' }, 4)).toBe(16);
  });

  it('builds each endpoint\'s body', () => {
    expect(LudoClient.sheetEditBody({ mode: 'fix_loop', sheetUrl: 'u' })).toEqual({ endpoint: '/assets/sprite/edit', body: { spritesheet_url: 'u', edit_mode: 'fix_loop' } });
    expect(LudoClient.sheetEditBody({ mode: 'adjust', sheetUrl: 'u', frames: 10, frameSize: -9 })).toEqual({ endpoint: '/assets/sprite/adjust', body: { spritesheet_url: 'u', frames: 16, frame_size: -9 } });
    expect(LudoClient.sheetEditBody({ mode: 'outpaint', sheetUrl: 'u' }).body).toEqual({ spritesheet_url: 'u', edit_mode: 'outpaint' });
  });
});

describe('Ludo: models renamed (forge → ignis)', () => {
  it('defaults to the current models', () => {
    expect(ludoTransferModel({})).toBe('ignis');
    expect(ludoTransferModel({ pixel: true })).toBe('ignis-pixel');
    expect(ludoTransferModel({ video: 'data:' })).toBe('hydra');
    expect(LudoClient.animateBody({ prompt: 'x', image: Buffer.alloc(1) } as never, {}).model).toBe('ignis');
  });
});

describe('Ludo: upscale_image', () => {
  it('keeps the upscale in sources/, where largestSource finds it for that still', async () => {
    const project = new Project(tempDir());
    project.init({ name: 'p21', render: 'painted' });
    project.createAsset({ id: 'hero', kind: 'character', description: 'a dwarf', canvas: { width: 48, height: 48 }, directions: ['s', 'w'] });
    const still = await figurePng({ size: 40, canvas: 48 });
    project.writeFrames('hero', 'raw', 'stand', 'w', [still]);
    project.updateAsset('hero', { animations: { stand: { frames: 1, fps: 1 } } });
    const { client, calls } = fakeLudo();
    const r = await upscaleStill(project, Providers.of({ ludo: client }), { assetId: 'hero', image: 'raw:stand/w', timeoutSec: 5 });
    expect(r.warnings.join(' ')).toMatch(/Upscaled to 192×192/);
    expect(calls.find(c => c.url.endsWith('/assets/image/upscale'))!.body.image).toMatch(/^data:image\/png;base64,/);
    // raw/ is untouched; the still's larger picture is now the upscale
    expect(fs.readFileSync(project.listFrameFiles('hero', 'raw', 'stand', 'w')[0]).equals(still)).toBe(true);
    const warnings: string[] = [];
    expect(await imageSize(await largestSource(project, project.asset('hero'), still, warnings, ''))).toEqual({ width: 192, height: 192 });
    expect(warnings).toEqual([]);
    expect(project.db().ledger({ assetId: 'hero' }).map(l => [l.op, l.amount])).toEqual([['upscale_image', 0.5]]);
  });
});

const MIXAMO: Record<string, string> = {
  hips: 'Hips', spine: 'Spine', chest: 'Spine1', upperChest: 'Spine2', neck: 'Neck', head: 'Head',
  leftShoulder: 'LeftShoulder', leftUpperArm: 'LeftArm', leftLowerArm: 'LeftForeArm', leftHand: 'LeftHand',
  rightShoulder: 'RightShoulder', rightUpperArm: 'RightArm', rightLowerArm: 'RightForeArm', rightHand: 'RightHand',
  leftUpperLeg: 'LeftUpLeg', leftLowerLeg: 'LeftLeg', leftFoot: 'LeftFoot', leftToes: 'LeftToeBase',
  rightUpperLeg: 'RightUpLeg', rightLowerLeg: 'RightLeg', rightFoot: 'RightFoot', rightToes: 'RightToeBase',
};

function riggedMannequin(): Buffer {
  const body = defaultBody(1);
  const meshes = mannequinMeshes(body, fk(body, {})).map(m => {
    const joint = m.material.extras.part as number;
    const count = m.positions.length / 3;
    const joints = new Uint16Array(count * 4);
    const weights = new Float32Array(count * 4);
    for (let v = 0; v < count; v++) {
      joints[v * 4] = joint;
      weights[v * 4] = 1;
    }
    return { ...m, joints, weights };
  });
  const joints = BONES.map(([bone, parent]) => ({ name: `mixamorig:${MIXAMO[bone]}`, parent: parent ? BONE_NAMES.indexOf(parent) : -1, translation: body.offsets[bone] }));
  return Buffer.from(writeGlb({ meshes, skeleton: { joints } }));
}

async function riggedKnight(render: 'pixel' | 'painted', front = 0) {
  const p = new Project(tempDir());
  p.init({ name: 'p21', render });
  p.createAsset({ id: 'knight', kind: 'character', description: 'a knight', canvas: { width: 64, height: 64 }, pivot: { x: 32, y: 60 }, baselineY: 60, directions: '8' });
  const dir = path.join(p.assetDir('knight'), 'models');
  fs.mkdirSync(dir, { recursive: true });
  const body = defaultBody(1);
  fs.writeFileSync(path.join(dir, 'base.glb'), writeGlb({ meshes: mannequinMeshes(body, fk(body, {})) }));
  fs.writeFileSync(path.join(dir, 'rig.glb'), riggedMannequin());
  for (const d of ['s', 'sw', 'w', 'nw', 'n']) {
    const img = blank(64, 64);
    fillRect(img, 26, 14, 12, 47, [60, 120, 200]);
    p.writeFrames('knight', 'raw', 'stand', d, [await encode(img)]);
  }
  p.updateAsset('knight', {
    animations: { stand: { frames: 1, fps: 1 } },
    model: { file: 'models/base.glb', source: 'test', rig: { file: 'models/rig.glb', source: 'test', type: 'humanoid', humanoid: true, front: { yaw: front, source: 'human' } } },
  });
  return p;
}

describe("Ludo: a rigged model's animation drawn by Ludo (animate_from_model { output: 'ludo' })", () => {
  it('sends the rig and a preset, in a pixel style sized to the figure, and imports a sheet a direction', async () => {
    const p = await riggedKnight('pixel');
    const { client, calls } = fakeLudo();
    const r = await animateFromModel(p, Providers.of({ ludo: client }), { assetId: 'knight', output: 'ludo', preset: 'walk_forward', directions: ['s', 'w', 'n'], timeoutSec: 5 });
    expect(r.done).toHaveLength(1);
    const post = calls.find(c => c.url.endsWith('/assets/sprite/directional'))!;
    // a 47 px figure: 48 art pixels, the nearest the style takes; 10 frames a second of the 2.5 s preset
    expect(post.body).toMatchObject({ preset_id: 'walk_forward', directions: ['S', 'W', 'N'], style_id: 'pixel_art', style_params: { resolution: 48 }, num_frames: 25, loop: true });
    expect(post.body.model).toMatch(/^data:model\/gltf-binary;base64,/);
    for (const d of ['s', 'w', 'n', 'e']) expect(p.listFrameFiles('knight', 'raw', 'walk_forward', d)).toHaveLength(25);
    // the sheets' own fps
    expect(p.asset('knight').animations.walk_forward).toMatchObject({ frames: 25, fps: 10, action: 'preset:walk_forward' });
    expect(p.db().ledger({ assetId: 'knight' }).map(l => l.amount)).toEqual([3]);
  });

  it('asks for the views a turned rig shows each direction in, and files them back', async () => {
    const p = await riggedKnight('painted', 90);
    const { client, calls } = fakeLudo();
    await animateFromModel(p, Providers.of({ ludo: client }), { assetId: 'knight', output: 'ludo', preset: 'walk_forward', directions: ['s', 'w'], frames: 9, timeoutSec: 5 });
    const post = calls.find(c => c.url.endsWith('/assets/sprite/directional'))!;
    expect(post.body).toMatchObject({ style_id: 'plain_3d', num_frames: 9 });
    // turned 90° to face s, its front faces w: our s is Ludo's E view of it, our w its S view
    expect(post.body.directions).toEqual(['E', 'S']);
    for (const d of ['s', 'w']) expect(p.listFrameFiles('knight', 'raw', 'walk_forward', d)).toHaveLength(9);
  });

  it('refuses a library motion or no animation for output ludo', async () => {
    const p = await riggedKnight('painted');
    const { client } = fakeLudo();
    await expect(animateFromModel(p, Providers.of({ ludo: client }), { assetId: 'knight', output: 'ludo', motion: 'walk' })).rejects.toThrow(/library motion/);
    await expect(animateFromModel(p, Providers.of({ ludo: client }), { assetId: 'knight', output: 'ludo' })).rejects.toThrow(/give one/);
  });
});
