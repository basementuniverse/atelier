import fs from 'node:fs';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import type { Project } from './project.js';
import type { WorkRunRow } from './db.js';
import { ATELIER_ROOT, configDir, getSetting, log } from './env.js';
import { newId } from './project.js';
import { listTasks } from './tasks.js';

/**
 * Unattended runs of the queue (SPEC §12 Phase 15): headless Claude Code
 * (`claude -p`) in the game project, with only Atelier's tools allowed and
 * the complete-queued-tasks protocol as its prompt, within a budget that
 * task_list enforces. Started by `atelier work`, the Work page's Run the queue
 * now, or a daily schedule. Its progress is kept in work_runs.
 */

const LOG_LINES = 200;

/** The claude executable: $ATELIER_CLAUDE, or claude on the PATH. Never from the game's files. */
export function claudePath(): string {
  return getSetting('ATELIER_CLAUDE') ?? 'claude';
}

/**
 * Daily runs are opted into on each machine, in the user's own config folder,
 * so a cloned game can't start one: { "<project root>": "HH:MM" }.
 */
const schedulesFile = () => path.join(configDir(), 'schedules.json');
const projectKey = (project: Project) => fs.realpathSync(project.root);

function readSchedules(): Record<string, string> {
  try {
    const v = JSON.parse(fs.readFileSync(schedulesFile(), 'utf8')) as unknown;
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, string>) : {};
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw new Error(`Can't read ${schedulesFile()}: ${e instanceof Error ? e.message : e}`);
  }
}

/** When this machine runs this project's queue each day (HH:MM, local time), if it does */
export function queueSchedule(project: Project): string | undefined {
  const at = readSchedules()[projectKey(project)];
  return typeof at === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(at) ? at : undefined;
}

