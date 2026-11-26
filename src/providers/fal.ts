import {
  ProviderError,
  download,
  fetchWithRetry,
  pollJobs,
  stripUndefined,
  type Balance,
  type Capability,
  type JobState,
  type ModelRequest,
  type ModelResult,
  type Provider,
  type ResultImage,
  type Submitted,
} from './provider.js';
import sharp from 'sharp';
import type { Usage } from '../core/costs.js';

/**
 * Client for fal.ai's queue API (https://fal.ai/docs/model-apis/model-endpoints/queue).
 * One key and one API cover the 3D models Phases 7–9 need: image → 3D
 * (TRELLIS.2, Hunyuan3D, SAM 3D Objects), and later SAM 3D Body, Meshy's
 * rigging and animations, and Tripo.
 *
 * POST https://queue.fal.run/{endpoint} with the input as JSON and
 * `Authorization: Key …` answers { request_id, status_url, response_url,
 * cancel_url }. Status and result URLs use only the owner and app
 * (fal-ai/hunyuan3d/v2 → fal-ai/hunyuan3d), so the job id kept is the path
 * the status URL gives: "<owner>/<app>/requests/<id>". A status of COMPLETED
 * with an `error` is a failure. Output files are URLs on fal's CDN, downloaded
 * as soon as the job is imported.
 *
 * fal reports no cost, so usage comes from list prices (below), marked estimated.
 */

export const FAL_QUEUE_URL = 'https://queue.fal.run';

export type FalModelSpec = {
  /** the endpoint id */
  endpoint: string;
  /** the request body for an image (a data URL) and any other views (data URLs) */
  input: (image: string, req: ModelRequest, views: { back?: string; left?: string; right?: string }) => Record<string, unknown>;
  /** USD list price per call */
  usd: number;
  note: string;
  /** flatten transparency onto this colour first (QA: Hunyuan3D refused an RGBA still with an IndexError) */
  flatten?: string;
  /** takes views besides the front */
  multiView?: boolean;
};

const dataUrl = (png: Buffer) => `data:image/png;base64,${png.toString('base64')}`;

/**
 * Image → 3D models by short name (providerStyle.fal.model). Prices are the
 * feasibility study's list prices (15 Nov 2026), not yet checked against a bill.
 * The multi-view endpoints (22 Nov 2026) are untested live.
 */
export const FAL_MODELS: Record<string, FalModelSpec> = {
  'trellis-2': {
    endpoint: 'fal-ai/trellis-2',
    input: (image, req) => stripUndefined({ image_url: image, seed: req.seed }),
    usd: 0.3,
    note: 'TRELLIS.2: textured (PBR), the most faithful in the study',
  },
  hunyuan3d: {
    endpoint: 'fal-ai/hunyuan3d/v2',
    // a white mesh is a third of the price, but there would be nothing to render
    input: (image, req) => stripUndefined({ input_image_url: image, textured_mesh: true, seed: req.seed }),
    usd: 0.48,
    note: 'Hunyuan3D v2, textured ($0.16 untextured × 3)',
    flatten: '#ffffff',
  },
  'hunyuan3d-mv': {
    endpoint: 'fal-ai/hunyuan3d/v2/multi-view',
    // front, back and left: a head seen from three sides can't come back as a disc
    input: (image, req, views) => stripUndefined({ front_image_url: image, back_image_url: views.back, left_image_url: views.left, textured_mesh: true, seed: req.seed }),
    usd: 0.48,
    note: 'Hunyuan3D v2 multi-view (front, back, left), textured',
    flatten: '#ffffff',
    multiView: true,
  },
  'trellis-multi': {
    endpoint: 'fal-ai/trellis/multi',
    input: (image, req, views) => stripUndefined({ image_urls: [image, views.back, views.left, views.right].filter(Boolean), seed: req.seed }),
    usd: 0.02,
    note: 'TRELLIS (v1) from several views of the same subject',
    multiView: true,
  },
  tripo: {
    endpoint: 'tripo3d/tripo/v2.5/image-to-3d',
    // fal's API page, 25 Nov 2026: model_mesh is the GLB; $0.30 with standard textures (no textures $0.20, HD $0.40)
    input: (image, req) => stripUndefined({ image_url: image, texture: 'standard', texture_alignment: 'original_image', orientation: 'align_image', seed: req.seed }),
    usd: 0.3,
    note: 'Tripo v2.5 (on fal), standard textures, turned to match the image; untested live',
  },
  sam3d: {
    endpoint: 'fal-ai/sam-3/3d-objects',
    // one object, cut out by the sprite's own alpha; without a mask it segments by `prompt`, which defaults to "car"
    input: (image, req) =>
      stripUndefined({
        image_url: image,
        mask_urls: req.masks?.length ? req.masks.map(dataUrl) : req.mask ? [dataUrl(req.mask)] : undefined,
        prompt: req.mask || req.masks?.length ? undefined : req.prompt,
        export_textured_glb: true,
        seed: req.seed,
      }),
    usd: 0.02,
    note: "SAM 3D Objects: cheap, and returns the object's pose and the camera's",
  },
};

