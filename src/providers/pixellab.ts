import { unzipSync } from 'fflate';
import { collectImages, findString, materialise, redactImages, type FoundImage } from './images.js';
import {
  ProviderError,
  fetchWithRetry,
  pollJobs,
  sleep,
  stripUndefined,
  type Capability,
  type EditRequest,
  type ImageRequest,
  type JobState,
  type Provider,
  type PixelArtRequest,
  type RemoveBackgroundRequest,
  type ResultImage,
  type RotateRequest,
  type Submitted,
  type Balance,
  type BalanceMeter,
} from './provider.js';
import type { Usage } from '../core/costs.js';
import { log } from '../core/env.js';
import { fitWithin, imageSize } from '../image/raw.js';

export type { JobState } from './provider.js';

/**
 * Client for the PixelLab v2 REST API (https://api.pixellab.ai/v2/docs).
 *
 * Request and response shapes follow the v2 OpenAPI spec
 * (https://api.pixellab.ai/v2/openapi.json). A finished background job's
 * `last_response` is untyped in the spec, so images are still located by
 * searching the JSON; `GET /characters/{id}` (rotation_urls, animation frame
 * URLs) and the character ZIP are the fallbacks. Every raw response is saved by
 * the caller so a mismatch is easy to diagnose.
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

const HINTS: Record<number, string> = {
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

export class PixelLabError extends ProviderError {
  constructor(status: number, body: string, endpoint: string, retryAfter?: string | null) {
    super('PixelLab', status, body, endpoint, HINTS, retryAfter);
  }
}

export type ImageSize = { width: number; height: number };

export type CharacterRequest = {
  description: string;
  imageSize: ImageSize;
  directions: 4 | 8;
  /** standard = 1 generation; pro = higher quality, 10-25 generations */
  mode?: 'standard' | 'pro';
  outline?: string;
  shading?: string;
  detail?: string;
  view?: string;
  seed?: number;
  /** Base64 PNG palette image */
  colorImage?: string;
  forceColors?: boolean;
  templateId?: string;
  /** a preset name, or multipliers in our camelCase (see schema.ts PixelLabProportions) */
  proportions?: string | { headSize?: number; armsLength?: number; legsLength?: number; shoulderWidth?: number; hipWidth?: number };
  /**
   * The character itself: standard mode rotates this south-facing sprite with
   * /create-character-v3; pro mode redraws it as a concept (/create-character-pro).
   */
  reference?: Buffer;
  /** pro mode: an image whose art style to match (/create-character-pro) */
  styleImage?: Buffer;
  /**
   * Phase 21: one of the account's 8-direction characters whose style to draw
   * in, every direction guided by its own (/create-character-pro,
   * style_character_id). Always pro. Its image_size must cover that
   * character's content, or the job fails (for free) asking for more.
   */
  styleCharacterId?: string;
};

/** /generate-with-style-v2 (Phase 21): new images in the style of 1–4 pictures, at their size */
export type StyleImagesRequest = {
  prompt: string;
  /** the pictures whose style to copy; the output is square, as wide as the largest of them is long */
  styleImages: Buffer[];
  styleDescription?: string;
  palette?: string[];
  seed?: number;
  transparent?: boolean;
};

/**
 * How many images /generate-with-style-v2 returns for an output side (its
 * documented table; seen live: 80 px gave 9).
 */
export function styleImageCount(side: number): number {
  if (side <= 32) return 64;
  if (side <= 35) return 49;
  if (side <= 41) return 36;
  if (side <= 50) return 25;
  if (side <= 64) return 16;
  if (side <= 84) return 9;
  if (side <= 85) return 16;
  if (side <= 170) return 4;
  return 1;
}

/** Which endpoint a character request goes to */
export function characterEndpoint(req: CharacterRequest): string {
  if (req.styleCharacterId) return '/create-character-pro';
  if (req.mode === 'pro' && (req.reference || req.styleImage)) return '/create-character-pro';
  if (req.reference) return '/create-character-v3';
  return `/create-character-with-${req.directions}-directions`;
}


