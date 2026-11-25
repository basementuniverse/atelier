import {
  ProviderError,
  fetchWithRetry,
  pollJobs,
  stripUndefined,
  type Balance,
  type Capability,
  type DepthRequest,
  type EditRequest,
  type JobState,
  type LayersRequest,
  type Provider,
  type RemoveBackgroundRequest,
  type ResultImage,
  type Submitted,
} from './provider.js';
import type { Usage } from '../core/costs.js';

/**
 * Client for Replicate's HTTP API (https://replicate.com/docs/reference/http).
 * Atelier uses it for the steps the image providers don't do well: layer
 * decomposition (qwen/qwen-image-layered), matting (bria/remove-background)
 * depth (chenxwh/depth-anything-v2) and, from Phase 14, redraws of model
 * renders (qwen/qwen-image-edit-2511, which takes the render and the style
 * image together).
 *
 * A prediction is created with POST /models/{owner}/{name}/predictions
 * (official models) or POST /predictions with a version ("owner/name:version"
 * for community models), and polled with GET /predictions/{id} until status is
 * succeeded | failed | canceled. Output files are URLs, removed an hour after
 * an API prediction finishes, so they are downloaded as soon as it does.
 * Replicate reports no cost, so usage comes from the list prices below.
 */

export const REPLICATE_BASE_URL = 'https://api.replicate.com/v1';

export const DEFAULT_LAYERS_MODEL = 'qwen/qwen-image-layered';
export const DEFAULT_MATTING_MODEL = 'bria/remove-background';
export const DEFAULT_EDIT_MODEL = 'qwen/qwen-image-edit-2511';
/** A community model, so a version is needed; pinned, since a new one could change the output */
export const DEFAULT_DEPTH_MODEL = 'chenxwh/depth-anything-v2:b239ea33cff32bb7abb5db39ffe9a09c14cbc2894331d1ef66fe096eed88ebd4';

const HINTS: Record<number, string> = {
  401: 'invalid API token (check REPLICATE_API_TOKEN in .env)',
  402: 'out of Replicate credit (add billing at replicate.com/account/billing)',
  404: 'model or prediction not found (check providerStyle.replicate model names)',
  422: 'input rejected by the model (see its API schema on replicate.com)',
  429: 'too many requests',
};

export class ReplicateError extends ProviderError {
  constructor(status: number, body: string, endpoint: string, retryAfter?: string | null) {
    super('Replicate', status, body, endpoint, HINTS, retryAfter);
  }
}

/**
 * USD list prices (replicate.com model pages, 29 Oct 2026). qwen-image-layered
 * is $0.03 per run with go_fast ($0.07 without) plus $0.01 per output image;
 * bria/remove-background is $0.018 per output image. depth-anything-v2 is billed
 * by the second ($0.00115, list price 1 Nov 2026); before a run, 3 s is about its
 * listed median of $0.0035. The Qwen edit models are about $0.03 per output
 * image (qwen-image-edit's list price; 2511's isn't published in the API, so
 * it's estimated the same until a live run's bill says otherwise).
 */
export const REPLICATE_PRICES: Record<string, (input: Record<string, unknown>, outputs: number, seconds?: number) => number> = {
  'qwen/qwen-image-layered': (input, outputs) => (input.go_fast === false ? 0.07 : 0.03) + 0.01 * outputs,
  'bria/remove-background': (_input, outputs) => 0.018 * outputs,
  'chenxwh/depth-anything-v2': (_input, _outputs, seconds = 3) => 0.00115 * seconds,
  'qwen/qwen-image-edit': (_input, outputs) => 0.03 * outputs,
  'qwen/qwen-image-edit-plus': (_input, outputs) => 0.03 * outputs,
  'qwen/qwen-image-edit-2511': (_input, outputs) => 0.03 * outputs,
};

/** Cost of a prediction from the price table, or undefined for a model it doesn't know */
export function replicateUsage(model: string, input: Record<string, unknown>, outputs: number, seconds?: number): Usage | undefined {
  const price = REPLICATE_PRICES[model.split(':')[0]];
  if (!price) return undefined;
  const usd = price(input, outputs, seconds);
  return { amount: usd, unit: 'usd', usd, estimated: true, note: `${model}: list price for ${outputs} output(s)` };
}

/** Cost of a finished prediction. Replicate bills what the model made, including layers the safety filter then dropped. */
function usageOfPrediction(model: string, input: Record<string, unknown>, raw: Record<string, unknown>): Usage | undefined {
  const metrics = (raw.metrics ?? {}) as Record<string, unknown>;
  const outputs = typeof metrics.image_output_count === 'number' ? metrics.image_output_count : outputUrls(raw.output).length;
  return replicateUsage(model, input, outputs, typeof metrics.predict_time === 'number' ? metrics.predict_time : undefined);
}

