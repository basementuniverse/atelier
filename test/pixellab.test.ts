import fs from 'node:fs';
import path from 'node:path';
import { zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import {
  PixelLabClient,
  PixelLabError,
  extractCharacterId,
  extractJobs,
  matchDirection,
  parseCharacterZip,
} from '../src/providers/pixellab.js';
import { Project } from '../src/core/project.js';
import { Providers } from '../src/providers/registry.js';
import { animateFromPrompt, collectPending, generateCharacter, normaliseAsset } from '../src/core/ops.js';
import { figurePng, tempDir, walkFrames } from './helpers.js';

const b64 = (b: Buffer) => ({ type: 'base64', base64: b.toString('base64'), format: 'png' });

describe('request bodies', () => {
  it('uses the v2 field names', () => {
    expect(
      PixelLabClient.characterBody({ description: 'knight', imageSize: { width: 64, height: 64 }, directions: 8, view: 'low top-down', outline: 'selective outline' })
    ).toEqual({ description: 'knight', image_size: { width: 64, height: 64 }, async_mode: true, view: 'low top-down', outline: 'selective outline' });

    expect(
      PixelLabClient.animateBody({ characterId: 'c1', mode: 'v3', actionDescription: 'walk', frameCount: 8, directions: ['south'] })
    ).toEqual({ character_id: 'c1', mode: 'v3', action_description: 'walk', frame_count: 8, keep_first_frame: false, directions: ['south'], async_mode: true });

    expect(PixelLabClient.animateBody({ characterId: 'c1', mode: 'template', templateAnimationId: 'walking-8-frames', frameCount: 8 })).toEqual({
      character_id: 'c1',
      mode: 'template',
      template_animation_id: 'walking-8-frames',
      async_mode: true,
    });
  });
});

describe('response parsing', () => {
  it('finds job ids in the shapes PixelLab uses', () => {
    expect(extractJobs({ background_job_id: 'j1', character_id: 'c' })).toEqual([{ jobId: 'j1' }]);
    expect(extractJobs({ background_job_ids: ['a', 'b'], directions: ['south', 'west'] })).toEqual([
      { jobId: 'a', direction: 'south' },
      { jobId: 'b', direction: 'west' },
    ]);
    expect(extractJobs({ jobs: [{ id: 'x', direction: 'north' }] })).toEqual([{ jobId: 'x', direction: 'north' }]);
    expect(extractCharacterId({ character_id: 'c9' })).toBe('c9');
  });

  it('matches the longest direction token', () => {
    expect(matchDirection('rotations/north-east.png')).toBe('north-east');
    expect(matchDirection('animations/walk/north/frame_001.png')).toBe('north');
    expect(matchDirection('south_west')).toBe('south-west');
    expect(matchDirection('northern')).toBeUndefined();
  });

  it('parses a character ZIP', async () => {
    const png = await figurePng({ size: 16 });
    const zip = Buffer.from(
      zipSync({
        'metadata.json': new TextEncoder().encode('{"name":"knight"}'),
        'rotations/south.png': png,
        'rotations/north-east.png': png,
        'animations/walking-8-frames/south/frame_002.png': png,
        'animations/walking-8-frames/south/frame_001.png': png,
        'readme.txt': new Uint8Array([1]),
      })
    );
    const parsed = parseCharacterZip(zip);
    expect([...parsed.rotations.keys()].sort()).toEqual(['north-east', 'south']);
    expect(parsed.animations.get('walking-8-frames')?.get('south')).toHaveLength(2);
    expect(parsed.metadata).toEqual([{ name: 'knight' }]);
  });
});

/** A tiny fake of the PixelLab API: jobs finish on their second poll. */
function fakePixelLab(opts: { size: number }) {
  const jobs = new Map<string, { polls: number; result: unknown }>();
  const calls: { method: string; url: string; body?: any }[] = [];
  let n = 0;

  const fetchImpl = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, url, body });
    const json = (status: number, v: unknown) =>
      new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } });

    if (url.endsWith('/create-character-with-8-directions') || url.endsWith('/create-character-with-4-directions')) {
      const dirs = url.includes('-8-')
        ? ['south', 'south-west', 'west', 'north-west', 'north', 'north-east', 'east', 'south-east']
        : ['south', 'west', 'east', 'north'];
      const images: Record<string, unknown> = {};
      for (const d of dirs) images[d] = b64(await figurePng({ size: opts.size, ox: 3, facing: d.includes('west') ? 'left' : 'right' }));
      const id = `job${++n}`;
      jobs.set(id, { polls: 0, result: { images } });
      return json(200, { character_id: 'char-1', background_job_id: id, status: 'processing' });
    }
    if (url.endsWith('/animate-character')) {
      const ids: string[] = [];
      for (const d of body.directions) {
        const id = `job${++n}`;
        // v3 includes the reference frame first unless keep_first_frame is false
        const frames = await walkFrames(body.frame_count + (body.keep_first_frame === false ? 0 : 1), opts.size, { ox: -2 });
        jobs.set(id, { polls: 0, result: { images: frames.map(b64) } });
        ids.push(id);
      }
      return json(200, { background_job_ids: ids, directions: body.directions, status: 'processing' });
    }
    const m = url.match(/\/background-jobs\/(.+)$/);
    if (m) {
      const job = jobs.get(m[1]);
      if (!job) return json(404, { detail: 'not found' });
      job.polls++;
      return json(200, job.polls < 2 ? { id: m[1], status: 'processing' } : { id: m[1], status: 'completed', last_response: job.result });
    }
    if (url.endsWith('/balance')) return json(200, { usd: 1.23 });
    return json(404, { detail: `no route ${method} ${url}` });
  }) as typeof fetch;

  const client = new PixelLabClient({ apiKey: 'test', fetch: fetchImpl, pollInterval: 1 });
  return { client, providers: Providers.of({ pixellab: client }), fetchImpl, calls };
}

