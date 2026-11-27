import {
  ProviderError,
  describeError,
  download,
  fetchWithRetry,
  pollJobs,
  stripUndefined,
  type AnimateImageRequest,
  type Capability,
  type EditRequest,
  type ImageRequest,
  type JobState,
  type Provider,
  type RemoveBackgroundRequest,
  type ResultImage,
  type MotionPreset,
  type RotateRequest,
  type TransferMotionRequest,
  type Submitted,
  type Balance,
  type ModelRequest,
  type ModelResult,
} from './provider.js';
import type { Usage } from '../core/costs.js';

/**
 * Client for the Ludo.ai REST API (https://api.ludo.ai/api-documentation,
 * OpenAPI at https://api.ludo.ai/api-documentation/openapi.json).
 *
 * Generation calls return 202 with a PublicJob ({ id, status, credits_charged });
 * GET /assets/jobs/{id} returns the same shape, with `result` (the operation's
 * synchronous response body) once status is `succeeded`. Images come back as URLs.
 */

export const LUDO_BASE_URL = 'https://api.ludo.ai/api';

/** /assets/sprite/pose's named poses (read from Ludo's OpenAPI spec, 27 Nov 2026); "Other" takes a description */
export const LUDO_POSES = [
  'Idle (Front)',
  'Idle (Back)',
  'Idle (Left Facing)',
  'Idle (Right Facing)',
  'Walk (Left)',
  'Walk (Right)',
  'Walk (Towards the camera)',
  'Walk (Away from the camera)',
  'Run (Left)',
  'Run (Right)',
  'Run (Towards the camera)',
  'Run (Away from the camera)',
  'Crouching',
  'Crawling',
  'Sitting',
  'Defending / Blocking',
  'Attack Ready',
  'Jump Preparation',
  'Sleeping',
  'Flying',
  'Other',
] as const;
export type LudoPose = (typeof LUDO_POSES)[number];
/** credits a result */
export const LUDO_POSE_CREDITS = 0.5;

const HINTS: Record<number, string> = {
  401: 'invalid API key (check LUDO_API_KEY in .env)',
  402: 'not enough Ludo credits',
  403: 'API access needs a Pro or Studio plan',
  404: 'not found',
  422: 'request validation failed',
  429: 'too many requests',
};

export class LudoError extends ProviderError {
  constructor(status: number, body: string, endpoint: string, retryAfter?: string | null) {
    super('Ludo', status, body, endpoint, HINTS, retryAfter);
  }
}

export type LudoStyleArgs = {
  artStyle?: string;
  perspective?: string;
  animateModel?: string;
  animateDuration?: number;
  /** style reference image; images then go through /assets/image/style */
  styleImage?: Buffer;
};

export type LudoClientOptions = {
  apiKey: string;
  baseUrl?: string;
  fetch?: typeof fetch;
  /** ms between status checks when not long-polling */
  pollInterval?: number;
  /** seconds a status request may wait for the job to finish (GET /assets/jobs/{id}?wait=, max 60) */
  longPollSec?: number;
  retryDelays?: number[];
};

/**
 * Camera azimuth (Ludo rotateSprite) for each of our compass directions, seen
 * from a south-facing source. Seen live (1 Nov 2026): 90 turns the figure to face
 * screen-right, which is east here.
 */
export const LUDO_CAMERA_ROTATION: Record<string, number> = {
  south: 0,
  'south-west': -45,
  west: -90,
  'north-west': -135,
  north: 180,
  'north-east': 135,
  east: 90,
  'south-east': 45,
};

const DIRECTION_ORDER = Object.keys(LUDO_CAMERA_ROTATION);

/**
 * Directional Sprites names for our compass directions. The spec calls them
 * where the camera stands, but seen live (1 Nov 2026) they are the way the
 * figure faces on screen: W faces screen-left and E screen-right, as ours do.
 */
export const LUDO_VIEW: Record<string, string> = {
  south: 'S',
  'south-west': 'SW',
  west: 'W',
  'north-west': 'NW',
  north: 'N',
  'north-east': 'NE',
  east: 'E',
  'south-east': 'SE',
};

