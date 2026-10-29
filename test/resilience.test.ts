import { describe, expect, it } from 'vitest';
import { Project } from '../src/core/project.js';
import { Providers } from '../src/providers/registry.js';
import { PixelLabClient } from '../src/providers/pixellab.js';
import { LudoClient } from '../src/providers/ludo.js';
import { NetworkError, fetchWithRetry, pollJobs, type JobState } from '../src/providers/provider.js';
import { animateFromPrompt, generateCharacter, pixellabCharacterSize } from '../src/core/ops.js';
import { generateImage } from '../src/core/generate.js';
import { collectPending } from '../src/core/pipeline.js';
import { figurePng, tempDir } from './helpers.js';
import { fakeLudo, flaky, networkError } from './fakes.js';

const json = (status: number, v: unknown) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } });
const b64 = (b: Buffer) => ({ type: 'base64', base64: b.toString('base64'), format: 'png' });

describe('fetchWithRetry', () => {
  const opts = { provider: 'Test', endpoint: 'POST /x', delays: [1, 1] };

  it('retries a POST that failed to connect', async () => {
    let calls = 0;
    const f = (async () => (++calls < 3 ? Promise.reject(networkError('UND_ERR_CONNECT_TIMEOUT')) : json(200, { ok: true }))) as typeof fetch;
    const res = await fetchWithRetry(f, 'http://x.test/', { method: 'POST' }, opts);
    expect(res.status).toBe(200);
    expect(calls).toBe(3);
  });

  it('never resends a POST that may have reached the server', async () => {
    let calls = 0;
    const f = (async () => (calls++, Promise.reject(networkError('UND_ERR_SOCKET')))) as typeof fetch;
    const err = await fetchWithRetry(f, 'http://x.test/', { method: 'POST' }, opts).catch(e => e);
    expect(calls).toBe(1);
    expect(err).toBeInstanceOf(NetworkError);
    expect(err.sent).toBe('unknown');
    expect(err.message).toMatch(/may or may not have reached Test/);
  });

  it('retries GETs on any network error, then reports it', async () => {
    let calls = 0;
    const f = (async () => (calls++, Promise.reject(networkError('ECONNRESET')))) as typeof fetch;
    const err = await fetchWithRetry(f, 'http://x.test/', { method: 'GET' }, { ...opts, endpoint: 'GET /x' }).catch(e => e);
    expect(calls).toBe(3);
    expect(err).toBeInstanceOf(NetworkError);
  });
});

describe('pollJobs', () => {
  it('rides out transient errors and reports them if the deadline comes first', async () => {
    let offline = true;
    const getJob = async (id: string): Promise<JobState> => {
      if (offline) throw networkError('ETIMEDOUT');
      return { id, status: 'completed', raw: {} };
    };
    const down = await pollJobs(getJob, ['a'], 20, { pollInterval: 1 });
    expect(down.pending).toEqual(['a']);
    expect(down.error).toMatch(/ETIMEDOUT/);
    offline = false;
    const up = await pollJobs(getJob, ['a'], 1000, { pollInterval: 1 });
    expect(up.finished.map(j => j.id)).toEqual(['a']);
    expect(up.error).toBeUndefined();
  });

  it('still throws errors that are not transient', async () => {
    const getJob = async (): Promise<JobState> => {
      throw new Error('bad key');
    };
    await expect(pollJobs(getJob, ['a'], 100, { pollInterval: 1 })).rejects.toThrow('bad key');
  });
});

