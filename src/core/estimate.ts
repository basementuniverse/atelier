import type { Project } from './project.js';
import type { CostUnit, JobKind, JobRow } from './db.js';
import type { ProviderName } from './env.js';
import type { Task } from './schema.js';
import { usdRate } from './costs.js';
import { directionsToGenerate } from './directions.js';
import { recipe } from './recipes/index.js';
import { modeOf, scopeKeys } from './tasks.js';
import { ROUTES } from '../providers/registry.js';
import { ROUGH_PER_IMAGE } from '../providers/openai.js';
import { REPLICATE_PRICES } from '../providers/replicate.js';
import { skeletonGenerations } from '../providers/pixellab.js';

/**
 * What work will cost before it's done, always labelled as an estimate. The
 * figure is the median of recent ledger rows for the same kind of job and
 * provider, per direction (a provider job draws one direction), scaled by the
 * directions asked for. With no history it falls back to list prices, and
 * then to "unknown".
 */

export type Estimate = {
  provider?: ProviderName;
  /** in the provider's unit */
  amount?: number;
  unit?: CostUnit;
  /** USD, when the unit has a rate (budgets.usdPerUnit) */
  usd: number | null;
  /** where the figure comes from */
  basis: 'ledger' | 'list' | 'free' | 'unknown';
  /** what's counted, e.g. "3 × animation (ludo)" */
  note: string;
};

/** One kind of provider job, `count` times (directions or images) */
type Work = { kind: JobKind; count: number; frames?: number; provider?: ProviderName };

/** List prices per job, for when the ledger has no history. Only figures documented or seen live (SPEC §9). */
function listPrice(project: Project, provider: ProviderName, kind: JobKind, frames?: number): { amount: number; unit: CostUnit } | undefined {
  switch (provider) {
    case 'ludo':
      return (
        {
          image: { amount: 0.5, unit: 'credits' as const },
          rotation: { amount: 0.5, unit: 'credits' as const },
          edit: { amount: 0.5, unit: 'credits' as const },
          'remove-background': { amount: 0.5, unit: 'credits' as const },
          reference: { amount: 0.5, unit: 'credits' as const },
          // a 3-direction walk was 13.5 credits live
          animation: { amount: 4.5, unit: 'credits' as const },
        } as Partial<Record<JobKind, { amount: number; unit: CostUnit }>>
      )[kind];
    case 'openai': {
      if (!['image', 'edit', 'rotation', 'character', 'reference'].includes(kind)) return undefined;
      const usd = ROUGH_PER_IMAGE[project.styleGuide().providerStyle.openai.quality] ?? 0.07;
      return { amount: usd, unit: 'usd' };
    }
    case 'replicate':
      if (kind === 'remove-background') return { amount: REPLICATE_PRICES['bria/remove-background']({}, 1), unit: 'usd' };
      if (kind === 'layers') return { amount: REPLICATE_PRICES['qwen/qwen-image-layered']({}, 4), unit: 'usd' };
      if (kind === 'depth') return { amount: REPLICATE_PRICES['chenxwh/depth-anything-v2']({}, 1), unit: 'usd' };
      return undefined;
    case 'pixellab':
      if (kind === 'skeleton') return { amount: 0.1, unit: 'generations' };
      if (kind === 'animation' && frames) return { amount: skeletonGenerations(frames), unit: 'generations' };
      return undefined;
  }
}

