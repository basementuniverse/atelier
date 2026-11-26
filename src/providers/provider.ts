import { log, type ProviderName } from '../core/env.js';
import type { Usage } from '../core/costs.js';

/**
 * The common surface every image provider implements. Provider-specific flows
 * (PixelLab characters with ids and per-direction animation jobs) stay on the
 * concrete client; everything else goes through these methods so ops can route
 * by capability and the style guide's `render`.
 */

export type Capability =
  | 'image'
  | 'edit'
  | 'remove-background'
  | 'rotate'
  /** a persistent multi-direction character (PixelLab) */
  | 'character'
  /** animate a PixelLab character by id */
  | 'animate-character'
  /** animate from a still image (Ludo) */
  | 'animate-image'
  | 'animate-keyframes'
  /** put a named motion or a video's motion on a still (Ludo) */
  | 'transfer-motion'
  /** split an image into RGBA layers (Replicate qwen-image-layered) */
  | 'layers'
  /** a connected set of tiles (PixelLab Wang tilesets) */
  | 'tileset'
  /** read a character's joints from an image, and draw frames that follow posed joints (PixelLab) */
  | 'skeleton'
  /** build a 3D model from an image and render it from every direction (Ludo Directional Sprites) */
  | 'proxy'
  /** how far each pixel is from the camera, as a grey image, light = near (Replicate depth-anything-v2) */
  | 'depth'
  /** an image → a 3D model, as a GLB (fal: TRELLIS.2, Hunyuan3D, SAM 3D; Ludo: prop, hero) */
  | 'model'
  /** a 3D model → the same model with a skeleton and skin weights (Ludo; Meshy through fal) */
  | 'rig'
  /** motion clips for a rigged model: presets or a prompt (Ludo) */
  | 'animate-model'
  /** a picture → pixel art at a smaller size (PixelLab /image-to-pixelart) */
  | 'pixelart'
  | 'balance';

export type JobState = {
  id: string;
  status: 'pending' | 'completed' | 'failed';
  raw: unknown;
  usage?: Usage;
  error?: string;
};

/** A request as sent, the response, and any background jobs to wait for. */
export type Submitted = {
  endpoint: string;
  body: unknown;
  response: unknown;
  /** empty when the response already holds the result */
  jobs: { jobId: string; direction?: string }[];
  usage?: Usage;
  /** problems that didn't stop the submission (e.g. later requests of a batch failed) */
  warnings?: string[];
};

/** One image from a result, with the provider direction and sheet grid when known */
export type ResultImage = {
  png: Buffer;
  direction?: string;
  /** set when the image is a sprite sheet: frames run left-to-right, top-to-bottom */
  sheet?: { columns: number; rows: number; count: number };
};

export type ImageSize = { width: number; height: number };

export type ImageRequest = {
  prompt: string;
  /** the size we want at the end; providers that can't hit it exactly get the nearest size */
  size: ImageSize;
  n?: number;
  seed?: number;
  transparent?: boolean;
  /** what the image is for, used by providers that take an image type */
  kind?: 'sprite' | 'icon' | 'ui' | 'background' | 'texture' | 'tile' | 'portrait' | 'generic';
  /** provider direction the subject faces (e.g. 'south') */
  direction?: string;
  /** images whose art style to match, not their content (the style guide's references) */
  styleImages?: Buffer[];
  /** images of the subject to draw (a concept, an earlier design) */
  references?: Buffer[];
  /** #rrggbb colours the result should use */
  palette?: string[];
};

export type EditRequest = {
  image: Buffer;
  size: ImageSize;
  prompt: string;
  /** white = area to change, black = keep (same size as image) */
  mask?: Buffer;
  reference?: Buffer;
  n?: number;
  seed?: number;
  transparent?: boolean;
};

export type PixelArtRequest = {
  image: Buffer;
  /** the pixel art's size, px (PixelLab: 16–512; about a quarter of the image's suits it best) */
  size: ImageSize;
  seed?: number;
};

export type RemoveBackgroundRequest = { image: Buffer; size: ImageSize; hint?: string };

export type LayersRequest = {
  image: Buffer;
  /** how many layers to ask for (2–8) */
  layers: number;
  /** what the image shows (default: the model captions it) */
  description?: string;
  seed?: number;
};

export type DepthRequest = { image: Buffer };