/** Our proportions → PixelLab's discriminated { type: 'preset' | 'custom' } object */
export function proportionsBody(p: CharacterRequest['proportions']): Record<string, unknown> | undefined {
  if (!p) return undefined;
  if (typeof p === 'string') return { type: 'preset', name: p };
  return stripUndefined({
    type: 'custom',
    head_size: p.headSize,
    arms_length: p.armsLength,
    legs_length: p.legsLength,
    shoulder_width: p.shoulderWidth,
    hip_width: p.hipWidth,
  });
}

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
  /** add directions to an existing animation instead of creating a new one */
  animationGroupId?: string;
  /** v3: keep the reference frame as frame 0 (PixelLab's default is true; ours is false) */
  keepFirstFrame?: boolean;
  seed?: number;
  colorImage?: string;
  forceColors?: boolean;
};

/** One joint as /animate-with-skeleton-v3 takes it: x and y are fractions (0–1) of the image */
export type SkeletonKeypoint = { x: number; y: number; label: string; z_index?: number };

/** /interpolation-v2 (Phase 18): the frames between two keyframes */
export type InterpolationRequest = {
  start: Buffer;
  end: Buffer;
  /** the transition in words: 'walking forward', 'powering up' */
  action: string;
  seed?: number;
  palette?: string[];
};

export type SkeletonAnimateRequest = {
  /** a custom skeleton (a quadruped, Phase 18): its joints by name, parents first; keypoints then name these */
  rig?: { name: string; parent: string | null; side: 'near' | 'mid' | 'far'; estimate: string | null }[];
  /** the character: what it looks like, not the pose, motion or style */
  description: string;
  /** the motion's short label: 'walk', 'attack' */
  action: string;
  /** PixelLab direction name */
  direction: string;
  /** the sprite in its rest pose, up to 256×256; frames come back this size */
  firstFrame: Buffer;
  /** the pose firstFrame is in: all 18 joints */
  firstFrameKeypoints: SkeletonKeypoint[];
  /** one skeleton per frame wanted, 3 to 15 */
  keypoints: SkeletonKeypoint[][];
  view?: string;
  /** the body a joint's missing depth comes from: mannequin (default), bear, cat, dog, horse, lion */
  templateId?: string;
  seed?: number;
};

/** /animate-with-skeleton-v3 charges by generation time: 3 frames = 2 generations, 8 = 3, 15 = 4 */
export function skeletonGenerations(frames: number): number {
  return Math.ceil(2 + (frames - 3) / 6);
}

export type TilesetRequest = {
  lower: string;
  /** top-down sets only */
  upper?: string;
  transition?: string;
  tileSize: 16 | 32 | 64;
  /** 0 (flat) … 1 (cliff sets, 25 tiles) */
  transitionSize?: number;
  mode?: 'standard' | 'pro';
  shapeStyle?: 'square' | 'round';
  sidescroller?: boolean;
  palette?: string[];
  seed?: number;
  /** images of each terrain to follow (sidescroller sets take lower and transition only) */
  references?: { lower?: Buffer; upper?: Buffer; transition?: Buffer };
  /** chaining (Phase 17): an earlier set's base tile id for a terrain they share */
  lowerBaseTileId?: string;
  upperBaseTileId?: string;
};

/** /create-tiles-pro (Phase 17): hex, octagon and oblique tiles, roads, terrain sets and building kits */
export type TilesProRequest = {
  description: string;
  shape: 'square' | 'hex' | 'hex_pointy' | 'octagon' | 'oblique';
  /** roads (18 path tiles), tileset (Wang terrain set; hexes: a 32-tile coastline), building (a construction kit); none: variations */
  feature?: 'roads' | 'tileset' | 'building';
  tileSize: number;
  tileHeight?: number;
  view?: 'top-down' | 'high top-down' | 'low top-down' | 'side';
  outline?: 'outline' | 'segmentation';
  palette?: string[];
  styleImages?: Buffer[];
  seed?: number;
  /** building kits */
  building?: { wallTiles?: number; wall?: string; floor?: string; upper?: string };
  /** terrain sets: a raised plateau, and how the border wanders */
  elevation?: number;
  boundaryAmplitude?: number;
};

/** A finished tiles-pro set: each tile's image, its key, and how it connects */
export type TilesProResult = {
  kind: string;
  tiles: { key: string; image: FoundImage; mask?: { rule: 'edge' | 'corner' | 'outline'; arity: 4 | 6; bits: number } }[];
  /** connectable sets: the two terrains, the feature's first */
  terrains?: string[];
};