export type ReplicateStyleArgs = {
  layersModel: string;
  mattingModel: string;
  depthModel: string;
  editModel: string;
  /** qwen-image-layered go_fast (cheaper and quicker) */
  goFast: boolean;
};

export type ReplicateClientOptions = {
  apiKey: string;
  baseUrl?: string;
  fetch?: typeof fetch;
  /** ms between status checks */
  pollInterval?: number;
  retryDelays?: number[];
  /** how many rate limited creates to wait out */
  createRetries?: number;
};

const TERMINAL = new Set(['succeeded', 'failed', 'canceled']);

const dataUrl = (buf: Buffer) => `data:image/png;base64,${buf.toString('base64')}`;

/** A transparent PNG flattened on white (Qwen reads transparency as black) */
async function onWhite(png: Buffer): Promise<Buffer> {
  const sharp = (await import('sharp')).default;
  return sharp(png).flatten({ background: '#ffffff' }).png().toBuffer();
}

/** Every URL in a prediction's output (a URL, a list of URLs, or an object of them) */
export function outputUrls(output: unknown): string[] {
  if (typeof output === 'string') return /^(https?:|data:)/.test(output) ? [output] : [];
  if (Array.isArray(output)) return output.flatMap(outputUrls);
  if (output && typeof output === 'object') return Object.values(output).flatMap(outputUrls);
  return [];
}

export class ReplicateClient implements Provider {
  readonly name = 'replicate' as const;
  readonly capabilities: readonly Capability[] = ['edit', 'remove-background', 'layers', 'depth'];
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  readonly pollInterval: number;
  private readonly retryDelays?: number[];
  private readonly createRetries: number;
  style: ReplicateStyleArgs = { layersModel: DEFAULT_LAYERS_MODEL, mattingModel: DEFAULT_MATTING_MODEL, depthModel: DEFAULT_DEPTH_MODEL, editModel: DEFAULT_EDIT_MODEL, goFast: true };

  constructor(opts: ReplicateClientOptions) {
    this.apiKey = opts.apiKey;
    this.baseUrl = (opts.baseUrl ?? REPLICATE_BASE_URL).replace(/\/$/, '');
    this.fetchImpl = opts.fetch ?? fetch;
    this.pollInterval = opts.pollInterval ?? 2000;
    this.retryDelays = opts.retryDelays;
    this.createRetries = opts.createRetries ?? 6;
  }