describe('PixelLab during an outage', () => {
  /** A PixelLab fake whose job polls (or animate POSTs) can be made to fail at the network level */
  async function setup() {
    const png = await figurePng({ size: 32 });
    const state = { pollsOffline: false, animateError: undefined as string | undefined, connectFailures: 0, animateCalls: 0 };
    let polls = 0;
    const base = (async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/create-character-with-4-directions')) return json(200, { character_id: 'c1', background_job_id: 'j1', status: 'processing' });
      if (url.endsWith('/animate-character')) {
        const body = JSON.parse(String(init!.body));
        state.animateCalls++;
        const id = `a${state.animateCalls}`;
        return json(200, { background_job_ids: [id], directions: body.directions, animation_group_id: 'g1', status: 'processing' });
      }
      if (url.includes('/background-jobs/j1')) {
        return json(200, ++polls < 2 ? { id: 'j1', status: 'processing' } : { id: 'j1', status: 'completed', last_response: { images: { south: b64(png), west: b64(png), north: b64(png), east: b64(png) } } });
      }
      if (url.includes('/background-jobs/a')) return json(200, { status: 'completed', last_response: { images: [b64(png), b64(png), b64(png), b64(png)] } });
      return json(404, {});
    }) as typeof fetch;
    const fetchImpl = flaky(base, (url, method) => {
      if (state.pollsOffline && url.includes('/background-jobs/')) return 'ETIMEDOUT';
      const animate = method === 'POST' && url.endsWith('/animate-character') && state.animateCalls >= 1;
      if (animate && state.connectFailures > 0) {
        state.connectFailures--;
        return 'ECONNREFUSED';
      }
      if (animate && state.animateError) return state.animateError;
      return undefined;
    });
    const client = new PixelLabClient({ apiKey: 'k', fetch: fetchImpl, pollInterval: 1, retryDelays: [1, 1] });
    const project = new Project(tempDir());
    project.init({});
    project.createAsset({ id: 'hero', description: 'dwarf', canvas: { width: 32, height: 32 }, directions: '4', mirror: false });
    return { project, providers: Providers.of({ pixellab: client }), state };
  }

  it('keeps a submitted job pending (not an error) when it cannot be polled, then collects it', async () => {
    const { project, providers, state } = await setup();
    state.pollsOffline = true;
    const r = await generateCharacter(project, providers, { assetId: 'hero', timeoutSec: 0.05 });
    expect(r.pending).toHaveLength(1);
    expect(r.warnings.join('\n')).toMatch(/couldn't be polled .*ETIMEDOUT.*still pending/);
    expect(project.pending('hero')).toHaveLength(1);
    state.pollsOffline = false;
    const later = await collectPending(project, providers, 'hero', 5);
    expect(later.done).toHaveLength(1);
    expect(Object.keys(project.framesOnDisk('hero', 'raw').stand).sort()).toEqual(['e', 'n', 's', 'w']);
  });

  it("doesn't resend a direction after a network error that may have reached PixelLab", async () => {
    const { project, providers, state } = await setup();
    await generateCharacter(project, providers, { assetId: 'hero', timeoutSec: 5 });
    state.animateError = 'UND_ERR_SOCKET';
    const r = await animateFromPrompt(project, providers, { assetId: 'hero', animation: 'walk', action: 'walking', frames: 4, directions: ['s', 'w'], timeoutSec: 5 });
    // s went through; w failed once and was not sent again (with or without the group)
    expect(state.animateCalls).toBe(1);
    expect(r.done).toHaveLength(1);
    expect(r.warnings.join('\n')).toMatch(/w: animate request failed: .*may or may not have reached PixelLab/);
    expect(r.warnings.join('\n')).not.toMatch(/sent on its own/);
  });

  it('retries an animate request that could not connect', async () => {
    const { project, providers, state } = await setup();
    await generateCharacter(project, providers, { assetId: 'hero', timeoutSec: 5 });
    // the second direction's first attempt can't connect; the retry gets through
    state.connectFailures = 1;
    const r = await animateFromPrompt(project, providers, { assetId: 'hero', animation: 'walk', action: 'walking', frames: 4, directions: ['s', 'w'], timeoutSec: 5 });
    expect(r.warnings).toEqual([]);
    expect(Object.keys(project.framesOnDisk('hero', 'raw').walk).sort()).toEqual(['s', 'w']);
  });
});

