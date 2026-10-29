import { LudoClient } from '../src/providers/ludo.js';
import { OpenAIClient } from '../src/providers/openai.js';
import { ReplicateClient } from '../src/providers/replicate.js';
import { assembleGrid } from '../src/image/sheet.js';
import { blank, decode, encode } from '../src/image/raw.js';
import { figurePng, fillRect, walkFrames } from './helpers.js';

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

/**
 * Layers for a w×h mockup, like qwen-image-layered's: an opaque background,
 * then a layer with two separate crates, then a lamp whose flame floats a few
 * px above it (one object), then a layer with only a 1px speck.
 */
export async function fakeLayers(w: number, h: number): Promise<Buffer[]> {
  const bg = blank(w, h);
  fillRect(bg, 0, 0, w, h, [90, 140, 90]);
  const crates = blank(w, h);
  fillRect(crates, 4, h - 20, 12, 12, [150, 100, 50]);
  fillRect(crates, w - 20, h - 18, 14, 10, [140, 90, 40]);
  const lamp = blank(w, h);
  fillRect(lamp, Math.floor(w / 2) - 2, h - 30, 4, 20, [60, 60, 60]);
  fillRect(lamp, Math.floor(w / 2) - 2, h - 36, 4, 4, [250, 200, 60]); // flame, 2px gap
  const speck = blank(w, h);
  fillRect(speck, 1, 1, 1, 1, [255, 255, 255]);
  return Promise.all([bg, crates, lamp, speck].map(encode));
}

/**
 * A fake of Replicate's prediction API: a prediction starts, is processing on
 * its first poll and succeeds on the second, with outputs served from
 * https://replicate.delivery/. qwen-image-layered returns fakeLayers at the
 * input's size × layerScale; bria/remove-background returns a figure.
 */
export function fakeReplicate(opts: { layerScale?: number; fail?: boolean; dataRemoved?: boolean } = {}) {
  const predictions = new Map<string, { polls: number; model: string; input: Record<string, unknown>; output: string[] }>();
  const files = new Map<string, Buffer>();
  const calls: Call[] = [];
  let n = 0;
  const serve = (name: string, buf: Buffer) => {
    files.set(name, buf);
    return `https://replicate.delivery/xezq/${name}`;
  };
  const prediction = (id: string, p: { model: string; input: Record<string, unknown> }, status: string, output: unknown = null, extra = {}) => ({
    id,
    model: p.model,
    version: 'hidden',
    input: { ...p.input, image: '<data url>' },
    logs: '',
    output,
    error: null,
    status,
    created_at: '2026-10-29T00:00:00Z',
    urls: { get: `https://api.replicate.com/v1/predictions/${id}`, cancel: `https://api.replicate.com/v1/predictions/${id}/cancel` },
    ...extra,
  });

  const fetchImpl = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, url, body, headers: init?.headers as Record<string, string> });
    if (url.startsWith('https://replicate.delivery/xezq/')) {
      const f = files.get(url.slice('https://replicate.delivery/xezq/'.length));
      return f ? new Response(new Uint8Array(f), { status: 200, headers: { 'content-type': 'image/png' } }) : new Response('gone', { status: 404 });
    }
    const path = url.replace(/^https:\/\/api\.replicate\.com\/v1/, '');
    const create = path.match(/^\/models\/([^/]+\/[^/]+)\/predictions$/);
    if (method === 'POST' && (create || path === '/predictions')) {
      const model = create ? create[1] : String(body.version);
      const id = `rep${++n}`;
      const img = await decode(Buffer.from(String(body.input.image).split(',')[1], 'base64'));
      let output: string[] = [];
      if (model === 'qwen/qwen-image-layered') {
        const k = opts.layerScale ?? 1;
        const layers = await fakeLayers(img.width * k, img.height * k);
        output = layers.slice(0, Number(body.input.num_layers ?? 4)).map((b, i) => serve(`${id}-${i}.png`, b));
      } else {
        output = [serve(`${id}-cut.png`, await figurePng({ size: img.width }))];
      }
      predictions.set(id, { polls: 0, model, input: body.input, output });
      return json(201, prediction(id, { model, input: body.input }, 'starting'));
    }
    const m = path.match(/^\/predictions\/([^/]+)(\/cancel)?$/);
    if (m) {
      const p = predictions.get(m[1]);
      if (!p) return json(404, { detail: 'Not found.' });
      if (m[2]) return json(200, prediction(m[1], p, 'canceled'));
      p.polls++;
      if (p.polls < 2) return json(200, prediction(m[1], p, 'processing'));
      if (opts.fail) return json(200, { ...prediction(m[1], p, 'failed'), error: 'CUDA out of memory' });
      if (opts.dataRemoved) return json(200, prediction(m[1], p, 'succeeded', null, { data_removed: true }));
      return json(200, prediction(m[1], p, 'succeeded', p.model === 'qwen/qwen-image-layered' ? p.output : p.output[0], { metrics: { predict_time: 4.2 } }));
    }
    return json(404, { detail: `no route ${method} ${path}` });
  }) as typeof fetch;

  return { client: new ReplicateClient({ apiKey: 'test-replicate', fetch: fetchImpl, pollInterval: 1, retryDelays: [1, 1] }), calls, fetchImpl };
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