export function setQueueSchedule(project: Project, at: string | null): void {
  const { [projectKey(project)]: _, ...all } = readSchedules();
  const file = schedulesFile();
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(at ? { ...all, [projectKey(project)]: at } : all, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

/**
 * How the run reaches Atelier: this install, and nothing else. The game's own
 * .mcp.json and .claude/settings.json (hooks, permissions) could name any
 * program, and headless Claude Code doesn't ask before starting them, so the
 * run loads neither.
 */
export function mcpFor(project: Project): { name: string; args: string[] } {
  const config = { mcpServers: { atelier: { command: process.execPath, args: [path.join(ATELIER_ROOT, 'dist', 'cli.js'), 'mcp', '--project', project.root] } } };
  return { name: 'atelier', args: ['--strict-mcp-config', '--mcp-config', JSON.stringify(config)] };
}

/** Is a process still running? */
function alive(pid: number | undefined): boolean {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Runs, newest first; a run whose process is gone without finishing is marked failed */
export function listWork(project: Project, limit = 20): WorkRunRow[] {
  const db = project.db();
  for (const r of db.workRuns(limit)) {
    if (r.status === 'running' && !children.has(r.id) && !alive(r.pid)) {
      db.updateWorkRun(r.id, { status: 'failed', error: 'interrupted: its process stopped without finishing', finishedAt: new Date().toISOString() });
    }
  }
  return db.workRuns(limit);
}

const children = new Map<string, ChildProcess>();

export type WorkStart = { run: WorkRunRow; done: Promise<WorkRunRow> };

/** Start a run of the queue; `onLine` sees each progress line (the CLI prints them) */
export async function startWork(project: Project, opts: { budgetUsd?: number; trigger: WorkRunRow['trigger']; onLine?: (text: string) => void }): Promise<WorkStart> {
  project.assertInitialised();
  const running = listWork(project, 5).find(r => r.status === 'running');
  if (running) throw new Error(`A run of the queue is already going (${running.id}, started ${running.startedAt}): stop it first.`);
  const ready = listTasks(project, { status: ['queued'] });
  if (!ready.length) throw new Error('Nothing is queued: queue tasks on the Work page first.');
  const budgetUsd = opts.budgetUsd ?? project.config().work.budgetUsd;
  const { queuePrompt } = await import('../mcp/server.js');
  const mcp = mcpFor(project);
  const prompt = `${queuePrompt({ budgetUsd: String(budgetUsd) })}\n\nThis is an unattended run: nobody is watching, so never wait on a human step or ask in chat. Block a task with your question instead.`;
  const args = ['-p', prompt, '--output-format', 'stream-json', '--verbose', '--setting-sources', 'user', '--allowedTools', `mcp__${mcp.name}`, ...mcp.args];
  const id = newId('work');
  const db = project.db();
  const row = db.addWorkRun({ id, trigger: opts.trigger, budgetUsd });
  const lines: WorkRunRow['log'] = [];
  const add = (text: string) => {
    const t = text.length > 400 ? `${text.slice(0, 397)}…` : text;
    lines.push({ at: new Date().toISOString(), text: t });
    if (lines.length > LOG_LINES) lines.splice(0, lines.length - LOG_LINES);
    db.updateWorkRun(id, { log: lines });
    opts.onLine?.(t);
  };
  add(`Started: up to $${budgetUsd} on providers, ${ready.length} task(s) queued (${opts.trigger}).`);

  let child: ChildProcess;
  try {
    child = spawn(claudePath(), args, { cwd: project.root, stdio: ['ignore', 'pipe', 'pipe'], env: process.env });
  } catch (e) {
    db.updateWorkRun(id, { status: 'failed', error: String(e), finishedAt: new Date().toISOString() });
    throw e;
  }
  children.set(id, child);
  db.updateWorkRun(id, { pid: child.pid });

  let buf = '';
  let errTail = '';
  let result: { isError: boolean; text?: string; cost?: number } | undefined;
  child.stdout!.on('data', (chunk: Buffer) => {
    buf += chunk.toString('utf8');
    let nl: number;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      const r = progressOf(line, mcp.name);
      if (r.result) result = r.result;
      for (const t of r.lines) add(t);
    }
  });
  child.stderr!.on('data', (chunk: Buffer) => (errTail = (errTail + chunk.toString('utf8')).slice(-2000)));

  const done = new Promise<WorkRunRow>(resolve => {
    const finish = (code: number | null, error?: string) => {
      children.delete(id);
      const stopped = db.workRun(id)?.status === 'stopped';
      const failed = !stopped && (code !== 0 || !!error || !!result?.isError);
      db.updateWorkRun(id, {
        status: stopped ? 'stopped' : failed ? 'failed' : 'done',
        summary: result?.text,
        costUsd: result?.cost,
        error: failed ? (error ?? (result?.isError ? result.text : undefined) ?? (errTail.trim().split('\n').slice(-3).join(' | ') || `claude exited with ${code}`)) : undefined,
        finishedAt: new Date().toISOString(),
      });
      add(stopped ? 'Stopped.' : failed ? 'Failed.' : 'Finished.');
      resolve(db.workRun(id)!);
    };
    child.on('error', e => finish(null, `couldn't start ${claudePath()}: ${e.message}. Install Claude Code, or set ATELIER_CLAUDE in the .env file.`));
    child.on('close', code => finish(code));
  });
  log(`work: ${id} started (pid ${child.pid})`);
  return { run: db.workRun(id)!, done };
}

/** Stop a run: its process is ended, and the run is kept as stopped */
export function stopWork(project: Project, id: string): WorkRunRow {
  const db = project.db();
  const r = db.workRun(id);
  if (!r) throw new Error(`No run ${id}`);
  if (r.status !== 'running') return r;
  db.updateWorkRun(id, { status: 'stopped' });
  const child = children.get(id);
  if (child) child.kill('SIGTERM');
  else if (alive(r.pid)) process.kill(r.pid!, 'SIGTERM');
  else db.updateWorkRun(id, { finishedAt: new Date().toISOString() });
  return db.workRun(id)!;
}

/** One line of Claude Code's stream-json: what to show of it, and the run's result when it's the last */
export function progressOf(line: string, server: string): { lines: string[]; result?: { isError: boolean; text?: string; cost?: number } } {
  let e: Record<string, any>;
  try {
    e = JSON.parse(line);
  } catch {
    return { lines: [line] };
  }
  const prefix = `mcp__${server}__`;
  if (e.type === 'system' && e.subtype === 'init') return { lines: [`Claude Code ${e.claude_code_version ?? ''} (${e.model ?? 'its default model'}), ${(e.tools ?? []).filter((t: string) => t.startsWith(prefix)).length} Atelier tools`.replace(/\s+/g, ' ')] };
  if (e.type === 'assistant') {
    const out: string[] = [];
    for (const b of e.message?.content ?? []) {
      if (b.type === 'text' && b.text?.trim()) out.push(b.text.trim().split('\n')[0]);
      if (b.type === 'tool_use') {
        const name = String(b.name).replace(prefix, '');
        const id = b.input?.id ?? b.input?.assetId;
        out.push(`→ ${name}${id ? ` ${id}` : ''}`);
      }
    }
    return { lines: out };
  }
  if (e.type === 'user') {
    const errors = (e.message?.content ?? []).filter((b: any) => b.type === 'tool_result' && b.is_error);
    return { lines: errors.map((b: any) => `  ✕ ${(Array.isArray(b.content) ? b.content.map((c: any) => c.text ?? '').join(' ') : String(b.content ?? '')).slice(0, 200)}`) };
  }
  if (e.type === 'result') {
    return { lines: [], result: { isError: !!e.is_error || (e.subtype && e.subtype !== 'success'), text: typeof e.result === 'string' ? e.result : e.subtype, cost: typeof e.total_cost_usd === 'number' ? e.total_cost_usd : undefined } };
  }
  return { lines: [] };
}

/** "HH:MM" today, local time, as a Date */
function todayAt(hhmm: string, now: Date): Date {
  const [h, m] = hhmm.split(':').map(Number);
  return new Date(now.getFullYear(), now.getMonth(), now.getDate(), h, m);
}

/** A scheduled run due now: this machine's queueSchedule passed today, none started by the schedule since, and tasks queued */
export function scheduledRunDue(project: Project, now = new Date()): boolean {
  const at = queueSchedule(project);
  if (!at) return false;
  const due = todayAt(at, now);
  if (now < due) return false;
  if (project.db().workRuns(20).some(r => r.trigger === 'schedule' && new Date(r.startedAt) >= due)) return false;
  return listTasks(project, { status: ['queued'] }).length > 0;
}
