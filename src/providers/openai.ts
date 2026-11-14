import {
  ProviderError,
  fetchWithRetry,
  type Capability,
  type EditRequest,
  type ImageRequest,
  type JobState,
  type Provider,
  type ResultImage,
  type Submitted,
  type Balance,
} from './provider.js';
import { collectImages, decodeBase64Image } from './images.js';
import type { Usage } from '../core/costs.js';

/**
 * Client for the OpenAI Images API (/v1/images/generations, /v1/images/edits).
 * Calls are synchronous: the response holds base64 PNGs and token usage.
 * Cost is computed from the token counts with the price table below.
 */

export const OPENAI_BASE_URL = 'https://api.openai.com/v1';

const HINTS: Record<number, string> = {
  400: 'bad request (e.g. this model rejects background "transparent"; see providerStyle.openai)',
  401: 'invalid API key (check OPENAI_API_KEY in .env)',
  403: 'organisation not verified for GPT image models, or no access to this model',
  429: 'rate limited or out of credit (check platform.openai.com billing)',
};

export class OpenAIError extends ProviderError {
  constructor(status: number, body: string, endpoint: string, retryAfter?: string | null) {
    super('OpenAI', status, body, endpoint, HINTS, retryAfter);
  }
}

/** USD per 1M tokens (Standard tier), from platform pricing, Oct 2026 */
export const OPENAI_IMAGE_PRICES: Record<string, { textIn: number; imageIn: number; imageOut: number }> = {
  'gpt-image-2.5-flare': { textIn: 5, imageIn: 8, imageOut: 30 },
  'gpt-image-2.5-sunburst': { textIn: 5, imageIn: 8, imageOut: 30 },
  'gpt-image-2': { textIn: 5, imageIn: 8, imageOut: 30 },
  'gpt-image-1.5': { textIn: 5, imageIn: 8, imageOut: 32 },
  'gpt-image-1-mini': { textIn: 2, imageIn: 2.5, imageOut: 8 },
};

/** Rough per-image cost before a call, for the budget check only */
export const ROUGH_PER_IMAGE: Record<string, number> = { low: 0.02, medium: 0.07, high: 0.19, auto: 0.07, xhigh: 0.3, max: 0.4 };

function priceFor(model: string) {
  const key = Object.keys(OPENAI_IMAGE_PRICES)
    .sort((a, b) => b.length - a.length)
    .find(k => model.startsWith(k));
  return key ? OPENAI_IMAGE_PRICES[key] : undefined;
}

export function openaiUsage(model: string, response: unknown): Usage | undefined {
  const u = (response as Record<string, unknown> | undefined)?.usage as Record<string, any> | undefined;
  if (!u) return undefined;
  const price = priceFor(model);
  if (!price) return undefined;
  const inImage = Number(u.input_tokens_details?.image_tokens ?? 0);
  const inText = Number(u.input_tokens_details?.text_tokens ?? Math.max(0, Number(u.input_tokens ?? 0) - inImage));
  const out = Number(u.output_tokens ?? 0);
  const usd = (inText * price.textIn + inImage * price.imageIn + out * price.imageOut) / 1e6;
  return { amount: usd, unit: 'usd', usd, note: `${model}: ${u.input_tokens ?? 0} in / ${out} out tokens` };
}

export type OpenAIStyleArgs = {
  model: string;
  editModel: string;
  quality: string;
  background: 'transparent' | 'opaque' | 'auto';
};

export type OpenAIClientOptions = { apiKey: string; baseUrl?: string; fetch?: typeof fetch; retryDelays?: number[] };

function pickSize(w: number, h: number): string {
  const r = w / h;
  if (r > 1.25) return '1536x1024';
  if (r < 0.8) return '1024x1536';
  return '1024x1024';
}

export class OpenAIClient implements Provider {
  readonly name = 'openai' as const;
  readonly capabilities: readonly Capability[] = ['image', 'edit'];
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly retryDelays?: number[];
  style: OpenAIStyleArgs = {
    model: 'gpt-image-2.5-flare',
    editModel: 'gpt-image-2.5-sunburst',
    quality: 'medium',
    background: 'transparent',
  };