describe('PixelLab pipeline (mocked API)', () => {
  it('generates an 8-way character, animates a walk, mirrors east, normalises', async () => {
    const root = tempDir();
    const project = new Project(root);
    project.init({ name: 'test' });
    project.updateStyleGuide({ promptPrefix: '16-bit fantasy', providerStyle: { pixellab: { outline: 'selective outline' } } });
    project.createAsset({ id: 'hero', description: 'a blue knight', canvas: { width: 48, height: 48 }, directions: '8' });
    const { providers, calls } = fakePixelLab({ size: 48 });

    const gen = await generateCharacter(project, providers, { assetId: 'hero', timeoutSec: 5 });
    expect(gen.pending).toEqual([]);
    expect(gen.warnings).toEqual([]);
    const createCall = calls.find(c => c.url.endsWith('-8-directions'))!;
    expect(createCall.body.description).toBe('16-bit fantasy, a blue knight');
    expect(createCall.body.outline).toBe('selective outline');
    expect(project.asset('hero').provider.pixellab?.characterId).toBe('char-1');

    const raw = project.framesOnDisk('hero', 'raw');
    expect(Object.keys(raw.stand).sort()).toEqual(['e', 'n', 'ne', 'nw', 's', 'se', 'sw', 'w']);

    const anim = await animateFromPrompt(project, providers, { assetId: 'hero', animation: 'walk', action: 'walking', frames: 8, timeoutSec: 5 });
    expect(anim.warnings).toEqual([]);
    const animCall = calls.find(c => c.url.endsWith('/animate-character'))!;
    // east-facing directions are mirrored, not generated
    expect(animCall.body.directions.sort()).toEqual(['north', 'north-west', 'south', 'south-west', 'west']);
    const walk = project.framesOnDisk('hero', 'raw').walk;
    expect(Object.keys(walk).sort()).toEqual(['e', 'n', 'ne', 'nw', 's', 'se', 'sw', 'w']);
    expect(walk.s).toHaveLength(8); // keep_first_frame: false
    expect(project.asset('hero').animations.walk).toMatchObject({ frames: 8, fps: 10, mode: 'repeat' });

    const results = await normaliseAsset(project, { assetId: 'hero' });
    expect(results.filter(r => r.mirroredFrom).map(r => r.direction).sort()).toEqual(['e', 'e', 'ne', 'ne', 'se', 'se']);
    expect(project.listFrameFiles('hero', 'frames', 'walk', 'e')).toHaveLength(8);

    // provenance + sources kept
    expect(project.provenance('hero').map(e => e.op)).toEqual(['generate_character', 'animate_from_prompt', 'normalise_frames']);
    expect(fs.existsSync(path.join(project.assetDir('hero'), 'sources'))).toBe(true);
  });

  it('leaves jobs pending on timeout and collects them later', async () => {
    const root = tempDir();
    const project = new Project(root);
    project.init({});
    project.createAsset({ id: 'slime', description: 'green slime', canvas: { width: 32, height: 32 }, directions: '4' });
    const { providers, fetchImpl } = fakePixelLab({ size: 32 });
    const slow = Providers.of({ pixellab: new PixelLabClient({ apiKey: 'x', fetch: fetchImpl, pollInterval: 50 }) });
    const r = await generateCharacter(project, slow, { assetId: 'slime', timeoutSec: 0 });
    expect(r.pending).toHaveLength(1);
    expect(project.pending('slime')).toHaveLength(1);
    const later = await collectPending(project, providers, 'slime', 5);
    expect(later.pending).toHaveLength(0);
    expect(project.pending('slime')).toHaveLength(0);
    expect(Object.keys(project.framesOnDisk('slime', 'raw').stand).sort()).toEqual(['e', 'n', 's', 'w']);
  });

  it('explains HTTP errors', async () => {
    const client = new PixelLabClient({
      apiKey: 'bad',
      fetch: (async () => new Response('{"detail":"nope"}', { status: 402, headers: { 'content-type': 'application/json' } })) as typeof fetch,
    });
    await expect(client.balance()).rejects.toThrow(PixelLabError);
    await expect(client.balance()).rejects.toThrow(/not enough credits/);
  });
});