describe('Ludo rate limits', () => {
  function setup(opts: Parameters<typeof fakeLudo>[0]) {
    const project = new Project(tempDir());
    project.init({ name: 'test', render: 'painted' });
    project.createAsset({ id: 'hero', description: 'fox', canvas: { width: 32, height: 32 }, directions: '4' });
    const ludo = fakeLudo(opts);
    return { project, ...ludo, providers: Providers.of({ ludo: ludo.client }) };
  }

  it('long-polls job status one job at a time', async () => {
    const { project, providers, calls } = setup({});
    await generateImage(project, providers, { assetId: 'hero', timeoutSec: 30 });
    const polls = calls.filter(c => c.url.includes('/assets/jobs/'));
    expect(polls.length).toBeGreaterThan(0);
    for (const p of polls) expect(p.url).toMatch(/\?wait=\d+$/);
  });

  it('waits out a 429 with retry_after instead of failing', async () => {
    const { project, providers } = setup({ rateLimit: { polls: 2, retryAfter: 0.01 } });
    const r = await generateImage(project, providers, { assetId: 'hero', timeoutSec: 30 });
    expect(r.done).toHaveLength(1);
    expect(project.listFrameFiles('hero', 'raw', 'stand', 's')).toHaveLength(1);
  });

  it('leaves the job pending when the rate limit outlasts the timeout', async () => {
    const { project, providers } = setup({ rateLimit: { polls: 1, retryAfter: 120 } });
    const r = await generateImage(project, providers, { assetId: 'hero', timeoutSec: 2 });
    expect(r.pending).toHaveLength(1);
    expect(r.warnings.join('\n')).toMatch(/429.*still pending/s);
  });

  it('keeps the directions already sent when a later animate request fails', async () => {
    const { project, providers } = setup({ failAnimateAfter: 2 });
    for (const d of ['s', 'w', 'n']) await generateImage(project, providers, { assetId: 'hero', direction: d, timeoutSec: 5 });
    const r = await animateFromPrompt(project, providers, { assetId: 'hero', animation: 'walk', action: 'walking', timeoutSec: 5 });
    expect(r.warnings.join('\n')).toMatch(/Request for n failed, so n was not sent: .*HTTP 500/);
    expect(Object.keys(project.framesOnDisk('hero', 'raw').walk).sort()).toEqual(['e', 's', 'w']);
    expect(project.db().ledger().filter(e => e.op === 'animate_from_prompt')[0].amount).toBe(18);
  });

  it('has a long-poll default within what Ludo accepts', () => {
    expect(new LudoClient({ apiKey: 'x' }).longPollSec).toBeLessThanOrEqual(60);
  });
});

describe('PixelLab character size', () => {
  function asset(canvas: { width: number; height: number }, workingScale = 1) {
    const project = new Project(tempDir());
    project.init({});
    project.updateStyleGuide({ resolution: { workingScale } });
    return { project, asset: project.createAsset({ id: 'a', description: 'x', canvas }) };
  }

  it('asks for a character that fits above the baseline', () => {
    const a = asset({ width: 64, height: 64 }); // baseline 60
    expect(pixellabCharacterSize(a.project, a.asset).size).toEqual({ width: 52, height: 52 });
    const b = asset({ width: 64, height: 80 }); // baseline 75
    expect(pixellabCharacterSize(b.project, b.asset).size.height).toBe(65); // 76 × 0.85
  });

  it('honours characterFill and caps at 128 with a warning', () => {
    const a = asset({ width: 64, height: 64 });
    a.project.updateStyleGuide({ providerStyle: { pixellab: { characterFill: 1 } } });
    expect(pixellabCharacterSize(a.project, a.asset).size.height).toBe(61);
    const big = asset({ width: 128, height: 128 }, 2);
    const r = pixellabCharacterSize(big.project, big.asset);
    expect(r.size.height).toBe(128);
    expect(r.warning).toMatch(/at most 128px/);
  });
});