/** A tiles-pro result from GET /tiles-pro/{id}, or a job payload holding one */
export function tilesProResult(payload: unknown): TilesProResult | undefined {
  const root = (payload ?? {}) as Record<string, any>;
  const r = root.storage_urls ? root : root.last_response?.storage_urls ? root.last_response : undefined;
  if (!r) return undefined;
  const rules = r.tile_rules as Record<string, any> | null | undefined;
  const tiles: TilesProResult['tiles'] = [];
  for (const [key, url] of Object.entries(r.storage_urls as Record<string, unknown>)) {
    if (typeof url !== 'string') continue;
    const rule = rules?.tiles?.[key];
    const bits = typeof rule === 'number' ? rule : typeof rule?.bitmask === 'number' ? rule.bitmask : undefined;
    tiles.push({
      key,
      image: { path: key, url },
      ...(bits !== undefined && rules?.rule_type ? { mask: { rule: rules.rule_type, arity: rules.arity === 6 ? 6 : 4, bits } } : {}),
    });
  }
  tiles.sort((a, b) => Number(a.key.replace(/\D+/g, '')) - Number(b.key.replace(/\D+/g, '')) || a.key.localeCompare(b.key));
  return { kind: String(r.kind ?? 'tiles'), tiles, terrains: Array.isArray(rules?.terrains) ? rules!.terrains.map(String) : undefined };
}

/** A tileset's base tile ids by role (metadata.terrain_ids), to chain another set onto it */
export function terrainIdsOf(payload: unknown): { lower?: string; upper?: string } {
  const seen = new Set<unknown>();
  const walk = (v: unknown): { lower?: string; upper?: string } | undefined => {
    if (!v || typeof v !== 'object' || seen.has(v)) return undefined;
    seen.add(v);
    const o = v as Record<string, unknown>;
    if (o.terrain_ids && typeof o.terrain_ids === 'object') {
      const t = o.terrain_ids as Record<string, unknown>;
      return { lower: typeof t.lower_base_tile_id === 'string' ? t.lower_base_tile_id : undefined, upper: typeof t.upper_base_tile_id === 'string' ? t.upper_base_tile_id : undefined };
    }
    for (const x of Object.values(o)) {
      const r = walk(x);
      if (r) return r;
    }
    return undefined;
  };
  return walk(payload) ?? {};
}

/** One tile of a PixelLab tileset, as found in GET /tilesets/{id} (or a job payload holding it) */
export type PixelLabTile = {
  name: string;
  corners?: { NW: string; NE: string; SW: string; SE: string };
  /** row, col in PixelLab's own grid (kept for ordering) */
  position?: { row: number; col: number };
  image: FoundImage;
};

/** The tiles of a tileset response: { tileset: { tiles: [{ name, image, corners, original_position }] } } */
export function tilesetTiles(payload: unknown): PixelLabTile[] {
  const root = (payload ?? {}) as Record<string, any>;
  const list = root.tileset?.tiles ?? root.tiles ?? root.last_response?.tileset?.tiles;
  if (!Array.isArray(list)) return [];
  const out: PixelLabTile[] = [];
  list.forEach((t: Record<string, any>, i: number) => {
    const [image] = collectImages(t.image ?? t);
    if (!image) return;
    const c = t.corners;
    out.push({
      name: typeof t.name === 'string' && t.name ? t.name : `tile-${i + 1}`,
      corners: c && ['NW', 'NE', 'SW', 'SE'].every(k => typeof c[k] === 'string') ? { NW: c.NW, NE: c.NE, SW: c.SW, SE: c.SE } : undefined,
      position: t.original_position && typeof t.original_position.row === 'number' ? { row: t.original_position.row, col: t.original_position.col } : undefined,
      image,
    });
  });
  return out;
}

/** The account's job slots are full (the free tier has one) */
export const isBusy = (e: unknown) => e instanceof PixelLabError && e.status === 429;

/** Send a request, backing off and retrying while PixelLab refuses it as busy, until the deadline */
export async function whileBusy<T>(
  send: () => Promise<T>,
  opts: { deadline: number; interval: number; label: string; onBusy?: () => Promise<void> }
): Promise<T> {
  for (let delay = opts.interval; ; delay = Math.min(delay * 2, 30_000)) {
    try {
      return await send();
    } catch (e) {
      if (!isBusy(e) || Date.now() + delay > opts.deadline) throw e;
      log(`PixelLab is busy; retrying ${opts.label} in ${Math.round(delay / 1000)}s`);
      await opts.onBusy?.();
      await sleep(delay);
    }
  }
}