  constructor(opts: OpenAIClientOptions) {
    this.apiKey = opts.apiKey;
    this.baseUrl = (opts.baseUrl ?? OPENAI_BASE_URL).replace(/\/$/, '');
    this.fetchImpl = opts.fetch ?? fetch;
    this.retryDelays = opts.retryDelays;
  }

  /** Rough cost of n images at the configured quality, for the budget pre-check */
  estimate(n = 1): Usage {
    const usd = (ROUGH_PER_IMAGE[this.style.quality] ?? 0.07) * n;
    return { amount: usd, unit: 'usd', usd, estimated: true };
  }

  private async send(endpoint: string, init: RequestInit): Promise<unknown> {
    const res = await fetchWithRetry(
      this.fetchImpl,
      `${this.baseUrl}${endpoint}`,
      { ...init, headers: { Authorization: `Bearer ${this.apiKey}`, ...(init.headers ?? {}) } },
      { provider: 'OpenAI', endpoint: `POST ${endpoint}`, delays: this.retryDelays }
    );
    const text = await res.text();
    if (!res.ok) throw new OpenAIError(res.status, text, `POST ${endpoint}`, res.headers.get('retry-after'));
    return JSON.parse(text);
  }

  /** API keys can't read the prepaid balance; core/balance.ts estimates it from OPENAI_PREPAID_USD */
  async balance(): Promise<Balance> {
    return {
      provider: 'openai',
      meters: [],
      note: 'OpenAI has no balance endpoint for API keys',
      url: 'https://platform.openai.com/settings/organization/billing',
      raw: null,
    };
  }

  /**
   * Organisation spend in USD since a unix time, from the Costs API
   * (GET /v1/organization/costs). Needs an admin key, not a project API key.
   */
  async organizationCostsUsd(adminKey: string, startTime: number): Promise<number> {
    let total = 0;
    let page: string | undefined;
    for (let i = 0; i < 20; i++) {
      const query = new URLSearchParams({ start_time: String(Math.floor(startTime)), bucket_width: '1d', limit: '180' });
      if (page) query.set('page', page);
      const endpoint = `/organization/costs?${query}`;
      const res = await fetchWithRetry(
        this.fetchImpl,
        `${this.baseUrl}${endpoint}`,
        { method: 'GET', headers: { Authorization: `Bearer ${adminKey}` } },
        { provider: 'OpenAI', endpoint: 'GET /organization/costs', delays: this.retryDelays }
      );
      const text = await res.text();
      if (!res.ok) throw new OpenAIError(res.status, text, 'GET /organization/costs (check OPENAI_ADMIN_KEY)', res.headers.get('retry-after'));
      const body = JSON.parse(text) as { data?: { results?: { amount?: { value?: number } }[] }[]; has_more?: boolean; next_page?: string | null };
      for (const bucket of body.data ?? []) for (const r of bucket.results ?? []) total += Number(r.amount?.value ?? 0);
      if (!body.has_more || !body.next_page) break;
      page = body.next_page;
    }
    return total;
  }

  async getJob(id: string): Promise<JobState> {
    throw new Error(`OpenAI image calls are synchronous; there is no job ${id} to poll`);
  }

  async waitForJobs(jobIds: string[]) {
    return { finished: [], pending: jobIds };
  }

  async cancelJob(): Promise<void> {}

  jobPayload(job: JobState): unknown {
    return job.raw;
  }

  async resultImages(payload: unknown): Promise<ResultImage[]> {
    const data = (payload as Record<string, unknown> | undefined)?.data;
    const out: ResultImage[] = [];
    if (Array.isArray(data)) {
      for (const d of data as Record<string, unknown>[]) {
        if (typeof d.b64_json === 'string') out.push({ png: decodeBase64Image(d.b64_json) });
      }
    }
    if (!out.length) for (const img of collectImages(payload)) if (img.base64) out.push({ png: decodeBase64Image(img.base64) });
    return out;
  }

  /**
   * `background: transparent` only allows transparency: asked for "a lantern",
   * the model paints a dark backdrop behind it and keeps every pixel opaque
   * (seen live, 1 Nov 2026). The prompt has to ask for a cut-out too.
   */
  static cutOutPrompt(req: ImageRequest, style: OpenAIStyleArgs): string {
    return req.transparent !== false && style.background === 'transparent' ? `${req.prompt}. The subject alone, cut out on a fully transparent background: no backdrop, no scenery, no glow or shadow behind it.` : req.prompt;
  }

