import sharp from 'sharp';
import { LudoClient } from '../src/providers/ludo.js';
import { PixelLabClient } from '../src/providers/pixellab.js';
import { OpenAIClient } from '../src/providers/openai.js';
import { DEFAULT_DEPTH_MODEL, ReplicateClient } from '../src/providers/replicate.js';
import { assembleGrid } from '../src/image/sheet.js';
import { alphaBBox, blank, decode, encode } from '../src/image/raw.js';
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
    /** transfer motion returns a black figure */
    blackMotion?: boolean;
    /** the first N job status requests get HTTP 429 with this retry_after (seconds) */
    rateLimit?: { polls: number; retryAfter: number };
    /** animate requests after this many succeed fail with HTTP 500 */
    failAnimateAfter?: number;
    /** create3DModel jobs fail */
    failModel?: boolean;
    /** the view the model's front is in: S unless the model comes back turned */
    frontView?: string;
    /** figure height in the stills, by view (default 64) */
    stillHeights?: Record<string, number>;
    /** previews fail with this HTTP status */
    failPreview?: number;
    /** rigModel (and create3DModel with rig: true) returns this GLB; animate3DModel(Preset) these clips */
    rigGlb?: Buffer;
    /** create3DModel returns this GLB */
    modelGlb?: Buffer;
    clipGlbs?: Buffer[];
    /** the first N transfer-motion results end on a frame far from their first: a loop that jumps at its seam */
    seamJumps?: number;
  } = {}
) {
  let rateLimited = 0;
  let animated = 0;
  let transfers = 0;
  const jobs = new Map<string, { polls: number; result: unknown; credits: number; task: string; fail?: boolean }>();
  const files = new Map<string, Buffer>();
  const calls: Call[] = [];
  let n = 0;
  const size = opts.imageSize ?? 256;

  const serve = (name: string, buf: Buffer) => {
    files.set(name, buf);
    return `https://cdn.test/${name}`;
  };
  const queue = (task: string, result: unknown, credits = opts.creditsPerCall ?? 2, fail = false) => {
    const id = `ludo-job-${++n}`;
    jobs.set(id, { polls: 0, result, credits, task, fail });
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
    if (path === '/assets/sprite/pose') {
      // the documented result: one entry a variation, each with a motion prompt suggested for it
      const results = [];
      for (let i = 0; i < (body.n ?? 1); i++) {
        results.push({ url: serve(`pose-${n}-${i}.png`, await figurePng({ size: 64, canvas: size, colour: [200, 40 * i, 60] })), pose: body.pose, description: body.description ?? '', motion_prompt: `from ${body.pose}, swing the sword down` });
      }
      return queue('generatePose', results, 0.5 * (body.n ?? 1));
    }
    if (path === '/assets/image/remove-background') {
      return queue('removeBackground', { url: serve(`bg-${n}.png`, await figurePng({ size: 32 })) });
    }
    if (path === '/assets/sprite/rotate') {
      return queue('rotateSprite', [
        { url: serve(`rot-${n}.png`, await figurePng({ size: 64, canvas: size, facing: body.camera_rotation < 0 ? 'left' : 'right' })), camera_rotation: body.camera_rotation },
      ]);
    }
    if (path === '/assets/3d-model/rig') {
      return queue('rigModel', { model_url: serve(`rigged-${n}.glb`, opts.rigGlb ?? Buffer.from('glTF fake rig')), rigged: true }, 1);
    }
    if (path === '/assets/3d-model/animate' || path === '/assets/3d-model/animate-preset') {
      const clips = path.endsWith('preset') ? (opts.clipGlbs ?? []).slice(0, 1) : (opts.clipGlbs ?? []).slice(0, body.num_variants ?? 4);
      const animations = clips.map((g, i) => ({ clip_name: `clip-${i}`, glb_url: serve(`clip-${n}-${i}.glb`, g), preview_url: serve(`clip-${n}-${i}.mp4`, Buffer.from('mp4')), preset_id: body.preset_id }));
      return queue(path.endsWith('preset') ? 'animate3DModelPreset' : 'animate3DModel', { animations }, 1);
    }
    if (path === '/assets/3d-model/image') {
      return queue('create3DModelImage', { url: serve(`ready-${n}.png`, await figurePng({ size: 64, canvas: size })) }, 0.5);
    }
    if (path === '/assets/3d-model') {
      if (body.model === 'hero' && body.back_image) return json(400, { message: 'hero takes the front image only' });
      // rig: true (Phase 14) comes back rigged, for a credit more
      const glb = body.rig ? (opts.rigGlb ?? Buffer.from('glTF fake rig')) : (opts.modelGlb ?? Buffer.from('glTF fake model'));
      return queue(
        'create3DModel',
        { model_url: serve(`model-${n}.glb`, glb), snapshots: [serve(`shot-${n}.png`, await figurePng({ size: 64, canvas: size }))], ...(body.rig ? { rigged: true } : {}) },
        (body.model === 'hero' ? 15 : 4) + (body.rig ? 1 : 0),
        opts.failModel
      );
    }
    if (path === '/assets/sprite/directional-stills') {
      const images = [];
      for (const direction of body.directions) {
        const figure = await figurePng({ size: opts.stillHeights?.[direction] ?? 64, canvas: 640 });
        images.push({ direction, url: serve(`still-${n}-${direction}.png`, figure), width: 640, height: 640, render_3d: { style_id: body.style_id ?? 'render_3d', direction } });
      }
      return queue('createDirectionalStills', { images }, 0.5 * body.directions.length);
    }
    if (path === '/assets/sprite/directional-preview') {
      if (opts.failPreview) return json(opts.failPreview, { message: 'preview unavailable' });
      const previews = [];
      for (const direction of body.directions) {
        // the view holding the model's front looks like the picture it was made from; the others don't
        const front = direction === (opts.frontView ?? 'S');
        const figure = await figurePng({ size: 64, canvas: 256, colour: front ? [0, 120, 200] : [200, 60, 20], facing: front ? undefined : 'left' });
        previews.push({ direction, frame_urls: [serve(`preview-${n++}.png`, figure)], width: 256, height: 256, num_frames: 1 });
      }
      return json(200, { previews });
    }
    if (path === '/assets/sprite/directional-styles') {
      return json(200, { styles: [{ id: 'painted', label: 'Hand-painted', family: 'illustrated', pixel: false, version: 1 }, { id: 'render_3d', label: '3D render', pixel: false, version: 1 }, { id: 'plain_3d', label: 'Plain 3D', pixel: false, version: 1 }, { id: 'pixel_art', label: 'Pixel art', family: 'pixel', pixel: true, version: 1 }], perspectives: ['horizon', 'low', 'isometric', 'high', 'top'] });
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
    // Phase 21: a sheet Ludo made, changed (edit, adjust: free, rotate-spritesheet), as the live endpoints answer
    if (path === '/assets/sprite/edit' || path === '/assets/sprite/adjust' || path === '/assets/sprite/rotate-spritesheet') {
      if (!String(body.spritesheet_url ?? '').startsWith('https://cdn.test/')) return json(400, { message: 'spritesheet_url: External URLs are not accepted' });
      if (path.endsWith('edit') && body.edit_mode === 'prompt' && !body.prompt) return json(400, { message: 'prompt is required for edit_mode "prompt"' });
      const count = body.frames ?? opts.frames ?? 6;
      const frames = await walkFrames(count, 32);
      const cols = Math.ceil(Math.sqrt(count));
      const rows: (Buffer | null)[][] = [];
      for (let r = 0; r < Math.ceil(count / cols); r++) rows.push(frames.slice(r * cols, r * cols + cols));
      const sheet = await assembleGrid(rows, { width: 32, height: 32 });
      const task = path.endsWith('adjust') ? 'adjustSpritesheet' : path.endsWith('edit') ? 'editSpritesheet' : 'rotateSpritesheet';
      return queue(task, { spritesheet_url: serve(`sheet-${n}.png`, sheet.png), num_frames: count, num_cols: cols, num_rows: rows.length, duration: 2.2, loop: true, bad_loop: false }, task === 'adjustSpritesheet' ? 0 : task === 'rotateSpritesheet' ? 9 : 2.2);
    }
    if (path === '/assets/image/upscale') {
      const src = Buffer.from(String(body.image).split(',')[1], 'base64');
      const meta = await sharp(src).metadata();
      const big = await sharp(src).resize(meta.width! * 4, meta.height! * 4, { kernel: 'nearest' }).png().toBuffer();
      return queue('upscaleImage', { url: serve(`up-${n}.png`, big) }, 0.5);
    }
    if (path === '/assets/sprite/directional') {
      if (!body.preset_id && !body.animation_url && !body.model_animation) return json(400, { message: 'an animation is needed' });
      const sheets = [];
      for (const direction of body.directions) {
        const count = body.num_frames ?? 36;
        const frames = await walkFrames(count, 32);
        const cols = Math.ceil(Math.sqrt(count));
        const rows: (Buffer | null)[][] = [];
        for (let r = 0; r < Math.ceil(count / cols); r++) rows.push(frames.slice(r * cols, r * cols + cols));
        const sheet = await assembleGrid(rows, { width: 32, height: 32 });
        sheets.push({ direction, spritesheet_url: serve(`dsheet-${n}-${direction}.png`, sheet.png), num_frames: count, num_cols: cols, num_rows: rows.length, fps: 10, loop: true, render_3d: { style_id: body.style_id, direction } });
      }
      return queue('createDirectionalSprites', { sheets }, body.directions.length);
    }
    if (path === '/assets/sprite/animation-presets') {
      return json(200, {
        animations: [
          { id: 'walk_forward', name: 'Walk Forward (Standard)', category: 'Movement: Walking', description: 'A plain walk.', duration: 2.5, preview_url: 'https://x/p.mp4' },
          { id: 'walk_heavy', name: 'Walk Forward (Heavy)', category: 'Movement: Walking', description: 'A heavy tread.', duration: 3 },
          { id: 'idle_neutral', name: 'Neutral Idle', category: 'Poses: Idles & Fidgets', duration: 3 },
        ],
        perspectives: [{ id: 'low', name: 'Hero' }],
        directions: ['S', 'W'],
      });
    }
    if (path === '/assets/sprite/transfer-motion') {
      if (body?.video === undefined && !body?.preset_id) return json(400, { message: 'video or preset_id required' });
      const count = opts.frames ?? 6;
      const jumps = transfers++ < (opts.seamJumps ?? 0);
      // what the real endpoint does: frames bigger than any canvas, the figure small in each, in the same place
      const cell = 128;
      const frames: Buffer[] = [];
      for (let i = 0; i < count; i++) {
        const img = blank(cell, cell);
        const bob = i % 2 ? 0 : 4;
        const shade = opts.blackMotion ? 2 : 120;
        // drifting a little every frame, so the jump is all at the seam
        const shift = jumps ? i * 5 : 0;
        for (let y = 40 + bob; y < 100 + bob; y++) for (let x = 54 + shift; x < 74 + shift; x++) img.data.set([shade, shade / 2, shade / 2, 255], (y * cell + x) * 4);
        frames.push(await encode(img));
      }
      const cols = Math.ceil(Math.sqrt(count));
      const rows: (Buffer | null)[][] = [];
      for (let r = 0; r < Math.ceil(count / cols); r++) rows.push(frames.slice(r * cols, r * cols + cols));
      const sheet = await assembleGrid(rows, { width: cell, height: cell });
      return queue('transferMotion', { spritesheet_url: serve(`sheet-${n}.png`, sheet.png), num_frames: count, num_cols: cols, num_rows: rows.length, duration: 1.2, bad_loop: true }, 5);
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
      if (job.polls >= 2 && job.fail) return json(200, { id: m[1], task_type: job.task, status: 'failed', created_at: 0, credits_charged: 0, error: { status: 500, message: 'could not build the model' } });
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

const DEPTH_VERSION = DEFAULT_DEPTH_MODEL.split(':')[1];

/**
 * A fake of Replicate's prediction API: a prediction starts, is processing on
 * its first poll and succeeds on the second, with outputs served from
 * https://replicate.delivery/. qwen-image-layered returns fakeLayers at the
 * input's size × layerScale; bria/remove-background returns a figure.
 */
export function fakeReplicate(opts: { layerScale?: number; layers?: (w: number, h: number) => Promise<Buffer[]>; fail?: boolean; dataRemoved?: boolean } = {}) {
  const predictions = new Map<string, { polls: number; model: string; input: Record<string, unknown>; output: string[] | { color_depth: string; grey_depth: string } }>();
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
      let output: string[] | { color_depth: string; grey_depth: string } = [];
      if (model === DEPTH_VERSION) {
        const size = 64;
        const grey = blank(size, size);
        for (let i = 0; i < size * size; i++) {
          const v = Math.round(255 * (1 - Math.min(1, Math.hypot((i % size) - size / 2, Math.floor(i / size) - size / 2) / (size / 2))));
          grey.data.set([v, v, v, 255], i * 4);
        }
        output = { color_depth: serve(`${id}-colour.png`, await figurePng({ size: 8 })), grey_depth: serve(`${id}-grey.png`, await encode(grey)) };
      } else if (model.startsWith('qwen/qwen-image-edit')) {
        // Qwen draws opaque: the figure on the white it was asked for, at the first image's size
        const first = await decode(Buffer.from(String(body.input.image[0]).split(',')[1], 'base64'));
        const fig = await figurePng({ size: Math.round(first.height * 0.6), canvas: first.width });
        output = [serve(`${id}-edit.png`, await sharp(fig).resize(first.width, first.height, { fit: 'contain', background: '#ffffff' }).flatten({ background: '#ffffff' }).png().toBuffer())];
      } else if (model === 'qwen/qwen-image-layered') {
        const k = opts.layerScale ?? 1;
        const layers = await (opts.layers ?? fakeLayers)(img.width * k, img.height * k);
        output = layers.slice(0, Number(body.input.num_layers ?? 4)).map((b, i) => serve(`${id}-${i}.png`, b));
      } else {
        output = [serve(`${id}-cut.png`, await figurePng({ size: img.width }))];
      }
      // the real API names the model here even for a run by version
      const name = model === DEPTH_VERSION ? DEFAULT_DEPTH_MODEL.split(':')[0] : model;
      predictions.set(id, { polls: 0, model: name, input: body.input, output });
      return json(201, prediction(id, { model: name, input: body.input }, 'starting'));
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
      const finished = p.model === 'qwen/qwen-image-layered' || !Array.isArray(p.output) ? p.output : p.output[0];
      return json(200, prediction(m[1], p, 'succeeded', finished, { metrics: { predict_time: 4.2 } }));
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

const JOINT_HEIGHTS: Record<string, [number, number]> = {
  NOSE: [0, 0.1],
  NECK: [0, 0.19],
  'LEFT SHOULDER': [0.3, 0.22],
  'LEFT ELBOW': [0.32, 0.37],
  'LEFT ARM': [0.32, 0.5],
  'RIGHT SHOULDER': [-0.3, 0.22],
  'RIGHT ELBOW': [-0.32, 0.37],
  'RIGHT ARM': [-0.32, 0.5],
  'LEFT HIP': [0.18, 0.52],
  'LEFT KNEE': [0.18, 0.75],
  'LEFT LEG': [0.18, 0.98],
  'RIGHT HIP': [-0.18, 0.52],
  'RIGHT KNEE': [-0.18, 0.75],
  'RIGHT LEG': [-0.18, 0.98],
  'LEFT EYE': [0.1, 0.08],
  'RIGHT EYE': [-0.1, 0.08],
  'LEFT EAR': [0.2, 0.09],
  'RIGHT EAR': [-0.2, 0.09],
};

/**
 * A fake of PixelLab's skeleton endpoints, built from their OpenAPI spec.
 * /estimate-skeleton answers at once with fractions of the image sent, and joints
 * placed in the sprite's bounds. /animate-with-skeleton-v3 starts a background job
 * returning one frame per skeleton, the size of first_frame, in the shape seen live
 * on 1 Nov 2026; like the live API on the free tier, only `slots` jobs may run at a
 * time and the rest get a 429.
 * `hide` leaves joints out of the estimate, `drawn` makes the frames.
 */
export function fakePixelLabSkeleton(
  opts: {
    slots?: number;
    donePolls?: number;
    /** joints the estimate doesn't find */
    hide?: string[];
    /** refuse requests for these directions */
    reject?: string[];
    /** which /estimate-skeleton calls (1-based) get the HTTP 500 seen live when PixelLab's GPU worker faults */
    failEstimates?: number[];
    drawn?: (i: number, frames: number, size: { width: number; height: number }) => Promise<Buffer>;
    pollInterval?: number;
  } = {}
) {
  const calls: Call[] = [];
  const jobs = new Map<string, { polls: number; result: unknown; usage: unknown }>();
  const donePolls = opts.donePolls ?? 2;
  const slots = opts.slots ?? 1;
  let n = 0;
  let estimates = 0;
  const running = () => [...jobs.values()].filter(j => j.polls < donePolls).length;
  const image = (b: Buffer) => ({ type: 'base64', base64: b.toString('base64'), format: 'png' });

  const fetchImpl = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, url, body });
    if (url.endsWith('/estimate-skeleton')) {
      if (opts.failEstimates?.includes(++estimates)) return json(500, { detail: '!handles_.at(i) INTERNAL ASSERT FAILED, please report a bug to PyTorch.' });
      const img = await decode(Buffer.from(body.image.base64, 'base64'));
      const box = alphaBBox(img);
      if (!box) return json(422, { detail: 'fully transparent' });
      const height = box.bottom - box.top + 1;
      const centre = (box.left + box.right + 1) / 2;
      const keypoints = Object.entries(JOINT_HEIGHTS)
        .filter(([label]) => !opts.hide?.includes(label))
        .map(([label, [side, share]], i) => ({
          label,
          x: (centre + side * (box.right - box.left + 1)) / img.width,
          y: (box.top + share * height) / img.height,
          // seen live: not always whole numbers, though the v3 endpoint wants integers
          z_index: (i % 3) - 0.5,
        }));
      return json(200, { keypoints, usage: { type: 'generations', usd: null, generations: 0.1 } });
    }
    if (url.endsWith('/animate-with-skeleton-v3')) {
      if (opts.reject?.includes(body.direction)) return json(422, { detail: 'bad direction' });
      if (running() >= slots) return json(429, { detail: 'Too many concurrent background jobs' });
      const size = await decode(Buffer.from(body.first_frame.base64, 'base64'));
      const count = body.keypoints.length;
      const frames: Buffer[] = [];
      for (let i = 0; i < count; i++) {
        frames.push(opts.drawn ? await opts.drawn(i, count, size) : await figurePng({ size: size.width, canvas: size.width, phase: (i / count) * Math.PI * 2 }));
      }
      const id = `skel-${++n}`;
      const generations = count > 8 ? 4 : count > 3 ? 3 : 2;
      // the live shape: images carry their size, and `status` in here stays "initializing" even when the job is done
      const sized = frames.map(f => ({ ...image(f), width: size.width, height: size.height }));
      jobs.set(id, {
        polls: 0,
        usage: { type: 'generations', usd: 0, generations },
        result: { seed: 1, type: 'done', action: 'finalizing', images: sized, status: 'initializing', progress: 1, flow_kind: 'animation', billing_usage: { usd: 0, type: 'generations', generations } },
      });
      // the cost isn't known yet: it arrives on the finished job
      return json(200, { usage: null, background_job_id: id, status: 'processing' });
    }
    if (url.endsWith('/interpolation-v2')) {
      // the in-betweens only: 14 for keyframes up to 64 px, 2 above, at the larger keyframe's size per axis
      const a = body.start_image.size;
      const b = body.end_image.size;
      const size = { width: Math.max(a.width, b.width), height: Math.max(a.height, b.height) };
      const count = Math.max(size.width, size.height) <= 64 ? 14 : 2;
      const frames: Buffer[] = [];
      for (let i = 0; i < count; i++) frames.push(await figurePng({ size: size.width, canvas: size.width, phase: ((i + 1) / (count + 1)) * Math.PI }));
      const id = `interp-${++n}`;
      jobs.set(id, { polls: 0, usage: { type: 'usd', usd: 0.08 }, result: { images: frames.map(f => ({ ...image(f), ...size })) } });
      return json(202, { usage: null, background_job_id: id, status: 'processing' });
    }
    const m = url.match(/\/background-jobs\/(.+)$/);
    if (m) {
      const job = jobs.get(m[1]);
      if (!job) return json(404, { detail: 'not found' });
      job.polls++;
      return json(200, job.polls < donePolls ? { id: m[1], status: 'processing' } : { id: m[1], status: 'completed', usage: job.usage, last_response: job.result });
    }
    return json(404, { detail: `no route ${method} ${url}` });
  }) as typeof fetch;

  const client = new PixelLabClient({ apiKey: 'test', fetch: fetchImpl, pollInterval: opts.pollInterval ?? 1 });
  return { client, calls, fetchImpl };
}

/** A scripted reply from the fake Messages API: its content blocks and why it stopped */
export type FakeTurn = {
  content: ({ type: 'text'; text: string } | { type: 'thinking'; thinking: string } | { type: 'tool_use'; id?: string; name: string; input: Record<string, unknown> })[];
  stop_reason?: 'end_turn' | 'tool_use' | 'max_tokens' | 'refusal';
  usage?: { input_tokens: number; output_tokens: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number };
};

/**
 * The Anthropic Messages API, streaming, as the SDK reads it (server-sent
 * events: message_start, content blocks with their deltas, message_delta,
 * message_stop). Each request takes the next scripted turn, or a function of
 * the request; the requests are kept to check.
 */
export function fakeAnthropic(script: (FakeTurn | ((body: any) => FakeTurn))[]) {
  const requests: any[] = [];
  let n = 0;
  const fetchImpl = (async (input: string | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? '{}'));
    requests.push({ url: String(input), headers: init?.headers, body });
    const next = script[Math.min(requests.length - 1, script.length - 1)];
    const turn = typeof next === 'function' ? next(body) : next;
    const usage = turn.usage ?? { input_tokens: 1000, output_tokens: 200 };
    const events: [string, unknown][] = [
      ['message_start', { type: 'message_start', message: { id: `msg_${++n}`, type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: { ...usage, output_tokens: 1 } } }],
    ];
    turn.content.forEach((b, index) => {
      if (b.type === 'text') {
        events.push(['content_block_start', { type: 'content_block_start', index, content_block: { type: 'text', text: '' } }]);
        events.push(['content_block_delta', { type: 'content_block_delta', index, delta: { type: 'text_delta', text: b.text } }]);
      } else if (b.type === 'thinking') {
        events.push(['content_block_start', { type: 'content_block_start', index, content_block: { type: 'thinking', thinking: '', signature: '' } }]);
        events.push(['content_block_delta', { type: 'content_block_delta', index, delta: { type: 'thinking_delta', thinking: b.thinking } }]);
        events.push(['content_block_delta', { type: 'content_block_delta', index, delta: { type: 'signature_delta', signature: 'sig' } }]);
      } else {
        events.push(['content_block_start', { type: 'content_block_start', index, content_block: { type: 'tool_use', id: b.id ?? `toolu_${n}_${index}`, name: b.name, input: {} } }]);
        events.push(['content_block_delta', { type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(b.input) } }]);
      }
      events.push(['content_block_stop', { type: 'content_block_stop', index }]);
    });
    const stop = turn.stop_reason ?? (turn.content.some(b => b.type === 'tool_use') ? 'tool_use' : 'end_turn');
    events.push(['message_delta', { type: 'message_delta', delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: usage.output_tokens } }]);
    events.push(['message_stop', { type: 'message_stop' }]);
    const sse = events.map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`).join('');
    return new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream', 'request-id': `req_${n}` } });
  }) as typeof fetch;
  return { fetchImpl, requests };
}
