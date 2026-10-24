import type { Project } from './project.js';
import type { CostUnit, LedgerEntry } from './db.js';

/** What one provider call cost, as the provider reported it. */
export type Usage = {
  amount: number;
  unit: CostUnit;
  /** USD when the provider reports it or we can compute it (e.g. OpenAI token prices) */
  usd?: number;
  /** true when the amount is our estimate rather than the provider's figure */
  estimated?: boolean;
  note?: string;
};

export class BudgetError extends Error {}

const unitKey = (provider: string, unit: CostUnit) => `${provider}:${unit}`;

/** USD per unit: exact for usd, from atelier.json budgets.usdPerUnit otherwise. */
export function usdRate(project: Project, provider: string, unit: CostUnit): number | null {
  if (unit === 'usd') return 1;
  return project.config().budgets.usdPerUnit[unitKey(provider, unit)] ?? null;
}

export function toUsd(project: Project, provider: string, usage: Usage): number | null {
  if (usage.usd != null) return usage.usd;
  const rate = usdRate(project, provider, usage.unit);
  return rate == null ? null : usage.amount * rate;
}

/** Write one ledger row for the current session (skips zero-cost calls). */
export function recordCost(
  project: Project,
  entry: { provider: string; op: string; genId?: string; assetId?: string; usage: Usage | undefined }
): LedgerEntry | undefined {
  const u = entry.usage;
  if (!u || !(u.amount > 0)) return undefined;
  return project.db().addCost({
    sessionId: project.sessionId(),
    provider: entry.provider,
    op: entry.op,
    genId: entry.genId,
    assetId: entry.assetId,
    amount: u.amount,
    unit: u.unit,
    usd: toUsd(project, entry.provider, u),
    estimated: !!u.estimated || (u.unit !== 'usd' && u.usd == null),
    note: u.note,
  });
}

export type BudgetStatus = {
  sessionId: string;
  session: { usd: number; units: Record<string, number>; calls: number };
  allTime: { usd: number; units: Record<string, number>; calls: number };
  caps: { perSessionUsd?: number; perSessionUnits: Record<string, number> };
  /** caps already reached this session */
  exceeded: string[];
};

export function budgetStatus(project: Project): BudgetStatus {
  const db = project.db();
  const sessionId = project.sessionId();
  const session = db.spend(sessionId);
  const { perSessionUsd, perSessionUnits } = project.config().budgets;
  const exceeded: string[] = [];
  if (perSessionUsd != null && session.usd >= perSessionUsd) {
    exceeded.push(`perSessionUsd ($${session.usd.toFixed(2)} of $${perSessionUsd})`);
  }
  for (const [key, cap] of Object.entries(perSessionUnits)) {
    const used = session.units[key] ?? 0;
    if (used >= cap) exceeded.push(`${key} (${round(used)} of ${cap})`);
  }
  return { sessionId, session, allTime: db.spend(), caps: { perSessionUsd, perSessionUnits }, exceeded };
}

/**
 * Refuse a paid call when this session's spend has reached a cap, or when a
 * known up-front estimate would push it over. Providers report most costs only
 * after the fact, so the last call in a session can overshoot a little.
 */
export function assertBudget(project: Project, provider: string, estimate?: Usage): void {
  const status = budgetStatus(project);
  const { perSessionUsd, perSessionUnits } = status.caps;
  const problems: string[] = [];
  if (perSessionUsd != null) {
    const extra = estimate ? toUsd(project, provider, estimate) ?? 0 : 0;
    if (status.session.usd + extra > perSessionUsd || status.session.usd >= perSessionUsd) {
      problems.push(
        `session spend $${status.session.usd.toFixed(2)}${extra ? ` + ~$${extra.toFixed(2)} for this call` : ''} would exceed budgets.perSessionUsd ($${perSessionUsd})`
      );
    }
  }
  for (const [key, cap] of Object.entries(perSessionUnits)) {
    if (!key.startsWith(`${provider}:`)) continue;
    const used = status.session.units[key] ?? 0;
    const extra = estimate && unitKey(provider, estimate.unit) === key ? estimate.amount : 0;
    if (used >= cap || used + extra > cap) {
      problems.push(`${key}: ${round(used)} used${extra ? ` + ${round(extra)} for this call` : ''}, cap ${cap}`);
    }
  }
  if (problems.length) {
    throw new BudgetError(
      `Budget reached for this session: ${problems.join('; ')}. ` +
        'Raise the cap with project_config_update (budgets.perSessionUsd / budgets.perSessionUnits) or restart the MCP server to start a new session.'
    );
  }
}

function round(n: number) {
  return Math.round(n * 1000) / 1000;
}
