// Running recipes (Phase 12). A recipe that needs judgement becomes a task (kind 'recipe') for the
// next queue run. One that doesn't runs here: a row in recipe_runs, its steps in order, waiting at a
// human request or at provider jobs still drawing, and carried on by resumeRuns once they're done
// (any process with the project can, and only one does: claimRun). Paid recipes need a perDayUsd cap.
import type { Project } from '../project.js';
import { newId } from '../project.js';
import type { Providers } from '../../providers/registry.js';
import type { RecipeRunRow, RunLogEntry } from '../db.js';
import { collectPending } from '../pipeline.js';
import { alive, createTask } from '../tasks.js';
import { formatEstimate, type Estimate } from '../estimate.js';
import { log } from '../env.js';
import { recipe as recipeOf, type Recipe } from './index.js';
import type { StepOutcome } from './recipe.js';
import type { Task } from '../schema.js';
import { recipeArgs } from '../direction.js';

export class RecipeError extends Error {}

export type RunView = RecipeRunRow & {
  title: string;
  steps: { id: string; title: string; paid: boolean; state: 'done' | 'current' | 'todo' }[];
};

export type StartResult = { kind: 'run'; run: RunView } | { kind: 'task'; task: Task; estimate: Estimate };

const now = () => new Date().toISOString();

/** The recipe's arguments, checked against its inputs, and the asset it's about */
export function parseArgs(r: Recipe, args: unknown): { args: Record<string, unknown>; assetId?: string } {
  const parsed = r.inputs.safeParse(args ?? {});
  if (!parsed.success) throw new RecipeError(`${r.id}: ${parsed.error.issues.map(i => `${i.path.join('.') || 'input'}: ${i.message}`).join('; ')}`);
  const a = parsed.data as Record<string, unknown>;
  return { args: a, assetId: typeof a.assetId === 'string' ? a.assetId : undefined };
}

/** Whether running it on the server would need judgement (a task instead) */
export function needsJudgement(project: Project, r: Recipe, args: Record<string, unknown>): boolean {
  return r.judgement(project, args as never);
}

function checkAsset(project: Project, r: Recipe, assetId?: string) {
  if (!assetId) return;
  if (!project.hasAsset(assetId)) throw new RecipeError(`No asset "${assetId}"`);
  const kind = project.asset(assetId).kind;
  if (r.kinds && !r.kinds.includes(kind)) throw new RecipeError(`${r.title} is for ${r.kinds.join(', ')} assets; "${assetId}" is a ${kind}`);
}

export function viewRun(project: Project, row: RecipeRunRow): RunView {
  let r: Recipe | undefined;
  try {
    r = recipeOf(row.recipe);
  } catch {
    r = undefined;
  }
  const steps = r ? r.steps(project, row.args as never) : [];
  const finished = ['done', 'stopped', 'failed', 'interrupted'].includes(row.status);
  return {
    ...row,
    title: r?.title ?? row.recipe,
    steps: steps.map((s, i) => ({ id: s.id, title: s.title, paid: !!s.paid, state: i < row.step || (finished && row.status === 'done') ? 'done' : i === row.step && !finished ? 'current' : 'todo' })),
  };
}

/**
 * Start a recipe. Judgement → a queued task (returned with its estimate);
 * otherwise a run: a free one runs to its end (or first wait) before this
 * returns, a paid one is started and returned at once, to be watched.
 */
export async function startRecipe(
  project: Project,
  providers: Providers,
  id: string,
  input: unknown,
  opts: { note?: string; has?: (p: Parameters<Providers['has']>[0]) => boolean; /** a task template whose recipe inputs fill in what input leaves out (Phase 16) */ template?: string } = {}
): Promise<StartResult> {
  project.assertInitialised();
  const r = recipeOf(id);
  const { args, assetId } = parseArgs(r, opts.template ? recipeArgs(project, id, opts.template, (input ?? {}) as Record<string, unknown>) : input);
  checkAsset(project, r, assetId);
  const has = opts.has ?? (p => providers.has(p));
  const estimate = r.estimate(project, args as never, has);
  if (needsJudgement(project, r, args)) {
    const task = createTask(
      project,
      {
        kind: 'recipe',
        title: `${r.title}${assetId ? `: ${assetId}` : typeof args.motion === 'string' ? `: ${args.motion}` : ''}`,
        assetId,
        instructions: opts.note ?? '',
        status: 'queued',
        brief: { animations: [], recipe: { id: r.id, args } },
      },
      'you'
    );
    return { kind: 'task', task, estimate };
  }
  const steps = r.steps(project, args as never);
  const paid = steps.some(s => s.paid);
  if (paid && project.config().budgets.perDayUsd === undefined) {
    throw new RecipeError(`${r.title} spends money (${formatEstimate(estimate)}): set a daily cap first (budgets.perDayUsd, on the Settings page) so runs on the server can't overspend.`);
  }
  const row = project.db().addRun({ id: newId('run'), recipe: r.id, assetId, args, pid: process.pid });
  project.record({ assetId, op: 'recipe_run', note: `${row.id}: ${r.id}${assetId ? '' : ` ${JSON.stringify(args)}`}`, affectsExport: false });
  const going = advance(project, providers, row.id);
  if (!paid) await going;
  else going.catch(e => log(`recipe ${row.id}:`, e instanceof Error ? e.message : e));
  return { kind: 'run', run: viewRun(project, project.db().run(row.id)!) };
}