export type PixelLabClientOptions = {
  apiKey: string;
  baseUrl?: string;
  fetch?: typeof fetch;
  /** ms between job polls */
  pollInterval?: number;
  /** waits between retries after a network error (tests shorten them) */
  retryDelays?: number[];
};

const DONE = new Set(['completed', 'complete', 'succeeded', 'success', 'done', 'finished']);
const FAILED = new Set(['failed', 'error', 'errored', 'cancelled', 'canceled']);

const b64 = (buf: Buffer | string) => ({
  type: 'base64',
  base64: typeof buf === 'string' ? buf : buf.toString('base64'),
  format: 'png',
});

/** PixelLab's `usage` object: { type: 'usd' | 'generations', usd, generations } */
export function pixellabUsage(response: unknown): Usage | undefined {
  const u = (response as Record<string, unknown> | undefined)?.usage as Record<string, unknown> | undefined;
  if (!u || typeof u !== 'object') return undefined;
  if (u.type === 'generations' && typeof u.generations === 'number') return { amount: u.generations, unit: 'generations' };
  if (typeof u.usd === 'number') return { amount: u.usd, unit: 'usd', usd: u.usd };
  if (typeof u.generations === 'number') return { amount: u.generations, unit: 'generations' };
  return undefined;
}

/**
 * GET /balance: { credits: { usd }, subscription: { status, plan, generations, total } }.
 * `generations` is what's left of `total` (seen live: 22 of 40 with 18 used).
 */
export function pixellabBalance(raw: unknown): Balance {
  const r = (raw ?? {}) as Record<string, Record<string, unknown> | undefined>;
  const meters: BalanceMeter[] = [];
  const sub = r.subscription;
  if (sub && typeof sub.generations === 'number') {
    meters.push({ unit: 'generations', remaining: sub.generations, total: typeof sub.total === 'number' ? sub.total : undefined });
  }
  const usd = r.credits?.usd;
  if (typeof usd === 'number' && (usd > 0 || !meters.length)) meters.push({ unit: 'usd', remaining: usd });
  const plan = [sub?.plan, sub?.status].filter(v => typeof v === 'string' && v).join(', ') || undefined;
  return { provider: 'pixellab', plan, meters, url: 'https://www.pixellab.ai/account', raw };
}

/** The image endpoints spell the top detail level differently from the character endpoints */
const imageDetail = (d?: string) => (d === 'high detail' ? 'highly detailed' : d);

export class PixelLabClient implements Provider {
  readonly name = 'pixellab' as const;
  readonly capabilities: readonly Capability[] = [
    'image',
    'edit',
    'remove-background',
    'rotate',
    'character',
    'animate-character',
    'animate-keyframes',
    'tileset',
    'skeleton',
    'pixelart',
    'balance',
  ];
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  readonly pollInterval: number;
  private readonly retryDelays?: number[];
  /** style hints used by generateImage (set by the router from the style guide) */
  imageStyle: { outline?: string; shading?: string; detail?: string; view?: string; model?: 'pixflux' | 'pro'; colorImage?: string } = {};

  constructor(opts: PixelLabClientOptions) {
    this.apiKey = opts.apiKey;
    this.baseUrl = (opts.baseUrl ?? PIXELLAB_BASE_URL).replace(/\/$/, '');
    this.fetchImpl = opts.fetch ?? fetch;
    this.pollInterval = opts.pollInterval ?? 4000;
    this.retryDelays = opts.retryDelays;
  }

  private async request(
    method: 'GET' | 'POST' | 'DELETE',
    endpoint: string,
    body?: unknown
  ): Promise<{ status: number; json?: unknown; bytes?: Buffer }> {
    const res = await fetchWithRetry(
      this.fetchImpl,
      `${this.baseUrl}${endpoint}`,
      {
        method,
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      },
      { provider: 'PixelLab', endpoint: `${method} ${endpoint}`, delays: this.retryDelays }
    );
    const type = res.headers.get('content-type') ?? '';
    if (!res.ok) {
      throw new PixelLabError(res.status, await res.text(), `${method} ${endpoint}`, res.headers.get('retry-after'));
    }
    if (type.includes('application/json')) {
      return { status: res.status, json: await res.json() };
    }
    return { status: res.status, bytes: Buffer.from(await res.arrayBuffer()) };
  }