  private async request(method: 'GET' | 'POST', endpoint: string, body?: unknown): Promise<unknown> {
    const label = `${method} ${endpoint}`;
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
      { provider: 'Replicate', endpoint: label, delays: this.retryDelays }
    );
    const text = await res.text();
    if (!res.ok) throw new ReplicateError(res.status, text, label, res.headers.get('retry-after'));
    return text ? JSON.parse(text) : undefined;
  }

  /**
   * POST a new prediction, waiting out rate limits. Accounts under $5 of credit
   * may create 6 a minute with a burst of 1, and a 429 means nothing was started,
   * so asking again can't pay twice.
   */
  private async create(endpoint: string, body: unknown): Promise<unknown> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.request('POST', endpoint, body);
      } catch (err) {
        if (!(err instanceof ReplicateError) || err.status !== 429 || attempt >= this.createRetries) throw err;
        await new Promise(resolve => setTimeout(resolve, err.retryAfterMs ?? this.pollInterval));
      }
    }
  }

  /**
   * Start a prediction. "owner/name" runs an official model's latest version;
   * "owner/name:version" (or a bare 64-character version id) runs that version.
   */
  async predict(model: string, input: Record<string, unknown>): Promise<Submitted> {
    const [ref, version] = model.includes(':') ? model.split(':') : /^[0-9a-f]{64}$/.test(model) ? ['', model] : [model, undefined];
    const endpoint = version ? '/predictions' : `/models/${ref}/predictions`;
    const body = version ? { version, input } : { input };
    const response = (await this.create(endpoint, body)) as Record<string, unknown>;
    const id = typeof response?.id === 'string' ? response.id : undefined;
    const status = String(response?.status ?? '');
    const finished = !id || TERMINAL.has(status);
    return {
      endpoint,
      body: { model, ...body },
      response,
      // a prediction that already finished (e.g. a cached result) is imported straight away
      jobs: finished ? [] : [{ jobId: id }],
      usage: finished && status === 'succeeded' ? usageOfPrediction(model, input, response) : undefined,
    };
  }

  /** Replicate has no balance endpoint for API tokens */
  async balance(): Promise<Balance> {
    return {
      provider: 'replicate',
      meters: [],
      note: 'Replicate has no balance endpoint; spend is billed to the account card',
      url: 'https://replicate.com/account/billing',
      raw: null,
    };
  }

  async getJob(id: string): Promise<JobState> {
    const raw = (await this.request('GET', `/predictions/${encodeURIComponent(id)}`)) as Record<string, unknown>;
    const s = String(raw?.status ?? '');
    const urls = outputUrls(raw?.output);
    let error = raw?.error != null ? String(typeof raw.error === 'string' ? raw.error : JSON.stringify(raw.error)) : undefined;
    let status: JobState['status'] = s === 'succeeded' ? 'completed' : s === 'failed' || s === 'canceled' ? 'failed' : 'pending';
    if (status === 'completed' && !urls.length && raw?.data_removed) {
      status = 'failed';
      error = 'the outputs were deleted (Replicate keeps API outputs for an hour); run it again';
    }
    if (s === 'canceled') error ??= 'canceled';
    const model = typeof raw?.model === 'string' ? raw.model : '';
    const input = (raw?.input ?? {}) as Record<string, unknown>;
    return { id, status, raw, error, usage: status === 'completed' ? usageOfPrediction(model, input, raw) : undefined };
  }

  waitForJobs(jobIds: string[], timeoutMs: number, onProgress?: (done: number, total: number) => void) {
    return pollJobs(id => this.getJob(id), jobIds, timeoutMs, { pollInterval: this.pollInterval, onProgress });
  }

  async cancelJob(id: string): Promise<void> {
    await this.request('POST', `/predictions/${encodeURIComponent(id)}/cancel`);
  }

  jobPayload(job: JobState): unknown {
    return job.raw;
  }

  /** Output files in order. Files served by api.replicate.com need the token; replicate.delivery URLs don't. */
  async resultImages(payload: unknown): Promise<ResultImage[]> {
    const output = (payload as Record<string, unknown> | undefined)?.output;
    // depth-anything-v2 also returns a false-colour picture of the depth, which is no use as data
    const files = (output as { grey_depth?: unknown } | null | undefined)?.grey_depth ?? output;
    const out: ResultImage[] = [];
    for (const url of outputUrls(files)) {
      if (url.startsWith('data:')) {
        out.push({ png: Buffer.from(url.slice(url.indexOf(',') + 1), 'base64') });
        continue;
      }
      const auth = new URL(url).hostname === new URL(this.baseUrl).hostname ? { Authorization: `Bearer ${this.apiKey}` } : undefined;
      const res = await fetchWithRetry(this.fetchImpl, url, { method: 'GET', headers: auth }, { provider: 'Replicate', endpoint: 'download', delays: this.retryDelays });
      if (!res.ok) throw new Error(`Failed to download ${url}: HTTP ${res.status}`);
      out.push({ png: Buffer.from(await res.arrayBuffer()) });
    }
    return out;
  }

  /** Rough cost before a call, for the budget check */
  estimate(model: string, input: Record<string, unknown>, outputs: number): Usage | undefined {
    return replicateUsage(model, input, outputs);
  }

  static layersInput(req: LayersRequest, style: ReplicateStyleArgs): Record<string, unknown> {
    return stripUndefined({
      image: dataUrl(req.image),
      num_layers: req.layers,
      description: req.description?.trim() || 'auto',
      go_fast: style.goFast,
      seed: req.seed,
      output_format: 'png',
    });
  }

  async decomposeLayers(req: LayersRequest): Promise<Submitted> {
    return this.predict(this.style.layersModel, ReplicateClient.layersInput(req, this.style));
  }

  /**
   * An edit through Qwen-Image-Edit: the image, then the reference (the style
   * to keep), in one prompt. It draws opaque, so the image is sent on white and
   * the redraw's background is keyed out when it's imported. It takes no mask.
   */
  static editInput(req: EditRequest, style: ReplicateStyleArgs): Record<string, unknown> {
    if (req.mask) throw new Error("Replicate's Qwen edit takes no mask: edit with a masked area through openai, ludo or pixellab (provider).");
    return stripUndefined({
      image: [req.image, ...(req.reference ? [req.reference] : [])].map(dataUrl),
      prompt: req.transparent ? `${req.prompt.replace(/\s*Transparent background\.?/i, '')} Plain flat white background.` : req.prompt,
      go_fast: style.goFast,
      aspect_ratio: 'match_input_image',
      output_format: 'png',
      seed: req.seed,
    });
  }

  async editImage(req: EditRequest): Promise<Submitted> {
    const image = req.transparent ? await onWhite(req.image) : req.image;
    return this.predict(this.style.editModel, ReplicateClient.editInput({ ...req, image }, this.style));
  }

  estimateDepth(req: DepthRequest): Promise<Submitted> {
    return this.predict(this.style.depthModel, { image: dataUrl(req.image), model_size: 'Large' });
  }

  /** Matting. bria keeps the input's size and existing transparency (preserve_alpha). */
  async removeBackground(req: RemoveBackgroundRequest): Promise<Submitted> {
    const model = this.style.mattingModel;
    const input = model.split(':')[0] === 'bria/remove-background' ? { image: dataUrl(req.image), preserve_alpha: true } : { image: dataUrl(req.image) };
    return this.predict(model, input);
  }
}
