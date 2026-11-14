import fs from 'node:fs';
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
  entry: { provider: string; op: string; genId?: string; assetId?: string; usage: Usage | undefined; task?: string }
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
    task: entry.task ?? project.taskFor(entry.assetId),
  });
}

/** Local midnight today, as an ISO time: per-day caps count from here */
export function dayStart(now = new Date()): string {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate()).toISOString();
}

/** What a task's claims have spent so far, from the ledger */
export function taskSpend(project: Project, task: string) {
  return project.db().spend({ task });
}

type Spend = { usd: number; units: Record<string, number>; calls: number };

export type BudgetStatus = {
  sessionId: string;
  session: Spend;
  today: Spend;
  allTime: Spend;
  caps: { perSessionUsd?: number; perSessionUnits: Record<string, number>; perDayUsd?: number; perDayUnits: Record<string, number> };
  /** a run of the task queue in this session, with its budget */
  run?: { startedAt: string; budgetUsd: number; spent: Spend };
  /** caps already reached this session */
  exceeded: string[];
};

export function budgetStatus(project: Project): BudgetStatus {
  const db = project.db();
  const sessionId = project.sessionId();
  const session = db.spend(sessionId);
  const today = db.spend({ since: dayStart() });
  const { perSessionUsd, perSessionUnits, perDayUsd, perDayUnits } = project.config().budgets;
  const exceeded: string[] = [];
  if (perSessionUsd != null && session.usd >= perSessionUsd) {
    exceeded.push(`perSessionUsd ($${session.usd.toFixed(2)} of $${perSessionUsd})`);
  }
  for (const [key, cap] of Object.entries(perSessionUnits)) {
    const used = session.units[key] ?? 0;
    if (used >= cap) exceeded.push(`${key} (${round(used)} of ${cap})`);
  }
  if (perDayUsd != null && today.usd >= perDayUsd) exceeded.push(`perDayUsd ($${today.usd.toFixed(2)} of $${perDayUsd} today)`);
  for (const [key, cap] of Object.entries(perDayUnits)) {
    const used = today.units[key] ?? 0;
    if (used >= cap) exceeded.push(`${key} per day (${round(used)} of ${cap} today)`);
  }
  const run = project.run && { ...project.run, spent: db.spend({ sessionId, since: project.run.startedAt }) };
  if (run && run.spent.usd >= run.budgetUsd) exceeded.push(`the run's budget ($${run.spent.usd.toFixed(2)} of $${run.budgetUsd})`);
  return { sessionId, session, today, allTime: db.spend(), caps: { perSessionUsd, perSessionUnits, perDayUsd, perDayUnits }, run, exceeded };
}

/** The task a claim is held for and its cap, when one applies to this asset */
function taskCap(project: Project, assetId?: string): { task: string; maxUsd: number } | undefined {
  const task = project.taskFor(assetId);
  if (!task) return undefined;
  try {
    const t = JSON.parse(fs.readFileSync(project.taskFile(task), 'utf8')) as { policy?: { maxUsd?: number } };
    return t.policy?.maxUsd != null ? { task, maxUsd: t.policy.maxUsd } : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Refuse a paid call when this session's spend has reached a cap, or when a
 * known up-front estimate would push it over. Providers report most costs only
 * after the fact, so the last call in a session can overshoot a little.
 */
export function assertBudget(project: Project, provider: string, estimate?: Usage, assetId?: string): void {
  const status = budgetStatus(project);
  const { perSessionUsd, perSessionUnits, perDayUsd, perDayUnits } = status.caps;
  const problems: string[] = [];
  const extra = estimate ? toUsd(project, provider, estimate) ?? 0 : 0;
  const forCall = extra ? ` + ~$${extra.toFixed(2)} for this call` : '';
  let fix =
    'Raise the cap with project_config_update (budgets.perSessionUsd / budgets.perSessionUnits) or restart the MCP server to start a new session.';
  if (perSessionUsd != null) {
    if (status.session.usd + extra > perSessionUsd || status.session.usd >= perSessionUsd) {
      problems.push(`session spend $${status.session.usd.toFixed(2)}${forCall} would exceed budgets.perSessionUsd ($${perSessionUsd})`);
    }
  }
  const unitCaps = (caps: Record<string, number>, spent: Record<string, number>, label: string) => {
    for (const [key, cap] of Object.entries(caps)) {
      if (!key.startsWith(`${provider}:`)) continue;
      const used = spent[key] ?? 0;
      const more = estimate && unitKey(provider, estimate.unit) === key ? estimate.amount : 0;
      if (used >= cap || used + more > cap) problems.push(`${key}${label}: ${round(used)} used${more ? ` + ${round(more)} for this call` : ''}, cap ${cap}`);
    }
  };
  unitCaps(perSessionUnits, status.session.units, '');
  const before = problems.length;
  if (perDayUsd != null && (status.today.usd + extra > perDayUsd || status.today.usd >= perDayUsd)) {
    problems.push(`today's spend $${status.today.usd.toFixed(2)}${forCall} would exceed budgets.perDayUsd ($${perDayUsd})`);
  }
  unitCaps(perDayUnits, status.today.units, ' today');
  if (problems.length > before) {
    fix = 'The per-day caps count the whole day, across restarts: raise budgets.perDayUsd / perDayUnits with project_config_update, or wait until tomorrow.';
  }
  if (status.run && (status.run.spent.usd + extra > status.run.budgetUsd || status.run.spent.usd >= status.run.budgetUsd)) {
    problems.push(`this run has spent $${status.run.spent.usd.toFixed(2)}${forCall}, over its budget of $${status.run.budgetUsd}`);
    fix = 'Stop submitting for this run and report what was left undone; the user can start another run with a bigger budget.';
  }
  const cap = taskCap(project, assetId);
  if (cap) {
    const spent = taskSpend(project, cap.task).usd;
    if (spent + extra > cap.maxUsd || spent >= cap.maxUsd) {
      problems.push(`task ${cap.task} has spent $${spent.toFixed(2)}${forCall}, over its policy.maxUsd of $${cap.maxUsd}`);
      fix = `Leave the task: task_update { id: "${cap.task}", block: "<what more it needs and roughly what it would cost>" }, then move on.`;
    }
  }
  if (problems.length) throw new BudgetError(`Budget reached: ${problems.join('; ')}. ${fix}`);
}

function round(n: number) {
  return Math.round(n * 1000) / 1000;
}