  private async post(endpoint: string, body: Record<string, unknown>): Promise<Submitted> {
    const { json } = await this.request('POST', endpoint, body);
    return { endpoint, body, response: json, jobs: extractJobs(json), usage: pixellabUsage(json) };
  }

  async balance(): Promise<Balance> {
    return pixellabBalance((await this.request('GET', '/balance')).json);
  }

  /** Body for /create-character-with-{4,8}-directions (exported for tests). */
  static characterBody(req: CharacterRequest): Record<string, unknown> {
    return stripUndefined({
      description: req.description,
      image_size: req.imageSize,
      mode: req.mode,
      async_mode: true,
      outline: req.outline,
      shading: req.shading,
      detail: req.detail,
      view: req.view,
      seed: req.seed,
      template_id: req.templateId,
      proportions: proportionsBody(req.proportions),
      color_image: req.colorImage ? b64(req.colorImage) : undefined,
      force_colors: req.forceColors,
    });
  }

  /**
   * Body for /create-character-v3 (reference mode: the v3 model rotates a
   * south-facing sprite, at most 256 px, into 4 or 8 directions) or
   * /create-character-pro (create_from_concept with a concept image up to
   * 1024 px, or create_with_style; its style image is at most 168 px).
   */
  static async referenceCharacterBody(req: CharacterRequest): Promise<Record<string, unknown>> {
    if (characterEndpoint(req) === '/create-character-v3') {
      return stripUndefined({
        description: req.description,
        reference_image: b64(await fitWithin(req.reference!, 256, 'nearest')),
        n_directions: req.directions,
        image_size: req.imageSize,
        view: req.view,
        template_id: req.templateId,
        seed: req.seed,
        no_background: true,
      });
    }
    const side = (n: number) => Math.max(32, Math.min(168, n));
    return stripUndefined({
      description: req.description,
      image_size: { width: side(req.imageSize.width), height: side(req.imageSize.height) },
      method: req.reference ? 'create_from_concept' : 'create_with_style',
      concept_image: req.reference ? b64(await fitWithin(req.reference, 1024)) : undefined,
      reference_image: req.styleImage ? b64(await fitWithin(req.styleImage, 168)) : undefined,
      style_character_id: req.styleCharacterId,
      view: req.view,
      template_id: req.templateId,
      seed: req.seed,
      no_background: true,
    });
  }

  async createCharacter(req: CharacterRequest): Promise<Submitted> {
    const endpoint = characterEndpoint(req);
    if (endpoint.startsWith('/create-character-with-')) return this.post(endpoint, PixelLabClient.characterBody(req));
    return this.post(endpoint, await PixelLabClient.referenceCharacterBody(req));
  }

  /** Body for /generate-with-style-v2 (exported for tests) */
  static async styleImagesBody(req: StyleImagesRequest): Promise<Record<string, unknown>> {
    return stripUndefined({
      description: req.prompt,
      style_images: await Promise.all(req.styleImages.slice(0, 4).map(async buf => ({ image: b64(buf), ...(await imageSize(buf)) }))),
      style_description: req.styleDescription,
      seed: req.seed,
      no_background: req.transparent ?? true,
      target_palette: req.palette?.length ? { colors: req.palette.slice(0, 256) } : undefined,
    });
  }

  /**
   * POST /generate-with-style-v2 (Phase 21, background job): new images in
   * the style of the pictures given, square and as wide as the largest of them
   * is long, as many as that size allows (styleImageCount). Seen live: an 80 px
   * still gave nine 80×80 images for 15 generations.
   */
  async generateWithStyle(req: StyleImagesRequest): Promise<Submitted> {
    if (!req.styleImages.length) throw new Error('generate-with-style-v2 needs at least one style image');
    return this.post('/generate-with-style-v2', await PixelLabClient.styleImagesBody(req));
  }

  static animateBody(req: AnimateRequest): Record<string, unknown> {
    const v3 = req.mode === 'v3';
    return stripUndefined({
      character_id: req.characterId,
      mode: req.mode,
      action_description: v3 ? req.actionDescription : undefined,
      template_animation_id: !v3 ? req.templateAnimationId : undefined,
      frame_count: v3 ? req.frameCount : undefined,
      keep_first_frame: v3 ? !!req.keepFirstFrame : undefined,
      directions: req.directions,
      animation_name: req.animationName,
      animation_group_id: req.animationGroupId,
      async_mode: true,
      seed: req.seed,
      color_image: req.colorImage ? b64(req.colorImage) : undefined,
      force_colors: req.forceColors,
    });
  }