const COMPASS = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'];

/** A compass direction turned clockwise, in steps of 45° */
export function turnDirection(direction: string, degrees: number): string {
  const i = COMPASS.indexOf(direction);
  if (i < 0) return direction;
  return COMPASS[(i + Math.round(degrees / 45) + COMPASS.length * 8) % COMPASS.length];
}

/** create3DModel generators: credits per call */
export const LUDO_MODEL_CREDITS = { prop: 4, hero: 15 } as const;
/** rig: true on create3DModel */
export const LUDO_RIG_ON_MODEL_CREDITS = 1;
export const LUDO_READY_IMAGE_CREDITS = 0.5;
export const LUDO_STILL_CREDITS = 0.5;

export type LudoModelRequest = {
  /** the front view: a URL, or an image to send */
  image: string | Buffer;
  /** the same subject from behind (prop only) */
  backImage?: Buffer;
  model?: keyof typeof LUDO_MODEL_CREDITS;
  /** rigged as it's made (1 credit more; the spec's pricing, 1 Nov 2026) */
  rig?: boolean;
};

export type LudoStillsRequest = {
  /** the GLB: a URL, or the file to send */
  model: string | Buffer;
  /** provider direction names */
  directions: string[];
  styleId?: string;
  styleParams?: Record<string, unknown>;
  perspective?: LudoViewPerspective;
};

export type LudoViewPerspective = 'horizon' | 'low' | 'isometric' | 'high' | 'top';

const KIND_TO_IMAGE_TYPE: Record<NonNullable<ImageRequest['kind']>, string> = {
  sprite: 'sprite',
  icon: 'item-icon',
  ui: 'ui_asset',
  background: 'fixed_background',
  texture: 'texture',
  tile: 'tile',
  portrait: 'portrait',
  generic: 'generic',
};

/** Frame counts Ludo's animate endpoints accept (square grids) */
const LUDO_FRAMES = [4, 9, 16, 25, 36, 49, 64];

const halfSeconds = (from: number, to: number) => Array.from({ length: Math.round((to - from) * 2) + 1 }, (_, i) => from + i / 2);

/**
 * The lengths (s) each of Ludo's animation models draws. Seen live (QA 7.1):
 * hydra refuses 2 with "Valid durations: 3, 3.5, 4, 4.5, 5"; forge takes 1–5.
 */
export const LUDO_DURATIONS: Record<string, number[]> = {
  forge: halfSeconds(1, 5),
  'forge-pixel': halfSeconds(1, 5),
  hydra: halfSeconds(3, 5),
};

/** The model a transfer-motion request goes to: forge for presets, hydra for a video of your own, forge-pixel for pixel art */
export function ludoTransferModel(req: Pick<TransferMotionRequest, 'model' | 'pixel' | 'video'>): string {
  // forge is the model tuned for presets; it often fails to follow a video of your own
  return req.model ?? (req.pixel ? 'forge-pixel' : req.video ? 'hydra' : 'forge');
}

/** The valid length nearest to `seconds` for a model (half seconds 1–5 for one not in the table) */
export function nearestDuration(durations: number[], seconds: number): number {
  return durations.reduce((best, d) => (Math.abs(d - seconds) < Math.abs(best - seconds) - 1e-9 ? d : best), durations[0]);
}

/**
 * GET /assets/account: credits { available, plan_credits, used, extra, resets_at (unix s) }.
 * available = plan_credits − used + extra, so the total is available + used.
 */