describe('PixelLab documented fallbacks and costs', () => {
  it('reads rotation_urls from GET /characters/{id} when the job result has no images, and records usage', async () => {
    const png = await figurePng({ size: 32 });
    const calls: string[] = [];
    let polls = 0;
    const fetchImpl = (async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push(`${init?.method ?? 'GET'} ${url}`);
      const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200, headers: { 'content-type': 'application/json' } });
      if (url.endsWith('/create-character-with-4-directions')) {
        return json({ character_id: 'c-7', background_job_id: 'j-1', status: 'processing', usage: { type: 'generations', generations: 1 } });
      }
      if (url.endsWith('/background-jobs/j-1')) {
        return json(++polls < 2 ? { id: 'j-1', status: 'processing', created_at: '' } : { id: 'j-1', status: 'completed', created_at: '', last_response: { ok: true } });
      }
      if (url.endsWith('/characters/c-7')) {
        return json({
          id: 'c-7',
          status: 'completed',
          rotation_urls: { south: 'https://cdn.test/s.png?t=1', west: 'https://cdn.test/w.png', east: 'https://cdn.test/e.png', north: 'https://cdn.test/n.png' },
          animations: [],
        });
      }
      if (url.startsWith('https://cdn.test/')) return new Response(new Uint8Array(png), { status: 200, headers: { 'content-type': 'image/png' } });
      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    const project = new Project(tempDir());
    project.init({});
    project.updateConfig({ budgets: { usdPerUnit: { 'pixellab:generations': 0.02 } } });
    project.createAsset({ id: 'bat', description: 'bat', canvas: { width: 32, height: 32 }, directions: '4', mirror: false });
    const providers = Providers.of({ pixellab: new PixelLabClient({ apiKey: 'k', fetch: fetchImpl, pollInterval: 1 }) });
    const r = await generateCharacter(project, providers, { assetId: 'bat', timeoutSec: 5 });
    expect(r.warnings).toEqual([]);
    expect(calls).toContain('GET https://api.pixellab.ai/v2/characters/c-7');
    expect(Object.keys(project.framesOnDisk('bat', 'raw').stand).sort()).toEqual(['e', 'n', 's', 'w']);
    expect(project.db().ledger()).toMatchObject([{ provider: 'pixellab', unit: 'generations', amount: 1, usd: 0.02 }]);
  });

  it('parses animation frames from character detail', async () => {
    const { detailAnimationFrames, detailRotations } = await import('../src/providers/pixellab.js');
    const detail = {
      rotation_urls: { south: 'a', 'north-east': 'b', east: null },
      animations: [
        { animation_type: 'walk', animation_group_id: 'g1', directions: [{ direction: 'south', frame_count: 2, frames: ['f1', 'f2'] }] },
        { animation_type: 'custom', display_name: 'hero-idle', animation_group_id: 'g2', directions: [{ direction: 'west', frame_count: 1, frames: ['x'] }] },
      ],
    };
    expect([...detailRotations(detail)]).toEqual([['south', 'a'], ['north-east', 'b']]);
    expect(detailAnimationFrames(detail, { groupId: 'g1' }).get('south')).toEqual(['f1', 'f2']);
    expect(detailAnimationFrames(detail, { name: 'hero-idle' }).get('west')).toEqual(['x']);
  });
});