  async animateCharacter(req: AnimateRequest): Promise<Submitted> {
    return this.post('/animate-character', PixelLabClient.animateBody(req));
  }

  static tilesetBody(req: TilesetRequest, style: PixelLabClient['imageStyle']): Record<string, unknown> {
    const common = {
      lower_description: req.lower,
      transition_description: req.transition ?? '',
      tile_size: { width: req.tileSize, height: req.tileSize },
      transition_size: req.transitionSize ?? 0,
      shading: style.shading,
      detail: imageDetail(style.detail),
      seed: req.seed,
      lower_reference_image: req.references?.lower ? b64(req.references.lower) : undefined,
      transition_reference_image: req.references?.transition ? b64(req.references.transition) : undefined,
      lower_base_tile_id: req.lowerBaseTileId,
    };
    if (req.sidescroller) {
      return stripUndefined({ ...common, outline: style.outline, color_image: style.colorImage ? b64(style.colorImage) : undefined });
    }
    const pro = req.mode === 'pro';
    return stripUndefined({
      ...common,
      upper_description: req.upper,
      upper_reference_image: req.references?.upper ? b64(req.references.upper) : undefined,
      upper_base_tile_id: req.upperBaseTileId,
      mode: req.mode ?? 'standard',
      // standard tilesets always draw high top-down; pro takes the view (low or high only)
      view: pro && (style.view === 'low top-down' || style.view === 'high top-down') ? style.view : undefined,
      shape_style: pro ? undefined : req.shapeStyle,
      target_palette: pro && req.palette?.length ? { colors: req.palette } : undefined,
    });
  }

  /** A Wang corner tileset (two terrains) or, with sidescroller, a platform tileset. One background job. */
  /** POST /estimate-skeleton: synchronous, 0.1 generations; keypoints are fractions of the image sent */
  async estimateSkeleton(image: Buffer): Promise<Submitted> {
    return this.post('/estimate-skeleton', { image: b64(image) });
  }

  /** Body for /animate-with-skeleton-v3 (exported for tests). */
  static skeletonBody(req: SkeletonAnimateRequest): Record<string, unknown> {
    return stripUndefined({
      description: req.description,
      action: req.action,
      direction: req.direction,
      view: req.view,
      first_frame: b64(req.firstFrame),
      first_frame_keypoints: req.firstFrameKeypoints,
      keypoints: req.keypoints,
      rig: req.rig,
      template_id: req.templateId,
      seed: req.seed,
      no_background: true,
    });
  }

  /**
   * POST /interpolation-v2: the in-between frames only (14 when the keyframes'
   * longer side is 64 px or less, 2 above), at the larger keyframe's size. A
   * background job; 10 generations up to 128 px keyframes.
   */
  static async interpolationBody(req: InterpolationRequest): Promise<Record<string, unknown>> {
    const [a, b] = await Promise.all([imageSize(req.start), imageSize(req.end)]);
    const clamp = (v: number) => Math.max(16, Math.min(128, v));
    return stripUndefined({
      start_image: { image: b64(req.start), size: a },
      end_image: { image: b64(req.end), size: b },
      action: req.action.slice(0, 500),
      image_size: { width: clamp(Math.max(a.width, b.width)), height: clamp(Math.max(a.height, b.height)) },
      seed: req.seed,
      no_background: true,
      target_palette: req.palette?.length ? { colors: req.palette.slice(0, 256) } : undefined,
    });
  }

  async interpolate(req: InterpolationRequest): Promise<Submitted> {
    return this.post('/interpolation-v2', await PixelLabClient.interpolationBody(req));
  }

  async animateWithSkeleton(req: SkeletonAnimateRequest): Promise<Submitted> {
    return this.post('/animate-with-skeleton-v3', PixelLabClient.skeletonBody(req));
  }

  async createTileset(req: TilesetRequest): Promise<Submitted> {
    return this.post(req.sidescroller ? '/create-tileset-sidescroller' : '/create-tileset', PixelLabClient.tilesetBody(req, this.imageStyle));
  }