export function ludoBalance(raw: unknown): Balance {
  const r = (raw ?? {}) as Record<string, Record<string, unknown> | undefined>;
  const c = r.credits ?? {};
  const num = (v: unknown) => (typeof v === 'number' ? v : undefined);
  const available = num(c.available);
  const used = num(c.used);
  const planCredits = num(c.plan_credits);
  const total = available != null && used != null ? available + used : planCredits != null ? planCredits + (num(c.extra) ?? 0) : undefined;
  const resets = num(c.resets_at);
  return {
    provider: 'ludo',
    plan: typeof r.plan?.name === 'string' ? r.plan.name : undefined,
    meters: available != null ? [{ unit: 'credits', remaining: available, total, resetsAt: resets ? new Date(resets * 1000).toISOString() : undefined }] : [],
    note: c.paused ? 'credits are paused' : undefined,
    url: typeof (raw as Record<string, unknown>)?.billing_url === 'string' ? String((raw as Record<string, unknown>).billing_url) : 'https://app.ludo.ai/account/billing',
    raw,
  };
}

export function ludoUsage(response: unknown): Usage | undefined {
  const c = (response as Record<string, unknown> | undefined)?.credits_charged;
  return typeof c === 'number' ? { amount: c, unit: 'credits' } : undefined;
}

function isJob(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v) && typeof (v as Record<string, unknown>).id === 'string' &&
    typeof (v as Record<string, unknown>).status === 'string' && 'task_type' in (v as object);
}

function aspectRatio(w: number, h: number): string {
  const r = w / h;
  const options: [string, number][] = [
    ['ar_1_1', 1],
    ['ar_4_3', 4 / 3],
    ['ar_16_9', 16 / 9],
    ['ar_3_4', 3 / 4],
    ['ar_9_16', 9 / 16],
  ];
  return options.reduce((best, o) => (Math.abs(o[1] - r) < Math.abs(best[1] - r) ? o : best))[0];
}

const dataUrl = (buf: Buffer) => `data:image/png;base64,${buf.toString('base64')}`;
const glbDataUrl = (buf: Buffer) => `data:model/gltf-binary;base64,${buf.toString('base64')}`;

export type LudoDirectionalStyle = { id: string; label?: string; description?: string; family?: string; pixel?: boolean; version?: number };

/** The grid of a sprite sheet in an animation job's payload (also read back from sources/ by asset_revert) */
export function sheetLayout(item: Record<string, unknown>): { columns: number; rows: number; count: number } {
  const count = Number(item.num_frames ?? 0);
  const columns = Number(item.num_cols ?? 0) || Math.ceil(Math.sqrt(count || 1));
  const rows = Number(item.num_rows ?? 0) || Math.ceil((count || 1) / columns);
  return { columns, rows, count: count || columns * rows };
}

export class LudoClient implements Provider {
  readonly name = 'ludo' as const;
  readonly capabilities: readonly Capability[] = [
    'image',
    'edit',
    'remove-background',
    'rotate',
    'animate-image',
    'animate-keyframes', 'transfer-motion',
    'proxy',
    'model',
    'rig',
    'animate-model',
    'balance',
  ];
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  readonly pollInterval: number;
  readonly longPollSec: number;
  private readonly retryDelays?: number[];
  style: LudoStyleArgs = {};

  constructor(opts: LudoClientOptions) {
    this.apiKey = opts.apiKey;
    this.baseUrl = (opts.baseUrl ?? LUDO_BASE_URL).replace(/\/$/, '');
    this.fetchImpl = opts.fetch ?? fetch;
    this.pollInterval = opts.pollInterval ?? 3000;
    this.longPollSec = opts.longPollSec ?? 30;
    this.retryDelays = opts.retryDelays;
  }