  static generateBody(req: ImageRequest, style: OpenAIStyleArgs): Record<string, unknown> {
    return {
      model: style.model,
      prompt: OpenAIClient.cutOutPrompt(req, style),
      n: req.n ?? 1,
      size: pickSize(req.size.width, req.size.height),
      quality: style.quality,
      background: req.transparent === false ? 'opaque' : style.background,
      output_format: 'png',
    };
  }

  /**
   * The prompt for a generation with input images: subject references first,
   * then style references, so the prompt can say which is which.
   */
  static referencePrompt(req: ImageRequest, style: OpenAIStyleArgs): string {
    const subjects = req.references?.length ?? 0;
    const styles = req.styleImages?.length ?? 0;
    const parts = [OpenAIClient.cutOutPrompt(req, style)];
    if (subjects) parts.push(`${subjects === 1 ? 'The first input image shows' : `The first ${subjects} input images show`} the subject: keep its design.`);
    if (styles) {
      const which = subjects ? `The last ${styles === 1 ? 'input image is' : `${styles} input images are`}` : styles === 1 ? 'The input image is' : 'The input images are';
      parts.push(`${which} a style reference: match its art style (palette, line work, shading, level of detail), not its content.`);
    }
    return parts.join(' ');
  }

  async generateImage(req: ImageRequest): Promise<Submitted> {
    const inputs = [...(req.references ?? []).slice(0, 4), ...(req.styleImages ?? []).slice(0, 4)];
    if (inputs.length) return this.generateFromImages(req, inputs);
    const endpoint = '/images/generations';
    const body = OpenAIClient.generateBody(req, this.style);
    const response = await this.send(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { endpoint, body, response, jobs: [], usage: openaiUsage(this.style.model, response) };
  }

  /** A new image guided by input images: /images/edits takes several image[] as references */
  private async generateFromImages(req: ImageRequest, inputs: Buffer[]): Promise<Submitted> {
    const endpoint = '/images/edits';
    const form = new FormData();
    const body: Record<string, unknown> = {
      model: this.style.editModel,
      prompt: OpenAIClient.referencePrompt(
        {
          ...req,
          references: req.references?.slice(0, 4),
          styleImages: req.styleImages?.slice(0, 4),
        },
        this.style
      ),
      n: req.n ?? 1,
      size: pickSize(req.size.width, req.size.height),
      quality: this.style.quality,
      background: req.transparent === false ? 'opaque' : this.style.background,
      output_format: 'png',
    };
    for (const [k, v] of Object.entries(body)) form.append(k, String(v));
    inputs.forEach((png, i) => form.append('image[]', new Blob([new Uint8Array(png)], { type: 'image/png' }), `reference-${i + 1}.png`));
    const response = await this.send(endpoint, { method: 'POST', body: form });
    return {
      endpoint,
      body: { ...body, image: inputs.map(() => '<png>') },
      response,
      jobs: [],
      usage: openaiUsage(this.style.editModel, response),
    };
  }

  /**
   * Our masks are white = change; OpenAI's are transparent = change, so the
   * caller passes `mask` already converted (see ops) or we send none.
   */
  async editImage(req: EditRequest): Promise<Submitted> {
    const endpoint = '/images/edits';
    const form = new FormData();
    const body: Record<string, unknown> = {
      model: this.style.editModel,
      prompt: req.prompt,
      n: req.n ?? 1,
      size: pickSize(req.size.width, req.size.height),
      quality: this.style.quality,
      background: req.transparent === false ? 'opaque' : this.style.background,
      output_format: 'png',
    };
    for (const [k, v] of Object.entries(body)) form.append(k, String(v));
    form.append('image[]', new Blob([new Uint8Array(req.image)], { type: 'image/png' }), 'image.png');
    if (req.reference) form.append('image[]', new Blob([new Uint8Array(req.reference)], { type: 'image/png' }), 'reference.png');
    if (req.mask) form.append('mask', new Blob([new Uint8Array(req.mask)], { type: 'image/png' }), 'mask.png');
    const response = await this.send(endpoint, { method: 'POST', body: form });
    return {
      endpoint,
      body: { ...body, image: '<png>', mask: req.mask ? '<png>' : undefined },
      response,
      jobs: [],
      usage: openaiUsage(this.style.editModel, response),
    };
  }
}
