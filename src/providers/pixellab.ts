import { unzipSync } from 'fflate';
import { collectImages, findString, materialise, redactImages } from './images.js';

/**
 * Thin client for the PixelLab v2 REST API (https://api.pixellab.ai/v2/docs).
 *
 * Request field names follow the v2 OpenAPI spec as documented by the
 * community CLI map. Response shapes are parsed defensively (job ids and
 * images are located by searching the JSON) because the response schemas
 * aren't published in a stable, readable form. Every raw response is saved
 * by the caller so a mismatch is easy to diagnose.
 */

export const PIXELLAB_BASE_URL = 'https://api.pixellab.ai/v2';

export const PIXELLAB_DIRECTIONS = [
  'south',
  'south-west',
  'west',
  'north-west',
  'north',
  'north-east',
  'east',
  'south-east',
] as const;

export class PixelLabError extends Error {
  constructor(
    readonly status: number,
    readonly body: string,
    readonly endpoint: string
  ) {
    super(PixelLabError.describe(status, body, endpoint));
  }

  static describe(status: number, body: string, endpoint: string): string {
    const hint: Record<number, string> = {
      401: 'invalid API key (check PIXELLAB_API_KEY in .env)',
      402: 'not enough credits / generations on the PixelLab account',
      403: 'resource belongs to another account',
      404: 'not found',
      409: 'conflict (e.g. that animation direction already exists)',
      422: 'request validation failed',
      423: 'resource still processing',
      429: 'too many requests or concurrent jobs',
      529: 'rate limited',
    };
    const detail = body.length > 800 ? body.slice(0, 800) + '…' : body;
    return `PixelLab ${endpoint} → HTTP ${status}${hint[status] ? ` (${hint[status]})` : ''}: ${detail}`;
  }
}

export type ImageSize = { width: number; height: number };

export type CharacterRequest = {
  description: string;
  imageSize: ImageSize;
  directions: 4 | 8;
  outline?: string;
  shading?: string;
  detail?: string;
  view?: string;
  seed?: number;
  /** Base64 PNG palette image */
  colorImage?: string;
  forceColors?: boolean;
  templateId?: string;
};

export type AnimateRequest = {
  characterId: string;
  /** 'v3' = custom prompt; 'template' = preset skeleton template */
  mode: 'v3' | 'template';
  actionDescription?: string;
  templateAnimationId?: string;
  frameCount?: number;
  /** PixelLab direction names */
  directions?: string[];
  animationName?: string;
  seed?: number;
  colorImage?: string;
  forceColors?: boolean;
};

export type JobState = {
  id: string;
  status: 'pending' | 'completed' | 'failed';
  raw: unknown;
};

export type PixelLabClientOptions = {
  apiKey: string;
  baseUrl?: string;
  fetch?: typeof fetch;
  /** ms between job polls */
  pollInterval?: number;
};

const DONE = new Set(['completed', 'complete', 'succeeded', 'success', 'done', 'finished']);
const FAILED = new Set(['failed', 'error', 'errored', 'cancelled', 'canceled']);

export class PixelLabClient {
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  readonly pollInterval: number;

  constructor(opts: PixelLabClientOptions) {
    this.apiKey = opts.apiKey;
    this.baseUrl = (opts.baseUrl ?? PIXELLAB_BASE_URL).replace(/\/$/, '');
    this.fetchImpl = opts.fetch ?? fetch;
    this.pollInterval = opts.pollInterval ?? 4000;
  }

