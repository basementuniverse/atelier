import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { Project } from '../src/core/project.js';
import { generateCharacter, animateFromPrompt } from '../src/core/ops.js';
import { generateImage } from '../src/core/generate.js';
import { Providers } from '../src/providers/registry.js';
import { PixelLabClient } from '../src/providers/pixellab.js';
import { OpenAIClient } from '../src/providers/openai.js';
import { fakeLudo, fakeOpenAI } from './fakes.js';
import { figurePng, tempDir, walkFrames } from './helpers.js';

const b64 = (buf: Buffer) => ({ type: 'base64', base64: buf.toString('base64'), format: 'png' });
const json = (status: number, v: unknown) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } });
const sizeOf = async (image: { base64: string }) => {
  const m = await sharp(Buffer.from(image.base64, 'base64')).metadata();
  return [m.width, m.height];
};

/**
 * A fake PixelLab that takes stills (/create-image-pixflux, /generate-image-v2),
 * characters from every endpoint (/create-character-with-8-directions, -v3,
 * -pro) and v3 animations. Background jobs finish on their first poll.
 */
function fakePixelLab() {
  const calls: { method: string; url: string; body?: any }[] = [];
  const jobs = new Map<string, unknown>();
  let n = 0;
  const job = (result: unknown, extra: Record<string, unknown> = {}) => {
    const id = `job${++n}`;
    jobs.set(id, result);
    return json(200, { background_job_id: id, status: 'processing', ...extra });
  };
  const fetchImpl = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, url, body });
    if (url.endsWith('/create-image-pixflux')) return json(200, { image: b64(await figurePng({ size: 24, canvas: 32 })) });
    if (url.endsWith('/generate-image-v2')) return job({ images: [b64(await figurePng({ size: 24, canvas: 32 }))] });
    if (/\/create-character-(with-8-directions|v3|pro)$/.test(url)) {
      const images: Record<string, unknown> = {};
      for (const d of ['south', 'south-west', 'west', 'north-west', 'north', 'north-east', 'east', 'south-east']) {
        images[d] = b64(await figurePng({ size: 32, ox: 3, facing: d.includes('west') ? 'left' : 'right' }));
      }
      return job({ images }, { character_id: `char-${n + 1}` });
    }
    if (url.endsWith('/animate-character')) {
      const frames = await walkFrames(body.frame_count + 1, 32, { ox: -2 });
      const id = `job${++n}`;
      jobs.set(id, { direction: body.directions[0], frame_count: body.frame_count, images: frames.map(b64) });
      return json(200, { background_job_ids: [id], directions: body.directions.slice(0, 1), animation_group_id: 'group1' });
    }
    const m = url.match(/\/background-jobs\/(.+)$/);
    if (m) return json(200, { id: m[1], status: 'completed', last_response: jobs.get(m[1]) });
    return json(404, { detail: `no route ${method} ${url}` });
  }) as typeof fetch;
  const client = new PixelLabClient({ apiKey: 'test', fetch: fetchImpl, pollInterval: 1 });
  return { providers: Providers.of({ pixellab: client }), calls };
}

async function setup(render: 'pixel' | 'painted' = 'pixel') {
  const project = new Project(tempDir());
  project.init({ name: 'refs', render });
  fs.mkdirSync(path.join(project.styleDir, 'refs'), { recursive: true });
  fs.writeFileSync(path.join(project.styleDir, 'refs', 'look.png'), await figurePng({ size: 200, canvas: 300, colour: [200, 60, 60] }));
  fs.writeFileSync(path.join(project.root, 'concept.png'), await figurePng({ size: 300, canvas: 400 }));
  return project;
}