export type ModelRequest = {
  /** the front view, background removed */
  image: Buffer;
  /** the same subject from behind (Ludo prop; fal's multi-view models) */
  backImage?: Buffer;
  /** the subject's left side (seen facing w) and right side (facing e): fal's multi-view models */
  leftImage?: Buffer;
  rightImage?: Buffer;
  /** the provider's model name (fal: trellis-2, hunyuan3d, sam3d, tripo; Ludo: prop, hero) */
  model?: string;
  /** Ludo: rig it as it's made (create3DModel { rig: true }, 1 credit more) */
  rig?: boolean;
  /** white = the object, for models that segment (SAM 3D) */
  mask?: Buffer;
  /** several objects at once (SAM 3D, Phase 17's scene blockout): one mask each */
  masks?: Buffer[];
  /** what the object is, for models that segment by words */
  prompt?: string;
  seed?: number;
};

/** A finished model: the GLB, where it came from, and any pose the provider gave */
export type ModelResult = {
  glb: Buffer;
  url?: string;
  pose?: Record<string, unknown>;
  /** the GLB came back rigged (Ludo's rig: true) */
  rigged?: boolean;
  /** several objects (SAM 3D with several masks): each one's GLB and pose, in mask order; glb is them all together */
  parts?: { glb: Buffer; url?: string; pose?: Record<string, unknown> }[];
};

export type RotateRequest = {
  image: Buffer;
  size: ImageSize;
  description?: string;
  /** provider direction names wanted (the source faces `from`) */
  directions: string[];
  from: string;
};

export type AnimateImageRequest = {
  image: Buffer;
  size: ImageSize;
  prompt?: string;
  /** most frames wanted; the provider may return fewer */
  frames?: number;
  loop?: boolean;
  middleImage?: Buffer;
  finalImage?: Buffer;
  pixel?: boolean;
};

export type TransferMotionRequest = {
  image: Buffer;
  /** a named motion, with the way the clip faces and the camera it's seen from */
  preset?: string;
  direction?: string;
  perspective?: string;
  /** or the URL of a clip to copy, up to about 4 s */
  video?: string;
  /** most frames wanted; the provider may return fewer */
  frames?: number;
  /** seconds */
  duration?: number;
  loop?: boolean;
  pixel?: boolean;
  prompt?: string;
  model?: string;
};

export type MotionPreset = { id: string; name: string; category: string; description?: string; duration: number; previewUrl?: string };

/** One quantity left on an account, e.g. generations or credits */
export type BalanceMeter = {
  unit: 'usd' | 'credits' | 'generations';
  remaining: number;
  /** what remaining is out of (plan allowance plus extras), when known */
  total?: number;
  /** ISO time the allowance renews */
  resetsAt?: string;
  /** set when the figure is Atelier's estimate rather than the provider's: how it was worked out */
  estimate?: string;
};

/** A provider's balance in one shape, with the provider's own response kept as raw */
export type Balance = {
  provider: ProviderName;
  plan?: string;
  meters: BalanceMeter[];
  note?: string;
  /** where to top up or see usage */
  url?: string;
  raw: unknown;
};

export interface Provider {
  readonly name: ProviderName;
  readonly capabilities: readonly Capability[];
  balance(): Promise<Balance>;
  getJob(id: string): Promise<JobState>;
  waitForJobs(jobIds: string[], timeoutMs: number, onProgress?: (done: number, total: number) => void): Promise<PollResult>;
  cancelJob(id: string): Promise<void>;
  /** The result payload of a finished job */
  jobPayload(job: JobState): unknown;
  /** Images in a result payload (a finished job's payload, or a synchronous response) */
  resultImages(payload: unknown): Promise<ResultImage[]>;
  generateImage?(req: ImageRequest): Promise<Submitted>;
  editImage?(req: EditRequest): Promise<Submitted>;
  removeBackground?(req: RemoveBackgroundRequest): Promise<Submitted>;
  pixelArt?(req: PixelArtRequest): Promise<Submitted>;
  rotate?(req: RotateRequest): Promise<Submitted>;
  animateImage?(req: AnimateImageRequest): Promise<Submitted>;
  transferMotion?(req: TransferMotionRequest): Promise<Submitted>;
  /** the named motions transferMotion takes; free */
  motionPresets?(): Promise<MotionPreset[]>;
  /** the model a transferMotion request would use and the lengths (s) it takes, when the provider limits them */
  transferDurations?(req: Pick<TransferMotionRequest, 'model' | 'pixel' | 'video' | 'preset'>): { model: string; durations: number[] } | undefined;
  /** one result image per layer, in the model's own order, which isn't background first */
  decomposeLayers?(req: LayersRequest): Promise<Submitted>;
  estimateDepth?(req: DepthRequest): Promise<Submitted>;
  imageTo3d?(req: ModelRequest): Promise<Submitted>;
  /** the model in a finished job's payload (or a synchronous response) */
  resultModel?(payload: unknown): Promise<ModelResult>;
  /** the cost of imageTo3d before it's made, for the budget check */
  estimateModel?(model?: string, opts?: { rig?: boolean }): Usage | undefined;
}