/** Run steps from where the run is until it ends, waits or fails */
async function advance(project: Project, providers: Providers, runId: string, resumed?: { request?: { status: string; result?: Record<string, unknown> } }): Promise<void> {
  const db = project.db();
  let row = db.run(runId)!;
  const r = recipeOf(row.recipe);
  const steps = r.steps(project, row.args as never);
  const state = { ...row.state };
  const logs: RunLogEntry[] = [...row.log];
  const ctx = { project, providers, runId, state };
  const note = (step: string, text: string) => logs.push({ at: now(), step, note: text });
  let step = row.step;
  try {
    if (resumed?.request) {
      const s = steps[step];
      const out = (await s.after?.(ctx, resumed.request)) ?? undefined;
      if (out?.note) note(s.id, out.note);
      if (out?.stop) return finish('stopped', out.stop);
      step++;
    }
    for (; step < steps.length; step++) {
      const s = steps[step];
      db.updateRun(runId, { step, state, log: logs, status: 'running', pid: process.pid });
      const out: StepOutcome = (await s.run(ctx)) ?? {};
      if (out.note) note(s.id, out.note);
      if (out.stop) return finish('stopped', out.stop);
      if (out.waitRequest) {
        db.updateRun(runId, { step, state, log: logs, status: 'waiting', waitingOn: `request:${out.waitRequest}`, pid: undefined });
        return;
      }
      if (out.waitJobs?.length) {
        // the jobs finish into the asset by themselves once collected: the step after this one waits for them
        db.updateRun(runId, { step: step + 1, state, log: logs, status: 'waiting', waitingOn: `jobs:${out.waitJobs.join(',')}`, pid: undefined });
        return;
      }
    }
    finish('done');
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    note(steps[step]?.id ?? 'run', `failed: ${message}`);
    finish('failed', message);
  }

  function finish(status: 'done' | 'stopped' | 'failed', why?: string) {
    if (why && status === 'stopped') note(steps[Math.min(step, steps.length - 1)]?.id ?? 'run', why);
    db.updateRun(runId, { step: status === 'done' ? steps.length : step, state, log: logs, status, waitingOn: undefined, error: status === 'failed' ? why : undefined, pid: undefined });
    row = db.run(runId)!;
    project.record({ assetId: row.assetId, op: 'recipe_run', note: `${runId}: ${r.id} ${status}${why ? `: ${why}` : ''}`, affectsExport: false });
  }
}

/**
 * Carry on waiting runs whose request was answered or whose jobs finished
 * (collecting the jobs' results, which costs nothing more), and mark runs
 * whose process died mid-step as interrupted: a paid step may have sent
 * work, so it is never sent again (job_wait collects what's pending).
 */
export async function resumeRuns(project: Project, providers: Providers): Promise<string[]> {
  if (!project.isInitialised()) return [];
  const db = project.db();
  const resumed: string[] = [];
  for (const row of db.runs({ status: ['running', 'waiting'] })) {
    if (row.status === 'running') {
      if (row.pid && row.pid !== process.pid && !alive(row.pid)) {
        db.updateRun(row.id, { status: 'interrupted', error: 'The process running it stopped. Anything it sent is collected by job_wait; start the recipe again for the rest.', pid: undefined });
      }
      continue;
    }
    const [kind, ref] = (row.waitingOn ?? '').split(/:(.*)/s);
    if (kind === 'request') {
      const req = db.request(ref);
      if (!req || req.status === 'pending') continue;
      if (!db.claimRun(row.id, process.pid)) continue;
      resumed.push(row.id);
      await advance(project, providers, row.id, { request: { status: req.status, result: req.result } });
    } else if (kind === 'jobs') {
      const ids = ref.split(',').filter(Boolean);
      const assetId = row.assetId;
      if (assetId && project.hasAsset(assetId)) {
        const pendingIds = () => project.pending(assetId).filter(p => ids.includes(p.id));
        if (pendingIds().length) await collectPending(project, providers, assetId, 0, ids);
        if (pendingIds().length) continue;
      }
      if (!db.claimRun(row.id, process.pid)) continue;
      resumed.push(row.id);
      advance(project, providers, row.id).catch(e => log(`recipe ${row.id}:`, e instanceof Error ? e.message : e));
    }
  }
  return resumed;
}

export function listRuns(project: Project, filter: { assetId?: string; limit?: number } = {}): RunView[] {
  return project.db().runs(filter).map(r => viewRun(project, r));
}

/** Stop a run that is waiting: nothing more is sent. A running step finishes first. */
export function stopRun(project: Project, id: string): RunView {
  const db = project.db();
  const row = db.run(id);
  if (!row) throw new RecipeError(`No run ${id}`);
  if (row.status !== 'waiting') throw new RecipeError(`Run ${id} is ${row.status}: only a waiting run can be stopped`);
  db.updateRun(id, { status: 'stopped', waitingOn: undefined, log: [...row.log, { at: now(), step: 'run', note: 'stopped by you' }] });
  return viewRun(project, db.run(id)!);
}