/** How many directions (images) one job of this op drew: a provider job is one direction */
function unitsOf(job: JobRow): number {
  // a reference op drawn as separate images, one request each, with no provider jobs to count
  const ref = job.op.reference;
  if (job.op.kind === 'reference' && ref && ref.frame === undefined && !ref.split && !job.op.jobs.length) return Math.max(1, ref.labels.length);
  const dirs = new Set(job.op.jobs.map(j => j.direction ?? j.jobId));
  return Math.max(1, dirs.size);
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** Cost per direction of one kind of job, from the ledger's latest rows (up to 20) */
function fromLedger(project: Project, provider: ProviderName, kind: JobKind): { amount: number; unit: CostUnit; samples: number } | undefined {
  const db = project.db();
  const per: number[] = [];
  let unit: CostUnit | undefined;
  for (const row of db.ledger({ provider, limit: 400 })) {
    if (!row.genId) continue;
    const job = db.job(row.genId);
    if (!job || job.kind !== kind) continue;
    if (unit && row.unit !== unit) continue;
    unit = row.unit;
    per.push(row.amount / unitsOf(job));
    if (per.length >= 20) break;
  }
  return unit && per.length ? { amount: median(per), unit, samples: per.length } : undefined;
}

/** The provider likely to draw it: the one that drew this asset before, else the first routed one with a key */
function likelyProvider(project: Project, has: (p: ProviderName) => boolean, assetId: string | undefined, kind: JobKind): ProviderName | undefined {
  if (assetId && project.hasAsset(assetId)) {
    const jobs = project.db().jobs({ assetId, limit: 50 }).filter(j => j.status === 'done');
    const same = jobs.find(j => j.kind === kind) ?? jobs.find(j => ['character', 'image', 'animation', 'rotation'].includes(j.kind));
    if (same && has(same.provider as ProviderName)) return same.provider as ProviderName;
  }
  return ROUTES[project.styleGuide().render].find(p => has(p) && listPrice(project, p, kind) !== undefined) ?? ROUTES[project.styleGuide().render].find(has);
}

/** The price of `count` jobs of one kind */
export function estimateWork(project: Project, has: (p: ProviderName) => boolean, w: Work & { assetId?: string }): Estimate {
  const provider = w.provider ?? likelyProvider(project, has, w.assetId, w.kind);
  const what = `${w.count} × ${w.kind}`;
  if (!provider) return { usd: null, basis: 'unknown', note: `${what}: no provider key is configured` };
  const known = fromLedger(project, provider, w.kind);
  const price = known ?? listPrice(project, provider, w.kind, w.frames);
  if (!price) return { provider, usd: null, basis: 'unknown', note: `${what} (${provider}): no history or list price yet` };
  const amount = price.amount * w.count;
  const rate = usdRate(project, provider, price.unit);
  return {
    provider,
    amount: round(amount),
    unit: price.unit,
    usd: rate == null ? null : round(amount * rate),
    basis: known ? 'ledger' : 'list',
    note: `${what} (${provider}, ${known ? `median of ${known.samples} recent` : 'list price'})${rate == null ? `; no USD rate for ${provider}:${price.unit}` : ''}`,
  };
}

/** The jobs a task will probably need. Claude decides the real tools; this is only for the estimate. */
function workFor(project: Project, task: Task): Work[] | undefined {
  const asset = task.assetId && project.hasAsset(task.assetId) ? project.asset(task.assetId) : undefined;
  const dirs = asset ? directionsToGenerate(asset, task.scope?.directions) : [];
  const nDirs = Math.max(1, dirs.length);
  const anim = task.scope?.animation;
  const spec = anim ? asset?.animations[anim] : undefined;
  const range = task.scope?.frames;
  const frames = range ? range[1] - range[0] + 1 : spec?.frames;
  switch (task.kind) {
    case 'edit': {
      // one edit per frame in the scope: the named frames, else every frame of the animation, else one still per direction
      const keys = scopeKeys(project, task).filter(k => !asset?.mirror[k.direction]);
      const perKey = (k: { animation: string; direction: string }) =>
        range ? range[1] - range[0] + 1 : Math.max(1, asset ? project.listFrameFiles(asset.id, 'raw', k.animation, k.direction).length : 1);
      const count = keys.length ? keys.reduce((n, k) => n + perKey(k), 0) : nDirs;
      return [{ kind: 'edit', count }];
    }
    case 'regenerate':
      return (frames ?? 1) > 1 ? [{ kind: 'animation', count: nDirs, frames }] : [{ kind: 'image', count: 1 }, ...(nDirs > 1 ? [{ kind: 'rotation' as const, count: nDirs - 1 }] : [])];
    case 'animate':
      return [{ kind: 'animation', count: nDirs, frames: frames ?? 8 }];
    case 'pose':
      return [{ kind: 'animation', count: nDirs, frames: frames ?? 8, provider: 'pixellab' }];
    case 'variations':
      return [{ kind: 'image', count: 4 }];
    case 'reference':
      // a cut-out is free; variations, a turnaround or poses are an image each, about four
      return [{ kind: 'reference', count: 4 }];
    case 'brief': {
      // a still and its rotations, then each animation wanted in every drawn direction
      const n = asset ? nDirs : 3;
      const anims = (task.brief?.animations ?? []).map(a =>
        a.motion
          ? { kind: 'animation' as const, count: n, frames: a.frames ?? 8, provider: 'pixellab' as const }
          : { kind: 'animation' as const, count: n, frames: a.frames ?? 8 }
      );
      return [{ kind: 'image', count: 1 }, { kind: 'rotation', count: Math.max(1, n - 1) }, ...anims];
    }
    case 'note':
      return undefined;
  }
}

/** A task's estimate. Plan mode spends nothing: Claude only writes the plan. */
export function estimateTask(project: Project, has: (p: ProviderName) => boolean, task: Task): Estimate {
  if (modeOf(project, task) === 'plan') return { usd: 0, basis: 'free', note: 'plan only: nothing is spent' };
  if (task.kind === 'recipe' && task.brief?.recipe) {
    // the recipe prices itself (Phase 12)
    try {
      const r = recipe(task.brief.recipe.id);
      return r.estimate(project, r.inputs.parse(task.brief.recipe.args) as never, has);
    } catch (e) {
      return { usd: null, basis: 'unknown', note: `recipe ${task.brief.recipe.id}: ${e instanceof Error ? e.message : e}` };
    }
  }
  const work = workFor(project, task);
  if (!work) return { usd: null, basis: 'unknown', note: 'a note in words: Claude decides the work' };
  const parts = work.map(w => estimateWork(project, has, { ...w, assetId: task.assetId }));
  return combine(parts);
}

/** Sum estimates: USD when every part has it, the provider amount when they share a unit */
export function combine(parts: Estimate[]): Estimate {
  if (parts.length === 1) return parts[0];
  const unknown = parts.some(p => p.basis === 'unknown');
  const sameUnit = parts.every(p => p.unit && p.unit === parts[0].unit && p.provider === parts[0].provider);
  return {
    provider: sameUnit ? parts[0].provider : undefined,
    amount: sameUnit ? round(parts.reduce((t, p) => t + (p.amount ?? 0), 0)) : undefined,
    unit: sameUnit ? parts[0].unit : undefined,
    usd: parts.every(p => p.usd != null) ? round(parts.reduce((t, p) => t + (p.usd ?? 0), 0)) : null,
    basis: unknown ? 'unknown' : parts.some(p => p.basis === 'list') ? 'list' : parts.every(p => p.basis === 'free') ? 'free' : 'ledger',
    note: parts.map(p => p.note).join('; '),
  };
}

export type BatchEstimate = {
  /** USD of the tasks that have a USD figure */
  usd: number;
  /** provider amounts per "<provider>:<unit>" */
  units: Record<string, number>;
  /** tasks with no USD figure */
  unpriced: number;
};

export function batchEstimate(estimates: Estimate[]): BatchEstimate {
  const units: Record<string, number> = {};
  let usd = 0;
  let unpriced = 0;
  for (const e of estimates) {
    if (e.usd == null) unpriced++;
    else usd += e.usd;
    if (e.provider && e.unit && e.amount) units[`${e.provider}:${e.unit}`] = round((units[`${e.provider}:${e.unit}`] ?? 0) + e.amount);
  }
  return { usd: round(usd), units, unpriced };
}

/** "~$0.14", "~6 credits (≈$0.30)", "~6 credits (no USD rate)", "unknown" */
export function formatEstimate(e: Estimate): string {
  if (e.basis === 'free') return 'free';
  if (e.basis === 'unknown' && e.usd == null && e.amount == null) return 'unknown';
  const parts: string[] = [];
  if (e.unit && e.unit !== 'usd' && e.amount != null) parts.push(`~${e.amount} ${e.unit}`);
  if (e.usd != null) parts.push(parts.length ? `(≈$${e.usd.toFixed(2)})` : `~$${e.usd.toFixed(2)}`);
  else if (parts.length) parts.push('(no USD rate)');
  return (parts.join(' ') || 'unknown') + (e.basis === 'unknown' ? ' + unknown' : '');
}

function round(n: number) {
  return Math.round(n * 10000) / 10000;
}