const HINTS: Record<number, string> = {
  401: 'invalid key (check FAL_KEY in .env)',
  403: 'the key may not use this endpoint, or the account is out of credit (fal.ai/dashboard/billing)',
  404: 'unknown endpoint or request (check providerStyle.fal.endpoints)',
  405: 'wrong URL for the request: status and results use only the owner/app part of the endpoint',
  422: 'input rejected by the model (see its API page on fal.ai); another generator (model: trellis-2, or provider ludo) or a seed may take it',
  429: 'too many requests',
};

export class FalError extends ProviderError {
  constructor(status: number, body: string, endpoint: string, retryAfter?: string | null) {
    super('fal', status, body, endpoint, HINTS, retryAfter);
  }
}

export type FalClientOptions = {
  apiKey: string;
  baseUrl?: string;
  fetch?: typeof fetch;
  /** ms between status checks */
  pollInterval?: number;
  retryDelays?: number[];
};

/** "<owner>/<app>/requests/<id>" for a request to an endpoint */
export function falJobId(endpoint: string, requestId: string): string {
  return `${endpoint.split('/').slice(0, 2).join('/')}/requests/${requestId}`;
}

/** Every URL of a file in an output, with the key it was under */
export function outputFiles(output: unknown, key = ''): { key: string; url: string; contentType?: string; fileName?: string }[] {
  if (!output || typeof output !== 'object') return [];
  if (Array.isArray(output)) return output.flatMap((v, i) => outputFiles(v, `${key}[${i}]`));
  const o = output as Record<string, unknown>;
  if (typeof o.url === 'string') {
    return [{ key, url: o.url, contentType: typeof o.content_type === 'string' ? o.content_type : undefined, fileName: typeof o.file_name === 'string' ? o.file_name : undefined }];
  }
  return Object.entries(o).flatMap(([k, v]) => outputFiles(v, key ? `${key}.${k}` : k));
}

/** The model file in an output: model_glb, else model_mesh, else any .glb */
export function glbOf(output: unknown): { key: string; url: string } | undefined {
  const files = outputFiles(output);
  const isGlb = (f: (typeof files)[number]) => /\.glb($|\?)/i.test(f.fileName ?? f.url) || f.contentType === 'model/gltf-binary';
  return files.find(f => f.key === 'model_glb') ?? files.find(f => f.key === 'model_mesh' && isGlb(f)) ?? files.find(isGlb);
}

export class FalClient implements Provider {
  readonly name = 'fal' as const;
  readonly capabilities: readonly Capability[] = ['model', 'rig'];
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  readonly pollInterval: number;
  private readonly retryDelays?: number[];
  /** providerStyle.fal */
  style: { model: string; endpoints: Record<string, string> } = { model: 'trellis-2', endpoints: {} };

  constructor(opts: FalClientOptions) {
    this.apiKey = opts.apiKey;
    this.baseUrl = (opts.baseUrl ?? FAL_QUEUE_URL).replace(/\/$/, '');
    this.fetchImpl = opts.fetch ?? fetch;
    this.pollInterval = opts.pollInterval ?? 3000;
    this.retryDelays = opts.retryDelays;
  }