export class ProviderError extends Error {
  /** How long the provider asked us to wait (Retry-After header or a retry_after field), if it said */
  readonly retryAfterMs?: number;

  constructor(
    readonly provider: string,
    readonly status: number,
    readonly body: string,
    readonly endpoint: string,
    hints: Record<number, string> = {},
    retryAfterHeader?: string | null
  ) {
    const detail = body.length > 800 ? body.slice(0, 800) + '…' : body;
    super(`${provider} ${endpoint} → HTTP ${status}${hints[status] ? ` (${hints[status]})` : ''}: ${detail}`);
    this.retryAfterMs = parseRetryAfter(retryAfterHeader, body);
  }
}

function parseRetryAfter(header: string | null | undefined, body: string): number | undefined {
  const seconds = Number(header);
  if (header && Number.isFinite(seconds)) return seconds * 1000;
  try {
    const v = (JSON.parse(body) as Record<string, unknown>)?.retry_after;
    if (typeof v === 'number' && Number.isFinite(v)) return v * 1000;
  } catch {
    /* not JSON */
  }
  return undefined;
}

// -----------------------------------------------------------------------------
// Network errors
// -----------------------------------------------------------------------------

/** undici/Node errors raised while connecting: the request never reached the server */
const CONNECT_CODES = new Set([
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ETIMEDOUT',
  'ENETUNREACH',
  'EHOSTUNREACH',
  'UND_ERR_CONNECT_TIMEOUT',
]);

/** The low-level code behind a failed fetch ("fetch failed" hides it in `cause`) */
export function networkErrorCode(e: unknown): string | undefined {
  let cur: unknown = e;
  for (let i = 0; i < 4 && cur && typeof cur === 'object'; i++) {
    const code = (cur as { code?: unknown }).code;
    if (typeof code === 'string') return code;
    cur = (cur as { cause?: unknown }).cause;
  }
  return undefined;
}

/** fetch rejected (no HTTP response at all) */
export function isNetworkError(e: unknown): boolean {
  return e instanceof NetworkError || (e instanceof TypeError && /fetch failed|network|socket/i.test(e.message)) || !!networkErrorCode(e);
}

/** fetch failed before the request was sent, so retrying can't duplicate it */
export function isConnectError(e: unknown): boolean {
  if (e instanceof NetworkError) return e.sent === false;
  const code = networkErrorCode(e);
  return !!code && CONNECT_CODES.has(code);
}

/**
 * A provider request that got no HTTP response. `sent` says whether it could
 * have reached the server: after a connect failure it didn't (false); after a
 * reset or timeout mid-request we can't know ('unknown'), so a paid request
 * must not be resent blindly.
 */
export class NetworkError extends Error {
  constructor(
    readonly provider: string,
    readonly endpoint: string,
    readonly code: string | undefined,
    readonly sent: false | 'unknown',
    cause: unknown,
    /** a request that would be charged (POST) */
    paid = false
  ) {
    const why = cause instanceof Error ? cause.message : String(cause);
    super(
      `${provider} ${endpoint}: network error (${why}${code ? `, ${code}` : ''}). ` +
        (sent === false
          ? `${provider} could not be reached; nothing was sent.`
          : paid
            ? `The request may or may not have reached ${provider}: check before resending it.`
            : 'The connection dropped.'),
      { cause }
    );
  }
}

/** Waits between retries of a request that failed at the network level */
export const DEFAULT_RETRY_DELAYS = [2000, 5000, 10000];

/**
 * fetch with retries for network failures. Idempotent requests (GET, DELETE)
 * retry on any network error; others only when the connection never opened,
 * so a paid POST is never sent twice.
 */
