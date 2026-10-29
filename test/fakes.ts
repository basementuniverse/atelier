import { LudoClient } from '../src/providers/ludo.js';
import { OpenAIClient } from '../src/providers/openai.js';
import { assembleGrid } from '../src/image/sheet.js';
import { figurePng, walkFrames } from './helpers.js';

const json = (status: number, v: unknown) =>
  new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } });

export type Call = { method: string; url: string; body?: any; form?: FormData; headers?: Record<string, string> };

/**
 * A fake of the Ludo API: every generation returns a queued PublicJob that
 * succeeds on its second poll; images are served from https://cdn.test/.
 */
export function fakeLudo(
  opts: {
    imageSize?: number;
    frames?: number;
    creditsPerCall?: number;
    /** the first N job status requests get HTTP 429 with this retry_after (seconds) */
    rateLimit?: { polls: number; retryAfter: number };
    /** animate requests after this many succeed fail with HTTP 500 */
    failAnimateAfter?: number;
  } = {}
) {
  let rateLimited = 0;
  let animated = 0;
  const jobs = new Map<string, { polls: number; result: unknown; credits: number; task: string }>();
  const files = new Map<string, Buffer>();
  const calls: Call[] = [];
  let n = 0;
  const size = opts.imageSize ?? 256;

  const serve = (name: string, buf: Buffer) => {
    files.set(name, buf);
    return `https://cdn.test/${name}`;
  };
  const queue = (task: string, result: unknown, credits = opts.creditsPerCall ?? 2) => {
    const id = `ludo-job-${++n}`;
    jobs.set(id, { polls: 0, result, credits, task });
    return json(202, { id, task_type: task, status: 'queued', created_at: Date.now(), credits_charged: credits });
  };

  const fetchImpl = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, url, body, headers: init?.headers as Record<string, string> });
    if (url.startsWith('https://cdn.test/')) {
      const f = files.get(url.slice('https://cdn.test/'.length));
      return f ? new Response(new Uint8Array(f), { status: 200, headers: { 'content-type': 'image/png' } }) : new Response('nope', { status: 404 });
    }
    const path = url.replace(/^https:\/\/api\.ludo\.ai\/api/, '');
    if (path === '/assets/image' || path === '/assets/image/style' || path === '/assets/image/edit') {
      const results = [];
      for (let i = 0; i < (body.n ?? 1); i++) {
        results.push({ url: serve(`img-${n}-${i}.png`, await figurePng({ size: 64, canvas: size, colour: [40 * i, 120, 200] })) });
      }
      return queue(path === '/assets/image' ? 'createImage' : 'editImage', results);
    }
    if (path === '/assets/image/remove-background') {
      return queue('removeBackground', { url: serve(`bg-${n}.png`, await figurePng({ size: 32 })) });
    }
    if (path === '/assets/sprite/rotate') {
      return queue('rotateSprite', [
        { url: serve(`rot-${n}.png`, await figurePng({ size: 64, canvas: size, facing: body.camera_rotation > 0 ? 'left' : 'right' })), camera_rotation: body.camera_rotation },
      ]);
    }
    if (path === '/assets/sprite/animate' || path === '/assets/sprite/animate-keyframes') {
      if (opts.failAnimateAfter !== undefined && animated >= opts.failAnimateAfter) return json(500, { message: 'internal error' });
      animated++;
      const count = opts.frames ?? 6;
      const frames = await walkFrames(count, 32);
      const cols = Math.ceil(Math.sqrt(count));
      const rows: (Buffer | null)[][] = [];
      for (let r = 0; r < Math.ceil(count / cols); r++) rows.push(frames.slice(r * cols, r * cols + cols));
      const sheet = await assembleGrid(rows, { width: 32, height: 32 });
      return queue(path.endsWith('keyframes') ? 'animateSpriteKeyframes' : 'animateSprite', {
        spritesheet_url: serve(`sheet-${n}.png`, sheet.png),
        num_frames: count,
        num_cols: cols,
        num_rows: rows.length,
      }, 9);
    }
    const m = path.match(/^\/assets\/jobs\/([^?]+)/);
    if (m) {
      if (method === 'GET' && opts.rateLimit && rateLimited < opts.rateLimit.polls) {
        rateLimited++;
        return json(429, { message: 'Rate limit reached', code: 'RATE_LIMITED', retry_after: opts.rateLimit.retryAfter });
      }
      const job = jobs.get(m[1]);
      if (!job) return json(404, { message: 'not found' });
      if (method === 'DELETE') return json(200, { id: m[1], status: 'canceled', task_type: job.task, created_at: 0 });
      job.polls++;
      return json(
        200,
        job.polls < 2
          ? { id: m[1], task_type: job.task, status: 'running', created_at: 0, credits_charged: job.credits, poll_after_ms: 1 }
          : { id: m[1], task_type: job.task, status: 'succeeded', created_at: 0, credits_charged: job.credits, result: job.result }
      );
    }
    if (path === '/assets/account') return json(200, { credits: { available: 100 }, plan: { name: 'Pro', api_access: true } });
    return json(404, { message: `no route ${method} ${path}` });
  }) as typeof fetch;

  return { client: new LudoClient({ apiKey: 'test-ludo', fetch: fetchImpl, pollInterval: 1, retryDelays: [1, 1] }), calls, fetchImpl };
}

/** A fake of the OpenAI Images API: synchronous, returns b64 PNGs and token usage. */
export function fakeOpenAI(opts: { imageSize?: number } = {}) {
  const calls: Call[] = [];
  const size = opts.imageSize ?? 1024;
  const fetchImpl = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const isForm = init?.body instanceof FormData;
    const call: Call = { method: init?.method ?? 'GET', url, headers: init?.headers as Record<string, string> };
    if (isForm) call.form = init!.body as FormData;
    else if (init?.body) call.body = JSON.parse(String(init.body));
    calls.push(call);
    const n = Number(isForm ? (init!.body as FormData).get('n') : call.body?.n ?? 1);
    const data = [];
    for (let i = 0; i < n; i++) data.push({ b64_json: (await figurePng({ size: 256, canvas: size })).toString('base64') });
    return json(200, {
      created: 1,
      data,
      usage: { input_tokens: 100, input_tokens_details: { text_tokens: 100, image_tokens: 0 }, output_tokens: 4000, total_tokens: 4100 },
    });
  }) as typeof fetch;
  return { client: new OpenAIClient({ apiKey: 'test-openai', fetch: fetchImpl }), calls };
}

/** What undici throws when a request gets no response: TypeError('fetch failed') with the cause's code */
export function networkError(code: string): TypeError {
  return Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error(`${code} (test)`), { code }) });
}

/** Wrap a fake fetch so matching requests fail at the network level */
export function flaky(fetchImpl: typeof fetch, fail: (url: string, method: string) => string | undefined): typeof fetch {
  return (async (input: string | URL, init?: RequestInit) => {
    const code = fail(String(input), init?.method ?? 'GET');
    if (code) throw networkError(code);
    return fetchImpl(input, init);
  }) as typeof fetch;
}