  static tilesProBody(req: TilesProRequest): Record<string, unknown> {
    const shape = { square: 'square_topdown', hex: 'hex', hex_pointy: 'hex_pointy', octagon: 'octagon', oblique: 'oblique' }[req.shape];
    return stripUndefined({
      description: req.description,
      tile_type: shape,
      tile_size: req.tileSize,
      tile_height: req.tileHeight,
      tile_view: req.view,
      outline_mode: req.outline,
      tile_feature: req.feature,
      building_wall_tiles: req.building?.wallTiles,
      building_wall_description: req.building?.wall,
      building_floor_description: req.building?.floor,
      building_floor2_description: req.building?.upper,
      elevation: req.elevation,
      boundary_amplitude: req.boundaryAmplitude,
      seed: req.seed,
      style_images: req.styleImages?.length ? req.styleImages.slice(0, 4).map(b => ({ base64: b.toString('base64'), width: 0, height: 0 })) : undefined,
      target_palette: req.palette?.length ? { colors: req.palette.slice(0, 256) } : undefined,
    });
  }

  /** /create-tiles-pro: a background job; its tiles are fetched from GET /tiles-pro/{tile_id} when it's done */
  async createTilesPro(req: TilesProRequest): Promise<Submitted> {
    const body = PixelLabClient.tilesProBody(req);
    // style images carry their own size
    if (req.styleImages?.length) body.style_images = await Promise.all(req.styleImages.slice(0, 4).map(async b => ({ base64: b.toString('base64'), ...(await imageSize(b)) })));
    return this.post('/create-tiles-pro', body);
  }

  async getTilesPro(tileId: string): Promise<unknown> {
    return (await this.request('GET', `/tiles-pro/${encodeURIComponent(tileId)}`)).json;
  }