  private async request(method: 'GET' | 'POST' | 'DELETE', endpoint: string, body?: unknown): Promise<unknown> {
    const label = `${method} ${endpoint.split('?')[0]}`;
    const res = await fetchWithRetry(
      this.fetchImpl,
      `${this.baseUrl}${endpoint}`,
      {
        method,
        headers: {
          Authorization: `ApiKey ${this.apiKey}`,
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      },
      { provider: 'Ludo', endpoint: label, delays: this.retryDelays }
    );
    const text = await res.text();
    if (!res.ok) throw new LudoError(res.status, text, label, res.headers.get('retry-after'));
    return text ? JSON.parse(text) : undefined;
  }

  private async post(endpoint: string, body: Record<string, unknown>, direction?: string): Promise<Submitted> {
    const response = await this.request('POST', endpoint, { ...body, async: true });
    const jobs = isJob(response) ? [{ jobId: String(response.id), direction }] : [];
    return { endpoint, body, response, jobs, usage: ludoUsage(response) };
  }

  async balance(): Promise<Balance> {
    return ludoBalance(await this.request('GET', '/assets/account'));
  }

  /** waitSec > 0 long-polls: Ludo holds the request until the job finishes or the wait runs out */
  async getJob(id: string, waitSec = 0): Promise<JobState> {
    const query = waitSec > 0 ? `?wait=${Math.min(60, Math.floor(waitSec))}` : '';
    const raw = (await this.request('GET', `/assets/jobs/${encodeURIComponent(id)}${query}`)) as Record<string, unknown>;
    const s = String(raw?.status ?? '');
    const error = raw?.error as Record<string, unknown> | undefined;
    return {
      id,
      status: s === 'succeeded' ? 'completed' : s === 'failed' || s === 'canceled' ? 'failed' : 'pending',
      raw,
      usage: ludoUsage(raw),
      error: error ? String(error.message ?? JSON.stringify(error)) : s === 'canceled' ? 'canceled' : undefined,
    };
  }

  /**
   * Ludo allows 150 status requests per 5 minutes, so jobs are checked one at
   * a time with long-polling (a few requests per job, not one every few
   * seconds), and a 429 waits for its retry_after instead of failing.
   */
  waitForJobs(jobIds: string[], timeoutMs: number, onProgress?: (done: number, total: number) => void) {
    return pollJobs((id, wait) => this.getJob(id, wait), jobIds, timeoutMs, {
      pollInterval: this.pollInterval,
      longPollSec: this.longPollSec,
      onProgress,
    });
  }

  async cancelJob(id: string): Promise<void> {
    await this.request('DELETE', `/assets/jobs/${encodeURIComponent(id)}`);
  }

  jobPayload(job: JobState): unknown {
    return (job.raw as Record<string, unknown>)?.result ?? job.raw;
  }

  /** ImageResult[] / RotateSpriteResult[] / PoseResult[] / DirectionalStillsResult → images; SpriteResult → one sheet */
  async resultImages(payload: unknown): Promise<ResultImage[]> {
    const out: ResultImage[] = [];
    const stills = (payload as Record<string, unknown> | null)?.images;
    const items = Array.isArray(payload) ? payload : Array.isArray(stills) ? stills : [payload];
    for (const item of items as Record<string, unknown>[]) {
      if (!item || typeof item !== 'object') continue;
      if (typeof item.spritesheet_url === 'string') {
        out.push({ png: await download(item.spritesheet_url, this.fetchImpl, this.retryDelays), sheet: sheetLayout(item) });
      } else if (typeof item.url === 'string') {
        const rotation = typeof item.camera_rotation === 'number' ? item.camera_rotation : undefined;
        out.push({
          png: await download(item.url, this.fetchImpl, this.retryDelays),
          direction:
            rotation !== undefined
              ? DIRECTION_ORDER.find(d => LUDO_CAMERA_ROTATION[d] === rotation)
              : DIRECTION_ORDER.find(d => LUDO_VIEW[d] === item.direction),
        });
      }
    }
    return out;
  }

  static imageBody(req: ImageRequest, style: LudoStyleArgs): Record<string, unknown> {
    return stripUndefined({
      image_type: KIND_TO_IMAGE_TYPE[req.kind ?? 'sprite'],
      prompt: req.prompt,
      art_style: style.artStyle,
      perspective: style.perspective,
      aspect_ratio: aspectRatio(req.size.width, req.size.height),
      n: req.n ?? 1,
    });
  }

  async generateImage(req: ImageRequest): Promise<Submitted> {
    if (req.references?.length) {
      throw new Error('Ludo makes new images from text and a style image only. To start from a reference, import it (import_frames) and use generate_rotation / edit_image, or use provider "pixellab" or "openai".');
    }
    // providerStyle.ludo.styleImage wins over the style guide's references
    const styleImage = this.style.styleImage ?? req.styleImages?.[0];
    if (styleImage) {
      return this.post('/assets/image/style', {
        style_image: dataUrl(styleImage),
        prompt: req.prompt,
        image_type: KIND_TO_IMAGE_TYPE[req.kind ?? 'sprite'],
        n: Math.min(4, req.n ?? 1),
      });
    }
    return this.post('/assets/image', LudoClient.imageBody(req, this.style));
  }

  async editImage(req: EditRequest): Promise<Submitted> {
    return this.post(
      '/assets/image/edit',
      stripUndefined({
        image: dataUrl(req.image),
        prompt: req.prompt,
        mask: req.mask ? dataUrl(req.mask) : undefined,
        reference_image: req.reference ? dataUrl(req.reference) : undefined,
        image_type: 'sprite',
        n: Math.min(4, req.n ?? 1),
      })
    );
  }

  async removeBackground(req: RemoveBackgroundRequest): Promise<Submitted> {
    // creative_edit: false keeps the pixels exactly as they are
    return this.post('/assets/image/remove-background', { image: dataUrl(req.image), crop: false, creative_edit: false });
  }

  /** One rotateSprite job per wanted direction. The source should face south (camera 0). */
  async rotate(req: RotateRequest): Promise<Submitted> {
    const base = LUDO_CAMERA_ROTATION[req.from] ?? 0;
    const submitted: Submitted[] = [];
    const warnings: string[] = [];
    for (const dir of req.directions) {
      const target = LUDO_CAMERA_ROTATION[dir];
      if (target === undefined || dir === req.from) continue;
      let rotation = target - base;
      if (rotation > 180) rotation -= 360;
      if (rotation <= -180) rotation += 360;
      try {
        submitted.push(await this.post('/assets/sprite/rotate', { image: dataUrl(req.image), camera_rotation: rotation, n: 1 }, dir));
      } catch (e) {
        // keep the jobs already paid for; report the rest
        if (!submitted.length) throw e;
        const rest = req.directions.slice(req.directions.indexOf(dir)).filter(d => d !== req.from);
        warnings.push(`Rotation request for ${dir} failed, so ${rest.join(', ')} were not sent: ${describeError(e)}`);
        break;
      }
    }
    return {
      endpoint: '/assets/sprite/rotate',
      body: submitted.map(s => s.body),
      response: submitted.map(s => s.response),
      jobs: submitted.flatMap(s => s.jobs),
      usage: submitted.some(s => s.usage)
        ? { amount: submitted.reduce((t, s) => t + (s.usage?.amount ?? 0), 0), unit: 'credits' }
        : undefined,
      warnings,
    };
  }

  /** create3DModelImage: redraw a character as a 3D render, ready for create3DModel. A new picture each time. */
  async readyImageFor3D(image: Buffer): Promise<Submitted> {
    return this.post('/assets/3d-model/image', { image: dataUrl(image) });
  }

  /** create3DModel: image → GLB, taking the image as the front view, as it is */
  async create3DModel(req: LudoModelRequest): Promise<Submitted> {
    return this.post(
      '/assets/3d-model',
      stripUndefined({
        image: typeof req.image === 'string' ? req.image : dataUrl(req.image),
        back_image: req.backImage ? dataUrl(req.backImage) : undefined,
        model: req.model ?? 'prop',
        rig: req.rig || undefined,
      })
    );
  }

  /** The Provider surface for generate_model: create3DModel with model prop (default) or hero */
  async imageTo3d(req: ModelRequest): Promise<Submitted> {
    const model = req.model ?? 'prop';
    if (model !== 'prop' && model !== 'hero') throw new Error(`Ludo's 3D models are "prop" and "hero", not "${model}"`);
    if (model === 'hero' && req.backImage) throw new Error('The hero generator takes the front image only. Use model "prop" with a back image.');
    return this.create3DModel({ image: req.image, backImage: req.backImage, model, rig: req.rig });
  }

  estimateModel(model?: string, opts: { rig?: boolean } = {}): Usage {
    const credits = LUDO_MODEL_CREDITS[model === 'hero' ? 'hero' : 'prop'] + (opts.rig ? LUDO_RIG_ON_MODEL_CREDITS : 0);
    return { amount: credits, unit: 'credits' };
  }

  async resultModel(payload: unknown): Promise<ModelResult> {
    const p = payload as Record<string, unknown> | undefined;
    const url = typeof p?.model_url === 'string' ? p.model_url : undefined;
    if (!url) throw new Error('Ludo returned no model');
    return { glb: await this.download(url), url, rigged: p?.rigged === true };
  }

  /** rigModel (Phase 9): a skeleton and skin weights for a GLB. 1 credit */
  rigModel(req: { model: Buffer | string; rigType?: 'general' | 'humanoid' | 'game' | 'humanoid_template' | 'humanoid_template_hands'; jointNaming?: 'smpl' | 'mixamo' | 'humanik' | 'unreal' | 'godot' | 'rigify' | 'vroid' }): Promise<Submitted> {
    return this.post('/assets/3d-model/rig', stripUndefined({ model: typeof req.model === 'string' ? req.model : glbDataUrl(req.model), rig_type: req.rigType, joint_naming: req.jointNaming }));
  }

  /** animate3DModelPreset: a preset (listAnimationPresets) retargeted onto a rigged GLB, as an animation-only GLB */
  animate3DPreset(req: { model: Buffer | string; presetId: string; mirror?: boolean; inPlace?: boolean }): Promise<Submitted> {
    return this.post('/assets/3d-model/animate-preset', stripUndefined({ model: typeof req.model === 'string' ? req.model : glbDataUrl(req.model), preset_id: req.presetId, mirror: req.mirror, in_place: req.inPlace }));
  }

  /** animate3DModel: motions in words for a rigged GLB, several candidates, each an animation-only GLB */
  animate3D(req: { model: Buffer | string; prompt: string; numVariants?: number; loop?: boolean }): Promise<Submitted> {
    return this.post('/assets/3d-model/animate', stripUndefined({ model: typeof req.model === 'string' ? req.model : glbDataUrl(req.model), prompt: req.prompt, num_variants: req.numVariants, loop: req.loop }));
  }

  static stillsBody(req: LudoStillsRequest): Record<string, unknown> {
    return stripUndefined({
      model: typeof req.model === 'string' ? req.model : glbDataUrl(req.model),
      directions: req.directions.map(d => {
        const view = LUDO_VIEW[d];
        if (!view) throw new Error(`Directional Sprites has no view for "${d}"`);
        return view;
      }),
      style_id: req.styleId,
      style_params: req.styleParams,
      perspective: req.perspective,
    });
  }

  /** createDirectionalStills: one image per direction, rendered together on one floor and scale */
  async directionalStills(req: LudoStillsRequest): Promise<Submitted> {
    return this.post('/assets/sprite/directional-stills', LudoClient.stillsBody(req));
  }

  /** previewDirectionalSprites: free and synchronous; a newer preview cancels an older one (HTTP 204) */
  async directionalPreview(req: LudoStillsRequest & { size?: number }): Promise<{ direction?: string; urls: string[]; raw: unknown }[]> {
    const raw = (await this.request('POST', '/assets/sprite/directional-preview', {
      ...LudoClient.stillsBody(req),
      target_frame_size: req.size,
    })) as { previews?: Record<string, unknown>[] } | undefined;
    return (raw?.previews ?? []).map(p => ({
      direction: DIRECTION_ORDER.find(d => LUDO_VIEW[d] === p.direction),
      urls: Array.isArray(p.frame_urls) ? p.frame_urls.map(String) : [],
      raw: p,
    }));
  }

  /** listDirectionalSpriteStyles: free */
  async directionalStyles(): Promise<LudoDirectionalStyle[]> {
    const raw = (await this.request('GET', '/assets/sprite/directional-styles')) as { styles?: LudoDirectionalStyle[] } | undefined;
    return raw?.styles ?? [];
  }

  /** Download a finished create3DModel's GLB, or a snapshot */
  download(url: string): Promise<Buffer> {
    return download(url, this.fetchImpl, this.retryDelays);
  }

  /** Whether a URL Ludo gave us still answers. They may expire */
  async isReachable(url: string): Promise<boolean> {
    try {
      const res = await fetchWithRetry(this.fetchImpl, url, { method: 'HEAD' }, { provider: 'Ludo', endpoint: 'HEAD asset', delays: this.retryDelays });
      return res.ok;
    } catch {
      return false;
    }
  }

  static animateBody(req: AnimateImageRequest, style: LudoStyleArgs): Record<string, unknown> {
    const frames = LUDO_FRAMES.find(f => f >= (req.frames ?? 16)) ?? 64;
    return stripUndefined({
      motion_prompt: req.prompt,
      initial_image: dataUrl(req.image),
      middle_image: req.middleImage ? dataUrl(req.middleImage) : undefined,
      final_image: req.finalImage ? dataUrl(req.finalImage) : undefined,
      loop: req.loop ?? true,
      // keep every frame the size and position of the input, so the sheet lines up with our canvas
      crop: false,
      frame_size: -9,
      frames,
      model: style.animateModel ?? (req.pixel ? 'forge-pixel' : 'forge'),
      duration: style.animateDuration,
      image_type: 'sprite',
    });
  }

  /**
   * POST /assets/sprite/pose (Phase 18): the sprite redrawn in a named pose,
   * the character kept; 0.5 credits a result. Each result carries a
   * motion_prompt suggested for animating from it.
   */
  pose(req: { image: Buffer; pose: LudoPose; description?: string; n?: number }, direction?: string): Promise<Submitted> {
    return this.post('/assets/sprite/pose', stripUndefined({ image: dataUrl(req.image), pose: req.pose, description: req.description, n: req.n }), direction);
  }

  async animateImage(req: AnimateImageRequest): Promise<Submitted> {
    const body = LudoClient.animateBody(req, this.style);
    return this.post(req.middleImage ? '/assets/sprite/animate-keyframes' : '/assets/sprite/animate', body);
  }

  static transferBody(req: TransferMotionRequest): Record<string, unknown> {
    return stripUndefined({
      image: dataUrl(req.image),
      video: req.video,
      preset_id: req.preset,
      direction: req.direction,
      perspective: req.perspective,
      frames: LUDO_FRAMES.find(f => f >= (req.frames ?? 16)) ?? 64,
      // the image isn't the first frame here, so True Size isn't on offer: the largest frames, whole, and we fit them
      frame_size: 0,
      crop: false,
      loop: req.loop ?? true,
      model: ludoTransferModel(req),
      duration: req.duration,
      prompt: req.prompt,
    });
  }

  transferDurations(req: Pick<TransferMotionRequest, 'model' | 'pixel' | 'video'>): { model: string; durations: number[] } {
    const model = ludoTransferModel(req);
    return { model, durations: LUDO_DURATIONS[model] ?? halfSeconds(1, 5) };
  }

  transferMotion(req: TransferMotionRequest): Promise<Submitted> {
    return this.post('/assets/sprite/transfer-motion', LudoClient.transferBody(req));
  }

  async motionPresets(): Promise<MotionPreset[]> {
    const raw = (await this.request('GET', '/assets/sprite/animation-presets')) as { animations?: Record<string, unknown>[] };
    return (raw?.animations ?? []).flatMap(a =>
      typeof a.id === 'string'
        ? [{ id: a.id, name: String(a.name ?? a.id), category: String(a.category ?? ''), description: a.description as string | undefined, duration: Number(a.duration ?? 2), previewUrl: a.preview_url as string | undefined }]
        : []
    );
  }
}
