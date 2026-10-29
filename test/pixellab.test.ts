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

    expect(PixelLabClient.characterBody({ description: 'dwarf', imageSize: { width: 52, height: 52 }, directions: 4, proportions: 'chibi' }).proportions).toEqual({
      type: 'preset',
      name: 'chibi',
    });
    expect(
      PixelLabClient.characterBody({ description: 'dwarf', imageSize: { width: 52, height: 52 }, directions: 4, proportions: { legsLength: 0.7, shoulderWidth: 1.3 } })
        .proportions
    ).toEqual({ type: 'custom', legs_length: 0.7, shoulder_width: 1.3 });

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

  it('takes animation frames from one copy of a v3 job result', async () => {
    const { animationImages } = await import('../src/providers/pixellab.js');
    const png = (await figurePng({ size: 16 })).toString('base64');
    // the live shape: inline images (reference frame + 2) and storage URLs (2)
    const payload = {
      direction: 'south',
      frame_count: 2,
      images: [0, 1, 2].map(() => ({ type: 'base64', base64: png })),
      storage_urls: { frames: ['https://storage.test/a.png', 'https://storage.test/b.png'] },
    };
    expect(animationImages(payload).map(i => i.path)).toEqual(['images[0]', 'images[1]', 'images[2]']);
    // storage URLs are used when there are no inline images
    expect(animationImages({ storage_urls: payload.storage_urls }).map(i => i.url)).toEqual(payload.storage_urls.frames);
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

/**
 * A tiny fake of the PixelLab API on the free tier: jobs finish on their
 * `donePolls`th poll (default 2) and only one may run at a time. Like the live
 * API, a request made while a job is running gets a 429, a v3 animate request
 * only starts its first direction, and an animation job carries the frames
 * twice (inline with the reference frame first, and as storage URLs).
 * `busyFor` refuses the first n animate requests with a 429 (a job running
 * elsewhere), `skip` lists directions that get no job at all, `reject`
 * directions whose request fails, and `rejectGroups` refuses any request that
 * joins an existing animation group.
 */
function fakePixelLab(opts: {
  size: number;
  donePolls?: number;
  busyFor?: number;
  skip?: string[];
  reject?: string[];
  rejectGroups?: boolean;
}) {
  const jobs = new Map<string, { polls: number; result: unknown }>();
  const calls: { method: string; url: string; body?: any }[] = [];
  const donePolls = opts.donePolls ?? 2;
  let n = 0;
  let groups = 0;
  let busy = opts.busyFor ?? 0;
  const running = () => [...jobs.values()].some(j => j.polls < donePolls);
  const busyReply = () => ({ detail: 'Maximum 1 concurrent background jobs allowed (Tier 0). You have 1 active jobs.' });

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
      if (running()) return json(429, busyReply());
      if (busy > 0) {
        busy--;
        return json(429, busyReply());
      }
      if (opts.rejectGroups && body.animation_group_id) return json(422, { detail: 'animation_group_id not allowed' });
      if (body.directions.some((d: string) => opts.reject?.includes(d))) return json(422, { detail: 'bad direction' });
      const group = body.animation_group_id ?? `group${++groups}`;
      const dirs: string[] = (body.mode === 'v3' ? body.directions.slice(0, 1) : body.directions).filter(
        (d: string) => !opts.skip?.includes(d)
      );
      const ids: string[] = [];
      for (const d of dirs) {
        const id = `job${++n}`;
        if (body.mode === 'v3') {
          // the reference frame comes first in `images` whatever keep_first_frame says
          const frames = await walkFrames(body.frame_count + 1, opts.size, { ox: -2 });
          const storage = frames.slice(1).map((_, i) => `https://storage.test/${id}/${i}.png`);
          jobs.set(id, { polls: 0, result: { direction: d, frame_count: body.frame_count, images: frames.map(b64), storage_urls: { frames: storage } } });
        } else {
          const frames = await walkFrames(8, opts.size, { ox: -2 });
          jobs.set(id, { polls: 0, result: { images: frames.map(b64) } });
        }
        ids.push(id);
      }
      return json(200, { background_job_ids: ids, directions: dirs, animation_group_id: group, status: 'processing' });
    }
    const m = url.match(/\/background-jobs\/(.+)$/);
    if (m) {
      const job = jobs.get(m[1]);
      if (!job) return json(404, { detail: 'not found' });
      job.polls++;
      return json(200, job.polls < donePolls ? { id: m[1], status: 'processing' } : { id: m[1], status: 'completed', last_response: job.result });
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
    expect(createCall.body.description).toBe('a blue knight. Style: 16-bit fantasy');
    expect(createCall.body.outline).toBe('selective outline');
    expect(project.asset('hero').provider.pixellab?.characterId).toBe('char-1');

    const raw = project.framesOnDisk('hero', 'raw');
    expect(Object.keys(raw.stand).sort()).toEqual(['e', 'n', 'ne', 'nw', 's', 'se', 'sw', 'w']);

    const anim = await animateFromPrompt(project, providers, { assetId: 'hero', animation: 'walk', action: 'walking', frames: 8, timeoutSec: 5 });
    expect(anim.warnings).toEqual([]);
    // one v3 request per direction; east-facing directions are mirrored, not generated
    const animCalls = calls.filter(c => c.url.endsWith('/animate-character'));
    // the character carries the style: the action describes only the motion
    expect(animCalls[0].body.action_description).toBe('walking');
    expect(animCalls.map(c => c.body.directions)).toEqual([['south'], ['south-west'], ['west'], ['north-west'], ['north']]);
    // the first request starts the animation group, the rest join it
    expect(animCalls.map(c => c.body.animation_group_id)).toEqual([undefined, 'group1', 'group1', 'group1', 'group1']);
    expect(project.asset('hero').provider.pixellab?.animationGroups?.walk).toBe('group1');
    const walk = project.framesOnDisk('hero', 'raw').walk;
    expect(Object.keys(walk).sort()).toEqual(['e', 'n', 'ne', 'nw', 's', 'se', 'sw', 'w']);
    // inline frames only (not the storage URL copies), reference frame dropped
    for (const d of Object.keys(walk)) expect(walk[d]).toHaveLength(8);
    expect(calls.some(c => c.url.startsWith('https://storage.test/'))).toBe(false);
    expect(project.asset('hero').animations.walk).toMatchObject({ frames: 8, fps: 10, mode: 'repeat' });

    const results = await normaliseAsset(project, { assetId: 'hero' });
    expect(results.filter(r => r.mirroredFrom).map(r => r.direction).sort()).toEqual(['e', 'e', 'ne', 'ne', 'se', 'se']);
    expect(project.listFrameFiles('hero', 'frames', 'walk', 'e')).toHaveLength(8);

    // provenance + sources kept
    // one animate op per generated direction
    expect(project.provenance('hero').map(e => e.op)).toEqual([
      'generate_character',
      ...Array(5).fill('animate_from_prompt'),
      'normalise_frames',
    ]);
    expect(fs.existsSync(path.join(project.assetDir('hero'), 'sources'))).toBe(true);
  });

  it('redoes a direction inside the animation group it already has', async () => {
    const project = new Project(tempDir());
    project.init({});
    project.createAsset({ id: 'hero', description: 'knight', canvas: { width: 48, height: 48 }, directions: '4' });
    const { providers, calls } = fakePixelLab({ size: 48 });
    await generateCharacter(project, providers, { assetId: 'hero', timeoutSec: 5, proportions: { legsLength: 0.7 } });
    expect(calls.find(c => c.url.endsWith('-4-directions'))!.body.proportions).toEqual({ type: 'custom', legs_length: 0.7 });
    await animateFromPrompt(project, providers, { assetId: 'hero', animation: 'walk', action: 'walking', frames: 8, timeoutSec: 5 });
    const redo = await animateFromPrompt(project, providers, { assetId: 'hero', animation: 'walk', action: 'walking', frames: 8, directions: ['s'], timeoutSec: 5 });
    expect(redo.warnings).toEqual([]);
    const animCalls = calls.filter(c => c.url.endsWith('/animate-character'));
    expect(animCalls.at(-1)!.body).toMatchObject({ directions: ['south'], animation_group_id: 'group1' });
    expect(project.asset('hero').provider.pixellab?.animationGroups?.walk).toBe('group1');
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

  it('warns about directions that come back with no animation', async () => {
    const project = new Project(tempDir());
    project.init({});
    project.createAsset({ id: 'hero', description: 'knight', canvas: { width: 48, height: 48 }, directions: '8' });
    const { providers } = fakePixelLab({ size: 48, skip: ['north'] });
    await generateCharacter(project, providers, { assetId: 'hero', timeoutSec: 5 });
    const anim = await animateFromPrompt(project, providers, { assetId: 'hero', animation: 'walk', action: 'walking', frames: 8, timeoutSec: 5 });
    expect(anim.warnings).toEqual(['No animation returned for: n']);
    expect(Object.keys(project.framesOnDisk('hero', 'raw').walk).sort()).toEqual(['e', 'ne', 'nw', 's', 'se', 'sw', 'w']);
  });

  it('sends a direction on its own when joining the group is refused, and keeps going past failures', async () => {
    const project = new Project(tempDir());
    project.init({});
    project.createAsset({ id: 'hero', description: 'knight', canvas: { width: 48, height: 48 }, directions: '8' });
    const { providers, calls } = fakePixelLab({ size: 48, rejectGroups: true, reject: ['west'] });
    await generateCharacter(project, providers, { assetId: 'hero', timeoutSec: 5 });
    const anim = await animateFromPrompt(project, providers, { assetId: 'hero', animation: 'walk', action: 'walking', frames: 8, timeoutSec: 5 });
    // sw, nw, n: group refused; w: group refused, then its own request failed too
    expect(anim.warnings).toHaveLength(5);
    expect(anim.warnings[0]).toMatch(/^sw: adding to animation group group1 failed \(.*animation_group_id not allowed.*\); sent on its own\.$/);
    expect(anim.warnings[2]).toMatch(/^w: animate request failed: .*bad direction/);
    // 1 + (sw, w, nw, n) × (with group, then without)
    expect(calls.filter(c => c.url.endsWith('/animate-character'))).toHaveLength(9);
    const walk = project.framesOnDisk('hero', 'raw').walk;
    expect(Object.keys(walk).sort()).toEqual(['n', 'ne', 'nw', 's', 'se', 'sw']);
    for (const d of Object.keys(walk)) expect(walk[d]).toHaveLength(8);
  });

  it('backs off and retries while PixelLab is busy with another job', async () => {
    const project = new Project(tempDir());
    project.init({});
    project.createAsset({ id: 'hero', description: 'knight', canvas: { width: 48, height: 48 }, directions: '8' });
    const { providers, calls } = fakePixelLab({ size: 48, busyFor: 2 });
    await generateCharacter(project, providers, { assetId: 'hero', timeoutSec: 5 });
    const anim = await animateFromPrompt(project, providers, { assetId: 'hero', animation: 'walk', action: 'walking', frames: 8, timeoutSec: 5 });
    expect(anim.warnings).toEqual([]);
    expect(calls.filter(c => c.url.endsWith('/animate-character'))).toHaveLength(7); // 2 refused + 5
    const walk = project.framesOnDisk('hero', 'raw').walk;
    expect(Object.keys(walk).sort()).toEqual(['e', 'n', 'ne', 'nw', 's', 'se', 'sw', 'w']);
  });

  it('stops sending at the timeout and leaves the running direction pending', async () => {
    const project = new Project(tempDir());
    project.init({});
    project.createAsset({ id: 'hero', description: 'knight', canvas: { width: 48, height: 48 }, directions: '8' });
    const { providers, calls } = fakePixelLab({ size: 48, donePolls: 4 });
    await generateCharacter(project, providers, { assetId: 'hero', timeoutSec: 5 });
    const anim = await animateFromPrompt(project, providers, { assetId: 'hero', animation: 'walk', action: 'walking', frames: 8, timeoutSec: 0 });
    expect(calls.filter(c => c.url.endsWith('/animate-character'))).toHaveLength(1);
    expect(anim.pending).toHaveLength(1);
    expect(anim.warnings).toEqual([
      'Not sent within the 0s timeout: sw, w, nw, n. Once the pending job is collected (job_wait), call animate_from_prompt again with directions: ["sw", "w", "nw", "n"].',
    ]);
    // the running direction is kept and can be collected later
    const later = await collectPending(project, providers, 'hero', 5);
    expect(later.pending).toHaveLength(0);
    expect(Object.keys(project.framesOnDisk('hero', 'raw').walk)).toEqual(['s']);
  });

  it('fails outright when PixelLab stays busy past the timeout', async () => {
    const project = new Project(tempDir());
    project.init({});
    project.createAsset({ id: 'hero', description: 'knight', canvas: { width: 48, height: 48 }, directions: '4' });
    const { providers } = fakePixelLab({ size: 48, busyFor: 1000 });
    await generateCharacter(project, providers, { assetId: 'hero', timeoutSec: 5 });
    await expect(animateFromPrompt(project, providers, { assetId: 'hero', animation: 'walk', action: 'walking', frames: 8, timeoutSec: 0 })).rejects.toThrow(/HTTP 429/);
    expect(project.pending('hero')).toHaveLength(0);
  });

  it('fails the op when no direction could be submitted', async () => {
    const project = new Project(tempDir());
    project.init({});
    project.createAsset({ id: 'hero', description: 'knight', canvas: { width: 48, height: 48 }, directions: '4' });
    const { providers } = fakePixelLab({ size: 48, reject: ['south', 'west', 'north'] });
    await generateCharacter(project, providers, { assetId: 'hero', timeoutSec: 5 });
    await expect(animateFromPrompt(project, providers, { assetId: 'hero', animation: 'walk', action: 'walking', frames: 8, timeoutSec: 5 })).rejects.toThrow(/bad direction/);
    expect(project.pending('hero')).toHaveLength(0);
  });

  it('sends template animations as one request', async () => {
    const project = new Project(tempDir());
    project.init({});
    project.createAsset({ id: 'hero', description: 'knight', canvas: { width: 48, height: 48 }, directions: '4' });
    const { providers, calls } = fakePixelLab({ size: 48 });
    await generateCharacter(project, providers, { assetId: 'hero', timeoutSec: 5 });
    const anim = await animateFromPrompt(project, providers, { assetId: 'hero', animation: 'walk', template: 'walking-8-frames', timeoutSec: 5 });
    expect(anim.warnings).toEqual([]);
    const animCalls = calls.filter(c => c.url.endsWith('/animate-character'));
    expect(animCalls).toHaveLength(1);
    expect(animCalls[0].body.directions).toEqual(['south', 'west', 'north']);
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