export async function fetchWithRetry(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
  opts: { provider: string; endpoint: string; delays?: number[] }
): Promise<Response> {
  const idempotent = !init.method || init.method === 'GET' || init.method === 'HEAD' || init.method === 'DELETE';
  const delays = opts.delays ?? DEFAULT_RETRY_DELAYS;
  for (let attempt = 0; ; attempt++) {
    try {
      return await fetchImpl(url, init);
    } catch (e) {
      if (!isNetworkError(e)) throw e;
      const connect = isConnectError(e);
      if ((idempotent || connect) && attempt < delays.length) {
        log(`${opts.provider} ${opts.endpoint}: network error (${networkErrorCode(e) ?? 'fetch failed'}); retrying in ${Math.round(delays[attempt] / 1000)}s`);
        await sleep(delays[attempt]);
        continue;
      }
      throw new NetworkError(opts.provider, opts.endpoint, networkErrorCode(e), connect ? false : 'unknown', e, !idempotent);
    }
  }
}

/** One line describing an error, with the network code when there is one */
export function describeError(e: unknown): string {
  const code = networkErrorCode(e);
  const msg = e instanceof Error ? e.message : String(e);
  return code && !msg.includes(code) ? `${msg} (${code})` : msg;
}

export function sleep(ms: number) {
  return new Promise(r => setTimeout(r, ms));
}

export function stripUndefined(o: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
}

export type PollResult = {
  finished: JobState[];
  pending: string[];
  /** why polling stopped early, when the provider was unreachable or rate-limited at the deadline */
  error?: string;
};

/**
 * How long to wait before polling again after an error, or undefined when the
 * error isn't transient (bad key, unknown job…) and should be raised.
 */
export function transientDelayMs(e: unknown, base: number): number | undefined {
  if (isNetworkError(e)) return Math.max(base * 5, 1);
  if (e instanceof ProviderError) {
    if (e.status === 429) return e.retryAfterMs ?? base * 10;
    if (e.status >= 500) return Math.max(base * 5, 1);
  }
  return undefined;
}

export type PollOptions = {
  /** ms between polling rounds */
  pollInterval: number;
  onProgress?: (done: number, total: number) => void;
  /** providers that can hold a status request open until the job finishes (Ludo's ?wait=) */
  longPollSec?: number;
};

/**
 * Poll jobs one at a time until all finish or the deadline passes. Transient
 * failures (network errors, 429 with Retry-After, 5xx) don't throw: polling
 * waits and tries again, and if the deadline comes first the jobs are returned
 * as pending with the reason, so the op stays queued for job_wait.
 */
export async function pollJobs(
  getJob: (id: string, waitSec: number) => Promise<JobState>,
  jobIds: string[],
  timeoutMs: number,
  opts: PollOptions
): Promise<PollResult> {
  const deadline = Date.now() + timeoutMs;
  const finished = new Map<string, JobState>();
  let remaining = [...jobIds];
  let lastError: string | undefined;
  while (remaining.length) {
    let longPolled = false;
    let backoff = 0;
    for (const id of remaining) {
      const secondsLeft = Math.floor((deadline - Date.now()) / 1000) - 1;
      const waitSec = opts.longPollSec ? Math.max(0, Math.min(opts.longPollSec, secondsLeft)) : 0;
      try {
        const state = await getJob(id, waitSec);
        lastError = undefined;
        if (waitSec > 0) longPolled = true;
        if (state.status !== 'pending') finished.set(id, state);
      } catch (e) {
        const delay = transientDelayMs(e, opts.pollInterval);
        if (delay === undefined) throw e;
        lastError = describeError(e);
        backoff = delay;
        break;
      }
    }
    remaining = remaining.filter(id => !finished.has(id));
    opts.onProgress?.(finished.size, jobIds.length);
    if (!remaining.length) break;
    const pause = backoff || (longPolled ? 0 : opts.pollInterval);
    if (Date.now() + pause >= deadline) break;
    if (lastError) log(`Polling failed (${lastError}); trying again in ${Math.round(pause / 1000)}s`);
    if (pause) await sleep(pause);
  }
  return {
    finished: jobIds.filter(id => finished.has(id)).map(id => finished.get(id)!),
    pending: remaining,
    error: remaining.length ? lastError : undefined,
  };
}

/** Download a URL into a Buffer (retried on network errors) */
export async function download(url: string, fetchImpl: typeof fetch, delays?: number[]): Promise<Buffer> {
  const res = await fetchWithRetry(fetchImpl, url, { method: 'GET' }, { provider: new URL(url).host, endpoint: 'download', delays });
  if (!res.ok) throw new Error(`Failed to download ${url}: HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}