  private async request(
    method: 'GET' | 'POST' | 'DELETE',
    endpoint: string,
    body?: unknown
  ): Promise<{ status: number; json?: unknown; bytes?: Buffer }> {
    const res = await this.fetchImpl(`${this.baseUrl}${endpoint}`, {
      method,
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const type = res.headers.get('content-type') ?? '';
    if (!res.ok) {
      throw new PixelLabError(res.status, await res.text(), `${method} ${endpoint}`);
    }
    if (type.includes('application/json')) {
      return { status: res.status, json: await res.json() };
    }
    return { status: res.status, bytes: Buffer.from(await res.arrayBuffer()) };
  }

  async balance(): Promise<unknown> {
    return (await this.request('GET', '/balance')).json;
  }

  /** Body for /create-character-with-{4,8}-directions (exported for tests). */
  static characterBody(req: CharacterRequest): Record<string, unknown> {
    return stripUndefined({
      description: req.description,
      image_size: req.imageSize,
      async_mode: true,
      outline: req.outline,
      shading: req.shading,
      detail: req.detail,
      view: req.view,
      seed: req.seed,
      template_id: req.templateId,
      color_image: req.colorImage ? { type: 'base64', base64: req.colorImage, format: 'png' } : undefined,
      force_colors: req.forceColors,
    });
  }

  async createCharacter(req: CharacterRequest): Promise<{ endpoint: string; body: unknown; response: unknown }> {
    const endpoint = `/create-character-with-${req.directions}-directions`;
    const body = PixelLabClient.characterBody(req);
    const { json } = await this.request('POST', endpoint, body);
    return { endpoint, body, response: json };
  }

  static animateBody(req: AnimateRequest): Record<string, unknown> {
    return stripUndefined({
      character_id: req.characterId,
      mode: req.mode,
      action_description: req.mode === 'v3' ? req.actionDescription : undefined,
      template_animation_id: req.mode === 'template' ? req.templateAnimationId : undefined,
      frame_count: req.mode === 'v3' ? req.frameCount : undefined,
      directions: req.directions,
      animation_name: req.animationName,
      async_mode: true,
      seed: req.seed,
      color_image: req.colorImage ? { type: 'base64', base64: req.colorImage, format: 'png' } : undefined,
      force_colors: req.forceColors,
    });
  }

  async animateCharacter(req: AnimateRequest): Promise<{ endpoint: string; body: unknown; response: unknown }> {
    const endpoint = '/animate-character';
    const body = PixelLabClient.animateBody(req);
    const { json } = await this.request('POST', endpoint, body);
    return { endpoint, body, response: json };
  }

  async getCharacter(characterId: string): Promise<unknown> {
    return (await this.request('GET', `/characters/${encodeURIComponent(characterId)}`)).json;
  }

  async getJob(jobId: string): Promise<JobState> {
    const { json } = await this.request('GET', `/background-jobs/${encodeURIComponent(jobId)}`);
    const status = String((json as Record<string, unknown>)?.status ?? '').toLowerCase();
    return {
      id: jobId,
      status: DONE.has(status) ? 'completed' : FAILED.has(status) ? 'failed' : 'pending',
      raw: json,
    };
  }

  /** Poll until every job finishes or the deadline passes. */
  async waitForJobs(
    jobIds: string[],
    timeoutMs: number,
    onProgress?: (done: number, total: number) => void
  ): Promise<{ finished: JobState[]; pending: string[] }> {
    const deadline = Date.now() + timeoutMs;
    const finished = new Map<string, JobState>();
    let remaining = [...jobIds];
    while (remaining.length) {
      const states = await Promise.all(remaining.map(id => this.getJob(id)));
      for (const s of states) if (s.status !== 'pending') finished.set(s.id, s);
      remaining = remaining.filter(id => !finished.has(id));
      onProgress?.(finished.size, jobIds.length);
      if (!remaining.length || Date.now() + this.pollInterval > deadline) break;
      await sleep(this.pollInterval);
    }
    return { finished: jobIds.filter(id => finished.has(id)).map(id => finished.get(id)!), pending: remaining };
  }

  /** ZIP of the character with rotations and animations. Retries while 423 (still processing). */
  async exportZip(characterId: string, attempts = 10): Promise<Buffer> {
    for (let i = 0; ; i++) {
      try {
        const { bytes, json } = await this.request('GET', `/characters/${encodeURIComponent(characterId)}/zip`);
        if (bytes) return bytes;
        throw new Error(`Expected a ZIP, got JSON: ${JSON.stringify(redactImages(json)).slice(0, 300)}`);
      } catch (e) {
        if (e instanceof PixelLabError && e.status === 423 && i < attempts) {
          await sleep(this.pollInterval);
          continue;
        }
        throw e;
      }
    }
  }

  materialise = (img: Parameters<typeof materialise>[0]) => materialise(img, this.fetchImpl);
}

// -----------------------------------------------------------------------------
// Response parsing
// -----------------------------------------------------------------------------

/** Job ids in a create/animate response, paired with a direction when given. */
export function extractJobs(response: unknown): { jobId: string; direction?: string }[] {
  const out: { jobId: string; direction?: string }[] = [];
  const r = (response ?? {}) as Record<string, unknown>;
  const directions = Array.isArray(r.directions) ? (r.directions as unknown[]).map(String) : undefined;

  const listKeys = ['background_job_ids', 'job_ids'];
  for (const k of listKeys) {
    if (Array.isArray(r[k])) {
      (r[k] as unknown[]).forEach((id, i) => out.push({ jobId: String(id), direction: directions?.[i] }));
    }
  }
  if (Array.isArray(r.jobs)) {
    (r.jobs as Record<string, unknown>[]).forEach((j, i) => {
      const id = j.background_job_id ?? j.job_id ?? j.id;
      if (id) out.push({ jobId: String(id), direction: (j.direction as string) ?? directions?.[i] });
    });
  }
  if (!out.length) {
    const single = findString(r, ['background_job_id', 'job_id']);
    if (single) out.push({ jobId: single });
  }
  return out;
}

export function extractCharacterId(response: unknown): string | undefined {
  return findString(response, ['character_id']) ??
    (typeof (response as Record<string, unknown>)?.id === 'string'
      ? ((response as Record<string, unknown>).id as string)
      : undefined);
}

/** The payload of a finished job (PixelLab nests it under last_response). */
export function jobPayload(job: JobState): unknown {
  const raw = job.raw as Record<string, unknown>;
  return raw?.last_response ?? raw?.result ?? raw?.response ?? raw;
}

/**
 * Images keyed by PixelLab direction from a rotations payload such as
 * { images: { south: {...}, west: {...} } }.
 */
export function imagesByDirection(payload: unknown) {
  const found = collectImages(payload);
  const out = new Map<string, (typeof found)[number]>();
  for (const img of found) {
    const dir = matchDirection(img.key) ?? matchDirection(img.path);
    if (dir && !out.has(dir)) out.set(dir, img);
  }
  return out;
}

/** Longest-match direction token in a string ("north-east" before "north"). */
export function matchDirection(s: string | undefined): string | undefined {
  if (!s) return undefined;
  const lower = s.toLowerCase().replace(/_/g, '-');
  const byLength = [...PIXELLAB_DIRECTIONS].sort((a, b) => b.length - a.length);
  for (const d of byLength) {
    const re = new RegExp(`(^|[^a-z])${d}([^a-z]|$)`);
    if (re.test(lower)) return d;
  }
  return undefined;
}

// -----------------------------------------------------------------------------
// Character ZIP parsing
// -----------------------------------------------------------------------------

export type ParsedCharacterZip = {
  rotations: Map<string, Buffer>;
  /** animation folder name → direction → ordered frames */
  animations: Map<string, Map<string, Buffer[]>>;
  metadata: unknown[];
  files: string[];
  unmatched: string[];
};

function frameNumber(name: string): number {
  const m = name.match(/(\d+)(?=\.png$)/i);
  return m ? Number(m[1]) : 0;
}

/**
 * Best-effort parse of PixelLab's character ZIP. Layout is inferred from
 * folder/file names: anything under a folder containing "animation" is an
 * animation frame (the folder below it names the animation), other PNGs whose
 * path names a direction are rotations.
 */
export function parseCharacterZip(zip: Buffer): ParsedCharacterZip {
  const entries = unzipSync(new Uint8Array(zip));
  const result: ParsedCharacterZip = {
    rotations: new Map(),
    animations: new Map(),
    metadata: [],
    files: Object.keys(entries).sort(),
    unmatched: [],
  };
  const frames: { anim: string; dir: string; n: number; buf: Buffer }[] = [];

  for (const name of result.files) {
    const data = Buffer.from(entries[name]);
    if (name.endsWith('/')) continue;
    if (name.toLowerCase().endsWith('.json')) {
      try {
        result.metadata.push(JSON.parse(data.toString('utf8')));
      } catch {
        /* ignore */
      }
      continue;
    }
    if (!name.toLowerCase().endsWith('.png')) continue;
    const parts = name.split('/').filter(Boolean);
    const dir = matchDirection(name);
    const animIdx = parts.findIndex(p => /animation/i.test(p));
    if (animIdx >= 0 && dir) {
      // e.g. animations/<anim name>/<direction>/frame_000.png
      const below = parts.slice(animIdx + 1, -1).filter(p => !matchDirection(p));
      const anim = below[0] ?? parts[animIdx];
      frames.push({ anim, dir, n: frameNumber(name), buf: data });
    } else if (dir) {
      if (!result.rotations.has(dir)) result.rotations.set(dir, data);
    } else {
      result.unmatched.push(name);
    }
  }

  frames.sort((a, b) => a.n - b.n);
  for (const f of frames) {
    if (!result.animations.has(f.anim)) result.animations.set(f.anim, new Map());
    const byDir = result.animations.get(f.anim)!;
    if (!byDir.has(f.dir)) byDir.set(f.dir, []);
    byDir.get(f.dir)!.push(f.buf);
  }
  return result;
}

// -----------------------------------------------------------------------------

function stripUndefined(o: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
}

function sleep(ms: number) {
  return new Promise(r => setTimeout(r, ms));
}