  /** GET /tilesets/{id}: the finished tileset, for top-down and sidescroller sets alike */
  async getTileset(tilesetId: string): Promise<unknown> {
    return (await this.request('GET', `/tilesets/${encodeURIComponent(tilesetId)}`)).json;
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
      usage: pixellabUsage(json),
    };
  }

  /** Poll until every job finishes or the deadline passes. */
  waitForJobs(jobIds: string[], timeoutMs: number, onProgress?: (done: number, total: number) => void) {
    return pollJobs(id => this.getJob(id), jobIds, timeoutMs, { pollInterval: this.pollInterval, onProgress });
  }

  async cancelJob(jobId: string): Promise<void> {
    await this.request('DELETE', `/background-jobs/${encodeURIComponent(jobId)}`);
  }

  jobPayload(job: JobState): unknown {
    return jobPayload(job);
  }

  async resultImages(payload: unknown): Promise<ResultImage[]> {
    const out: ResultImage[] = [];
    // seen live (Phase 21): pro jobs send each image again as quantized_images, the same pixels
    for (const img of collectImages(payload).filter(i => !i.path.startsWith('quantized_images'))) {
      out.push({ png: await this.materialise(img), direction: matchDirection(img.key) ?? matchDirection(img.path) });
    }
    return out;
  }

  /** /create-image-pixflux (synchronous) or /generate-image-v2 (Pro, background job) */
  async generateImage(req: ImageRequest): Promise<Submitted> {
    const style = this.imageStyle;
    const clamp = (n: number, max: number) => Math.max(16, Math.min(max, Math.round(n)));
    const styleImage = req.styleImages?.[0];
    if (style.model === 'pro' || styleImage || req.references?.length || req.palette?.length) {
      const sized = async (buf: Buffer) => ({ image: b64(buf), size: await imageSize(buf) });
      return this.post(
        '/generate-image-v2',
        stripUndefined({
          description: req.prompt,
          image_size: { width: clamp(req.size.width, 792), height: clamp(req.size.height, 688) },
          seed: req.seed,
          no_background: req.transparent ?? true,
          reference_images: req.references?.length ? await Promise.all(req.references.slice(0, 4).map(sized)) : undefined,
          style_image: styleImage ? await sized(styleImage) : undefined,
          style_options: styleImage ? { color_palette: !req.palette?.length, outline: true, detail: true, shading: true } : undefined,
          target_palette: req.palette?.length ? { colors: req.palette.slice(0, 256) } : undefined,
        })
      );
    }
    return this.post(
      '/create-image-pixflux',
      stripUndefined({
        description: req.prompt,
        image_size: { width: clamp(req.size.width, 400), height: clamp(req.size.height, 400) },
        no_background: req.transparent ?? true,
        outline: style.outline,
        shading: style.shading,
        detail: imageDetail(style.detail),
        view: style.view,
        direction: req.direction,
        color_image: style.colorImage ? b64(style.colorImage) : undefined,
        seed: req.seed,
      })
    );
  }

  /** /edit-image (background job). No mask support on this endpoint. */
  async editImage(req: EditRequest): Promise<Submitted> {
    if (req.mask) throw new Error('PixelLab /edit-image takes no mask; use provider "openai" or "ludo" for masked edits.');
    const size = await imageSize(req.image);
    return this.post(
      '/edit-image',
      stripUndefined({
        image: b64(req.image),
        image_size: size,
        description: req.prompt,
        width: Math.max(16, Math.min(400, req.size.width)),
        height: Math.max(16, Math.min(400, req.size.height)),
        seed: req.seed,
        no_background: req.transparent ?? true,
      })
    );
  }

  /** /image-to-pixelart (synchronous, about $0.02): a picture redrawn as pixel art at a smaller size, framed the same */
  async pixelArt(req: PixelArtRequest): Promise<Submitted> {
    const size = await imageSize(req.image);
    const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, Math.round(n)));
    return this.post(
      '/image-to-pixelart',
      stripUndefined({
        image: b64(req.image),
        image_size: { width: clamp(size.width, 16, 2048), height: clamp(size.height, 16, 2048) },
        output_size: { width: clamp(req.size.width, 16, 512), height: clamp(req.size.height, 16, 512) },
        seed: req.seed,
      })
    );
  }

  /** /remove-background (synchronous) */
  async removeBackground(req: RemoveBackgroundRequest): Promise<Submitted> {
    const size = await imageSize(req.image);
    return this.post(
      '/remove-background',
      stripUndefined({
        image: b64(req.image),
        image_size: size,
        background_removal_task: 'remove_complex_background',
        text: req.hint,
      })
    );
  }

  /** /generate-8-rotations-v3: all 8 directions from one reference frame (background job) */
  async rotate(req: RotateRequest): Promise<Submitted> {
    return this.post(
      '/generate-8-rotations-v3',
      stripUndefined({ first_frame: b64(req.image), description: req.description, no_background: true })
    );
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

  materialise = (img: FoundImage) => materialise(img, this.fetchImpl, this.retryDelays);

  /** Download a plain URL (character detail frames) */
  async download(url: string): Promise<Buffer> {
    return materialise({ path: url, url }, this.fetchImpl, this.retryDelays);
  }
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

/**
 * Rotation image URLs from GET /characters/{id}: { rotation_urls: { south: url, ... } }.
 * Null until the character's status is 'completed'.
 */
export function detailRotations(detail: unknown): Map<string, string> {
  const out = new Map<string, string>();
  const urls = (detail as Record<string, unknown> | undefined)?.rotation_urls;
  if (urls && typeof urls === 'object') {
    for (const [k, v] of Object.entries(urls as Record<string, unknown>)) {
      const dir = matchDirection(k);
      if (dir && typeof v === 'string' && v) out.set(dir, v);
    }
  }
  return out;
}

/**
 * Frame URLs of one animation from GET /characters/{id}, by direction.
 * Matches the animation_group_id when known, else the display name or type.
 */
export function detailAnimationFrames(
  detail: unknown,
  match: { groupId?: string; name?: string }
): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const groups = (detail as Record<string, unknown> | undefined)?.animations;
  if (!Array.isArray(groups)) return out;
  const g = (groups as Record<string, unknown>[]).find(
    a =>
      (match.groupId && a.animation_group_id === match.groupId) ||
      (!match.groupId && match.name && (a.display_name === match.name || a.animation_type === match.name))
  );
  if (!g || !Array.isArray(g.directions)) return out;
  for (const d of g.directions as Record<string, unknown>[]) {
    const dir = matchDirection(String(d.direction ?? ''));
    if (dir && Array.isArray(d.frames)) out.set(dir, (d.frames as unknown[]).map(String));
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

/**
 * Frame images of a finished /animate-character job. A v3 job's last_response
 * carries the frames twice: inline as `images` (reference frame first, even
 * with keep_first_frame: false) and as `storage_urls.frames` (generated frames
 * only). Use the inline copy when there is one, so frames aren't counted twice
 * and nothing needs downloading.
 */
export function animationImages(payload: unknown): FoundImage[] {
  const found = collectImages(payload);
  const inline = found.filter(img => !img.path.startsWith('storage_urls'));
  return inline.length ? inline : found;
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