  private async request(method: 'GET' | 'POST' | 'PUT', pathname: string, body?: unknown): Promise<{ status: number; json: unknown; text: string }> {
    const label = `${method} ${pathname.replace(/\/requests\/[^/]+/, '/requests/…')}`;
    const res = await fetchWithRetry(
      this.fetchImpl,
      `${this.baseUrl}/${pathname}`,
      {
        method,
        headers: { Authorization: `Key ${this.apiKey}`, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      },
      { provider: 'fal', endpoint: label, delays: this.retryDelays }
    );
    const text = await res.text();
    if (!res.ok) throw new FalError(res.status, text, label, res.headers.get('retry-after'));
    let json: unknown;
    try {
      json = text ? JSON.parse(text) : undefined;
    } catch {
      json = text;
    }
    return { status: res.status, json, text };
  }

  /** Queue a request to any endpoint. Usage is the caller's estimate, if it has one. */
  async run(endpoint: string, input: Record<string, unknown>): Promise<Submitted> {
    const { json } = await this.request('POST', endpoint, input);
    const response = (json ?? {}) as Record<string, unknown>;
    const requestId = typeof response.request_id === 'string' ? response.request_id : undefined;
    if (!requestId) throw new FalError(200, JSON.stringify(response).slice(0, 400), `POST ${endpoint}`);
    // the status URL says which part of the endpoint the queue keys on; trust it over our own split
    const statusUrl = typeof response.status_url === 'string' ? response.status_url : undefined;
    const fromUrl = statusUrl?.startsWith(this.baseUrl + '/') ? statusUrl.slice(this.baseUrl.length + 1).replace(/\/status$/, '') : undefined;
    // the endpoint rides along after '#', so a finished job can be priced
    return {
      endpoint,
      body: { endpoint, input },
      response,
      jobs: [{ jobId: `${fromUrl ?? falJobId(endpoint, requestId)}#${endpoint}` }],
    };
  }

  modelSpec(name?: string): FalModelSpec & { name: string } {
    const key = name ?? this.style.model;
    const known = FAL_MODELS[key];
    const endpoint = this.style.endpoints[key] ?? known?.endpoint ?? (key.includes('/') ? key : undefined);
    if (!endpoint) throw new Error(`Unknown fal model "${key}". Known: ${Object.keys(FAL_MODELS).join(', ')}; or give an endpoint id ("owner/app/…"), or map a name in providerStyle.fal.endpoints.`);
    return {
      name: key,
      endpoint,
      input: known?.input ?? ((image, req) => stripUndefined({ image_url: image, seed: req.seed })),
      usd: known?.usd ?? 0,
      note: known?.note ?? endpoint,
      flatten: known?.flatten,
      multiView: known?.multiView,
    };
  }

  /** What a model call will cost, before it's made */
  estimateModel(name?: string): Usage {
    const spec = this.modelSpec(name);
    return { amount: spec.usd, unit: 'usd', usd: spec.usd, estimated: true, note: `${spec.endpoint}: list price` };
  }

  async imageTo3d(req: ModelRequest): Promise<Submitted> {
    const spec = this.modelSpec(req.model);
    const prep = async (png?: Buffer) => (png ? dataUrl(spec.flatten ? await sharp(png).flatten({ background: spec.flatten }).png().toBuffer() : png) : undefined);
    const image = (await prep(req.image))!;
    const views = { back: await prep(req.backImage), left: await prep(req.leftImage), right: await prep(req.rightImage) };
    if (spec.multiView && !views.back && !views.left && !views.right) throw new Error(`${spec.name} takes several views: pass backImage or sideImage (or views: 'auto' to use the asset's own stills).`);
    return this.run(spec.endpoint, spec.input(image, req, views));
  }

  async resultModel(payload: unknown): Promise<ModelResult> {
    const glb = glbOf(payload);
    if (!glb) throw new Error(`fal returned no GLB (files: ${outputFiles(payload).map(f => f.key).join(', ') || 'none'})`);
    const out = payload as Record<string, unknown>;
    const metas = Array.isArray(out.metadata) ? (out.metadata as Record<string, unknown>[]) : [];
    const meta = metas[0];
    // several objects (SAM 3D): one GLB each, matched to their metadata by object_index
    const singles = Array.isArray(out.individual_glbs) ? (out.individual_glbs as { url?: string }[]).filter(f => typeof f?.url === 'string') : [];
    const parts = singles.length
      ? await Promise.all(
          singles.map(async (f, i) => ({ glb: await download(f.url!, this.fetchImpl, this.retryDelays), url: f.url, pose: metas.find(m => m?.object_index === i) ?? metas[i] }))
        )
      : undefined;
    return { glb: await download(glb.url, this.fetchImpl, this.retryDelays), url: glb.url, pose: meta && typeof meta === 'object' && !parts ? meta : undefined, ...(parts ? { parts } : {}) };
  }

  /** A file from an output (fal's CDN needs no key) */
  download(url: string): Promise<Buffer> {
    return download(url, this.fetchImpl, this.retryDelays);
  }

  /** fal has no balance endpoint for keys */
  async balance(): Promise<Balance> {
    return {
      provider: 'fal',
      meters: [],
      note: 'fal has no balance endpoint for API keys; see the dashboard',
      url: 'https://fal.ai/dashboard/billing',
      raw: null,
    };
  }

  /** The list price of a finished call to an endpoint, when the table knows it */
  private usageOf(endpoint: string | undefined): Usage | undefined {
    if (!endpoint) return undefined;
    const name = Object.entries(this.style.endpoints).find(([, e]) => e === endpoint)?.[0] ?? Object.entries(FAL_MODELS).find(([, m]) => m.endpoint === endpoint)?.[0];
    const usd = name ? FAL_MODELS[name]?.usd : undefined;
    return usd !== undefined ? { amount: usd, unit: 'usd', usd, estimated: true, note: `${endpoint}: list price` } : undefined;
  }

  async getJob(jobId: string): Promise<JobState> {
    const [id, endpoint] = jobId.split('#');
    const { json } = await this.request('GET', `${id}/status`);
    const status = (json ?? {}) as Record<string, unknown>;
    const s = String(status.status ?? '');
    if (s !== 'COMPLETED') return { id: jobId, status: 'pending', raw: status };
    if (status.error) return { id: jobId, status: 'failed', raw: status, error: `${status.error_type ? `${status.error_type}: ` : ''}${String(status.error)}` };
    try {
      const { json: result } = await this.request('GET', id);
      return { id: jobId, status: 'completed', raw: { status, result }, usage: this.usageOf(endpoint) };
    } catch (e) {
      // a failed request's result is an error body
      if (e instanceof FalError && e.status >= 400 && e.status < 500 && e.status !== 429) return { id: jobId, status: 'failed', raw: status, error: e.message };
      throw e;
    }
  }

  waitForJobs(jobIds: string[], timeoutMs: number, onProgress?: (done: number, total: number) => void) {
    return pollJobs(id => this.getJob(id), jobIds, timeoutMs, { pollInterval: this.pollInterval, onProgress });
  }

  async cancelJob(jobId: string): Promise<void> {
    await this.request('PUT', `${jobId.split('#')[0]}/cancel`);
  }

  /** A finished job's output (the result body); a synchronous payload is passed through */
  jobPayload(job: JobState): unknown {
    const raw = job.raw as { result?: unknown } | undefined;
    return raw && typeof raw === 'object' && 'result' in raw ? raw.result : job.raw;
  }

  /** Image files in an output, in order (not models: resultModel has those) */
  async resultImages(payload: unknown): Promise<ResultImage[]> {
    const out: ResultImage[] = [];
    for (const f of outputFiles(payload)) {
      if (!/^image\//.test(f.contentType ?? '') && !/\.(png|jpe?g|webp)($|\?)/i.test(f.fileName ?? f.url)) continue;
      out.push({ png: await download(f.url, this.fetchImpl, this.retryDelays) });
    }
    return out;
  }
}
