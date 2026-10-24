import type { ProviderName } from '../core/env.js';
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
  styleImage?: Buffer;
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

export type RemoveBackgroundRequest = { image: Buffer; size: ImageSize; hint?: string };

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

export interface Provider {
  readonly name: ProviderName;
  readonly capabilities: readonly Capability[];
  balance(): Promise<unknown>;
  getJob(id: string): Promise<JobState>;
  waitForJobs(
    jobIds: string[],
    timeoutMs: number,
    onProgress?: (done: number, total: number) => void
  ): Promise<{ finished: JobState[]; pending: string[] }>;
  cancelJob(id: string): Promise<void>;
  /** The result payload of a finished job */
  jobPayload(job: JobState): unknown;
  /** Images in a result payload (a finished job's payload, or a synchronous response) */
  resultImages(payload: unknown): Promise<ResultImage[]>;
  generateImage?(req: ImageRequest): Promise<Submitted>;
  editImage?(req: EditRequest): Promise<Submitted>;
  removeBackground?(req: RemoveBackgroundRequest): Promise<Submitted>;
  rotate?(req: RotateRequest): Promise<Submitted>;
  animateImage?(req: AnimateImageRequest): Promise<Submitted>;
}

export class ProviderError extends Error {
  constructor(
    readonly provider: string,
    readonly status: number,
    readonly body: string,
    readonly endpoint: string,
    hints: Record<number, string> = {}
  ) {
    const detail = body.length > 800 ? body.slice(0, 800) + '…' : body;
    super(`${provider} ${endpoint} → HTTP ${status}${hints[status] ? ` (${hints[status]})` : ''}: ${detail}`);
  }
}

export function sleep(ms: number) {
  return new Promise(r => setTimeout(r, ms));
}

export function stripUndefined(o: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
}

/** Poll getJob until every job finishes or the deadline passes. */
export async function pollJobs(
  getJob: (id: string) => Promise<JobState>,
  jobIds: string[],
  timeoutMs: number,
  pollInterval: number,
  onProgress?: (done: number, total: number) => void
): Promise<{ finished: JobState[]; pending: string[] }> {
  const deadline = Date.now() + timeoutMs;
  const finished = new Map<string, JobState>();
  let remaining = [...jobIds];
  while (remaining.length) {
    const states = await Promise.all(remaining.map(id => getJob(id)));
    for (const s of states) if (s.status !== 'pending') finished.set(s.id, s);
    remaining = remaining.filter(id => !finished.has(id));
    onProgress?.(finished.size, jobIds.length);
    if (!remaining.length || Date.now() + pollInterval > deadline) break;
    await sleep(pollInterval);
  }
  return { finished: jobIds.filter(id => finished.has(id)).map(id => finished.get(id)!), pending: remaining };
}

/** Download a URL into a Buffer */
export async function download(url: string, fetchImpl: typeof fetch): Promise<Buffer> {
  const res = await fetchImpl(url);
  if (!res.ok) throw new Error(`Failed to download ${url}: HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}