describe('style and subject references', () => {
  it('sends the style guide references to PixelLab stills, and per-call references and overrides', async () => {
    const project = await setup();
    project.createAsset({ id: 'barrel', kind: 'prop', description: 'a barrel', canvas: { width: 32, height: 32 }, directions: '1' });
    const { providers, calls } = fakePixelLab();

    // no references: the standard pixflux endpoint
    await generateImage(project, providers, { assetId: 'barrel', timeoutSec: 5 });
    expect(calls.at(-1)!.url).toMatch(/create-image-pixflux$/);

    project.updateStyleGuide({ references: ['refs/look.png'] });
    const r = await generateImage(project, providers, { assetId: 'barrel', references: ['concept.png'], timeoutSec: 5 });
    expect(r.pending).toEqual([]);
    const v2 = calls.find(c => c.url.endsWith('/generate-image-v2'))!;
    expect(v2.body.style_image.size).toEqual({ width: 300, height: 300 });
    expect(v2.body.style_options).toEqual({ color_palette: true, outline: true, detail: true, shading: true });
    expect(v2.body.reference_images).toHaveLength(1);
    expect(v2.body.reference_images[0].size).toEqual({ width: 400, height: 400 });

    // [] skips the style guide's references for one call
    await generateImage(project, providers, { assetId: 'barrel', styleReferences: [], timeoutSec: 5 });
    expect(calls.at(-1)!.url).toMatch(/create-image-pixflux$/);

    project.updateStyleGuide({ references: ['refs/missing.png'] });
    await expect(generateImage(project, providers, { assetId: 'barrel', timeoutSec: 5 })).rejects.toThrow(/Style reference not found: art\/style\/refs\/missing\.png/);
  });

  it('turns a concept sprite into an animatable PixelLab character with /create-character-v3', async () => {
    const project = await setup();
    project.updateStyleGuide({ providerStyle: { pixellab: { view: 'low top-down' } } });
    project.createAsset({ id: 'hero', description: 'a knight', canvas: { width: 48, height: 48 }, directions: '8' });
    const { providers, calls } = fakePixelLab();

    const r = await generateCharacter(project, providers, { assetId: 'hero', references: ['concept.png'], templateId: 'mannequin', timeoutSec: 5 });
    expect(r.pending).toEqual([]);
    const v3 = calls.find(c => c.url.endsWith('/create-character-v3'))!;
    expect(v3.body).toMatchObject({ n_directions: 8, view: 'low top-down', template_id: 'mannequin', no_background: true });
    expect(await sizeOf(v3.body.reference_image)).toEqual([256, 256]); // 400 px shrunk to the v3 limit
    expect(project.asset('hero').provider.pixellab?.characterId).toBe('char-1');
    expect(project.framesOnDisk('hero', 'raw').stand.s).toHaveLength(1);

    // the result is a PixelLab character, so it animates by id
    await animateFromPrompt(project, providers, { assetId: 'hero', animation: 'walk', action: 'walking', frames: 4, directions: ['s'], timeoutSec: 5 });
    expect(calls.find(c => c.url.endsWith('/animate-character'))!.body.character_id).toBe('char-1');
  });

  it('uses /create-character-pro for pro characters with a style or concept image', async () => {
    const project = await setup();
    project.updateStyleGuide({ references: ['refs/look.png'], providerStyle: { pixellab: { characterMode: 'pro', view: 'side' } } });
    project.createAsset({ id: 'hero', description: 'a knight', canvas: { width: 64, height: 64 }, directions: '8' });
    const { providers, calls } = fakePixelLab();

    await generateCharacter(project, providers, { assetId: 'hero', timeoutSec: 5 });
    const styled = calls.find(c => c.url.endsWith('/create-character-pro'))!;
    expect(styled.body.method).toBe('create_with_style');
    expect(styled.body.view).toBe('side');
    expect(styled.body.concept_image).toBeUndefined();
    expect(await sizeOf(styled.body.reference_image)).toEqual([168, 168]);

    await generateCharacter(project, providers, { assetId: 'hero', references: ['concept.png'], timeoutSec: 5 });
    const concept = calls.filter(c => c.url.endsWith('/create-character-pro'))[1];
    expect(concept.body.method).toBe('create_from_concept');
    expect(await sizeOf(concept.body.concept_image)).toEqual([400, 400]);
  });

  it("says when a standard PixelLab character can't use the style references", async () => {
    const project = await setup();
    project.updateStyleGuide({ references: ['refs/look.png'] });
    project.createAsset({ id: 'hero', description: 'a knight', canvas: { width: 48, height: 48 }, directions: '8' });
    const { providers, calls } = fakePixelLab();
    const r = await generateCharacter(project, providers, { assetId: 'hero', timeoutSec: 5 });
    expect(calls[0].url).toMatch(/create-character-with-8-directions$/);
    expect(r.warnings.join('\n')).toMatch(/standard characters take no style image/);
  });

  it('sends references to OpenAI as input images on the edits endpoint', async () => {
    const project = await setup('painted');
    project.createAsset({ id: 'lamp', kind: 'prop', description: 'an oil lamp', canvas: { width: 128, height: 128 }, directions: '1' });
    const { client, calls } = fakeOpenAI();
    const providers = Providers.of({ openai: client });

    await generateImage(project, providers, { assetId: 'lamp', timeoutSec: 5 });
    expect(calls.at(-1)!.url).toMatch(/\/images\/generations$/);

    project.updateStyleGuide({ references: ['refs/look.png'] });
    await generateImage(project, providers, { assetId: 'lamp', references: ['concept.png'], timeoutSec: 5 });
    const edit = calls.at(-1)!;
    expect(edit.url).toMatch(/\/images\/edits$/);
    expect(edit.form!.getAll('image[]')).toHaveLength(2);
    expect(String(edit.form!.get('model'))).toBe('gpt-image-2.5-sunburst');
    expect(String(edit.form!.get('prompt'))).toMatch(/The first input image shows the subject.*The last input image is a style reference/);
    expect(OpenAIClient.referencePrompt({ prompt: 'x', size: { width: 1, height: 1 }, styleImages: [Buffer.alloc(1), Buffer.alloc(1)] }, { model: 'm', editModel: 'e', quality: 'low', background: 'opaque' })).toMatch(
      /The input images are a style reference/
    );
  });

  it('gives Ludo the style reference unless providerStyle.ludo.styleImage is set, and refuses subject references', async () => {
    const project = await setup('painted');
    fs.writeFileSync(path.join(project.styleDir, 'ludo.png'), await figurePng({ size: 20, canvas: 40 }));
    project.updateStyleGuide({ references: ['refs/look.png'] });
    project.createAsset({ id: 'lamp', kind: 'prop', description: 'an oil lamp', canvas: { width: 128, height: 128 }, directions: '1' });
    const { client, calls } = fakeLudo();
    const providers = Providers.of({ ludo: client });

    await generateImage(project, providers, { assetId: 'lamp', timeoutSec: 5 });
    const styled = calls.find(c => c.url.endsWith('/assets/image/style'))!;
    const sent = async (dataUrl: string) => (await sharp(Buffer.from(dataUrl.split(',')[1], 'base64')).metadata()).width;
    expect(await sent(styled.body.style_image)).toBe(300);

    project.updateStyleGuide({ providerStyle: { ludo: { styleImage: 'ludo.png' } } });
    await generateImage(project, providers, { assetId: 'lamp', timeoutSec: 5 });
    expect(await sent(calls.filter(c => c.url.endsWith('/assets/image/style'))[1].body.style_image)).toBe(40);

    await expect(generateImage(project, providers, { assetId: 'lamp', references: ['concept.png'], timeoutSec: 5 })).rejects.toThrow(/Ludo makes new images from text/);
  });

  it('sends terrain references with a PixelLab tileset', () => {
    const png = Buffer.from('png');
    const body = PixelLabClient.tilesetBody({ lower: 'water', upper: 'sand', tileSize: 16, references: { lower: png, upper: png } }, {});
    expect(body.lower_reference_image).toEqual(b64(png));
    expect(body.upper_reference_image).toEqual(b64(png));
    expect(body.transition_reference_image).toBeUndefined();
    const side = PixelLabClient.tilesetBody({ lower: 'stone', tileSize: 16, sidescroller: true, references: { transition: png } }, {});
    expect(side.transition_reference_image).toEqual(b64(png));
    expect(side.upper_reference_image).toBeUndefined();
  });
});
