import fs from 'node:fs';
import path from 'node:path';
import type { Project } from './project.js';
import { newId } from './project.js';
import { Task, TaskKind, TaskMode, TaskScope, TaskStatus, type ThreadEntry } from './schema.js';
import { listGenerations } from './revert.js';
import { taskSpend } from './costs.js';
import { z } from 'zod';

/**
 * The task queue (Phase 5): work you ask Claude for, written in the web app
 * and done in a later conversation. The reverse of a human request. Tasks are
 * files (art/tasks/<id>/task.json plus attachments), checked in beside what
 * was made from them, because they are art direction like reviewNotes.
 *
 * Two writers share a task (the web app and a Claude session, possibly in
 * different processes), so every write goes through `mutate`: it re-reads
 * the file, refuses a change based on an older `rev`, bumps `rev`, and writes
 * a temp file renamed into place.
 */

export class TaskConflictError extends Error {}

export type Author = 'you' | 'claude';

/** Statuses a task can be edited in: once Claude holds it, or it's finished, the brief is fixed */
const EDITABLE: TaskStatus[] = ['draft', 'queued', 'blocked'];
/** Open: someone still has to do something */
export const OPEN_STATUSES: TaskStatus[] = ['draft', 'queued', 'claimed', 'review', 'blocked'];

const now = () => new Date().toISOString();

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** A claim counts while its process runs: a crashed session never holds a task */
export function claimLive(task: Pick<Task, 'claim'>): boolean {
  return !!task.claim && alive(task.claim.pid);
}

export function hasTask(project: Project, id: string): boolean {
  try {
    return fs.existsSync(project.taskFile(id));
  } catch {
    return false;
  }
}

export function readTask(project: Project, id: string): Task {
  if (!hasTask(project, id)) throw new Error(`No task ${id}`);
  return Task.parse(JSON.parse(fs.readFileSync(project.taskFile(id), 'utf8')));
}

function writeAtomic(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now().toString(36)}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n');
  fs.renameSync(tmp, file);
}

/**
 * Change a task. `rev` is the revision the change was based on (what the web
 * app loaded); a newer one on disk means someone else wrote in between.
 */
export function mutate(project: Project, id: string, change: (t: Task) => void, opts: { rev?: number } = {}): Task {
  const current = readTask(project, id);
  if (opts.rev !== undefined && opts.rev !== current.rev) {
    throw new TaskConflictError(`Task ${id} changed since it was loaded (rev ${opts.rev}, now ${current.rev}). Reload it and try again.`);
  }
  const next = structuredClone(current);
  change(next);
  next.id = id;
  next.rev = current.rev + 1;
  next.updatedAt = now();
  const parsed = Task.parse(next);
  writeAtomic(project.taskFile(id), parsed);
  return parsed;
}

/** Every task, in queue order: priority (lower first), then oldest first */
export function listTasks(project: Project, filter: { status?: TaskStatus[]; assetId?: string } = {}): Task[] {
  if (!fs.existsSync(project.tasksDir)) return [];
  const out: Task[] = [];
  for (const d of fs.readdirSync(project.tasksDir)) {
    if (!/^tsk_[a-z0-9]+$/.test(d) || !fs.existsSync(path.join(project.tasksDir, d, 'task.json'))) continue;
    let t: Task;
    try {
      t = readTask(project, d);
    } catch {
      continue; // half-written by hand: skip rather than break the queue
    }
    if (filter.status && !filter.status.includes(t.status)) continue;
    if (filter.assetId && t.assetId !== filter.assetId) continue;
    out.push(t);
  }
  return out.sort(queueOrder);
}

export const queueOrder = (a: Task, b: Task) => a.priority - b.priority || a.createdAt.localeCompare(b.createdAt);

export function entry(from: Author, text: string, kind: ThreadEntry['kind'] = 'note'): ThreadEntry {
  return { from, at: now(), text, kind };
}

/** The mode a task runs in: its own, else the project's default */
export function modeOf(project: Project, task: Task): TaskMode {
  return task.policy.mode ?? project.config().tasks.defaultMode;
}

// -----------------------------------------------------------------------------
// Creating and editing (the brief is the user's: Claude only writes the thread and the result)
// -----------------------------------------------------------------------------

export const TaskInput = z.object({
  kind: TaskKind,
  title: z.string().min(1),
  assetId: z.string().optional(),
  scope: TaskScope.optional(),
  instructions: z.string().optional(),
  policy: z.object({ mode: TaskMode.optional(), maxUsd: z.number().nonnegative().optional() }).optional(),
  dependsOn: z.array(z.string()).optional(),
  priority: z.number().optional(),
  status: z.enum(['draft', 'queued']).optional(),
});
export type TaskInput = z.infer<typeof TaskInput>;

/** What a task may say about its asset: the asset exists and the scope names its animations and directions */
function checkScope(project: Project, input: Pick<TaskInput, 'assetId' | 'scope' | 'dependsOn'>, self?: string): void {
  if (input.assetId) {
    if (!project.hasAsset(input.assetId)) throw new Error(`No asset "${input.assetId}"`);
    const asset = project.asset(input.assetId);
    const bad = (input.scope?.directions ?? []).filter(d => !asset.directions.includes(d));
    if (bad.length) throw new Error(`"${asset.id}" has no direction ${bad.join(', ')} (it has ${asset.directions.join(', ')})`);
  } else if (input.scope?.animation || input.scope?.directions?.length) {
    throw new Error('A scope needs an assetId');
  }
  for (const dep of input.dependsOn ?? []) {
    if (dep === self) throw new Error('A task cannot depend on itself');
    if (!hasTask(project, dep)) throw new Error(`dependsOn: no task ${dep}`);
  }
}

export function createTask(project: Project, input: TaskInput, by: Author): Task {
  project.assertInitialised();
  const i = TaskInput.parse(input);
  checkScope(project, i);
  const id = newId('tsk');
  const t = now();
  // a new task goes to the end of the queue
  const last = listTasks(project).reduce((m, x) => Math.max(m, x.priority), -1);
  const task = Task.parse({
    id,
    rev: 0,
    kind: i.kind,
    title: i.title,
    status: i.status ?? 'draft',
    priority: i.priority ?? last + 1,
    createdAt: t,
    updatedAt: t,
    createdBy: by,
    assetId: i.assetId,
    scope: i.scope,
    instructions: i.instructions ?? '',
    policy: i.policy ?? {},
    dependsOn: i.dependsOn ?? [],
  });
  writeAtomic(project.taskFile(id), task);
  project.record({ assetId: task.assetId, op: 'task_create', note: `${id} (${task.kind}, ${task.status}): ${task.title}`, affectsExport: false, task: id });
  return task;
}

/** What the Task page can change while the task is a draft, queued or blocked */
export const TaskPatch = z
  .object({
    kind: TaskKind.optional(),
    title: z.string().min(1).optional(),
    assetId: z.string().nullable().optional(),
    scope: TaskScope.nullable().optional(),
    instructions: z.string().optional(),
    policy: z.object({ mode: TaskMode.nullable().optional(), maxUsd: z.number().nonnegative().nullable().optional() }).strict().optional(),
    dependsOn: z.array(z.string()).optional(),
    priority: z.number().optional(),
    references: z.array(z.string()).optional(),
  })
  .strict();

export function editTask(project: Project, id: string, patch: z.infer<typeof TaskPatch>, rev?: number): Task {
  const p = TaskPatch.parse(patch);
  return mutate(
    project,
    id,
    t => {
      if (!EDITABLE.includes(t.status)) throw new Error(`Task ${id} is ${t.status}: it can only be edited as a draft, queued or blocked`);
      if (p.kind) t.kind = p.kind;
      if (p.title) t.title = p.title;
      if (p.assetId !== undefined) t.assetId = p.assetId ?? undefined;
      if (p.scope !== undefined) t.scope = p.scope ?? undefined;
      if (p.instructions !== undefined) t.instructions = p.instructions;
      if (p.policy) {
        if (p.policy.mode !== undefined) t.policy.mode = p.policy.mode ?? undefined;
        if (p.policy.maxUsd !== undefined) t.policy.maxUsd = p.policy.maxUsd ?? undefined;
      }
      if (p.dependsOn) t.dependsOn = p.dependsOn;
      if (p.priority !== undefined) t.priority = p.priority;
      if (p.references) {
        const missing = p.references.filter(r => !fs.existsSync(path.join(project.taskDir(id), r)));
        if (missing.length) throw new Error(`No file ${missing.join(', ')} in the task`);
        t.attachments.references = p.references;
      }
      checkScope(project, t, id);
    },
    { rev }
  );
}

const IMAGE_DATA_URL = /^data:image\/(png|jpeg|webp);base64,/;

/** Save an image dropped onto the task into its refs/, and list it */
export function addReference(project: Project, id: string, input: { name: string; data: string }, rev?: number): Task {
  const m = IMAGE_DATA_URL.exec(input.data);
  if (!m) throw new Error('A reference must be a PNG, JPEG or WebP data URL');
  const ext = m[1] === 'jpeg' ? 'jpg' : m[1];
  const base = path.basename(input.name).replace(/\.[^.]+$/, '').replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'ref';
  const dir = path.join(project.taskDir(id), 'refs');
  let rel = `refs/${base}.${ext}`;
  for (let n = 2; fs.existsSync(path.join(project.taskDir(id), rel)); n++) rel = `refs/${base}-${n}.${ext}`;
  return mutate(
    project,
    id,
    t => {
      if (!EDITABLE.includes(t.status)) throw new Error(`Task ${id} is ${t.status}: references can only be added before Claude claims it`);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(project.taskDir(id), rel), Buffer.from(input.data.slice(input.data.indexOf(',') + 1), 'base64'));
      t.attachments.references.push(rel);
    },
    { rev }
  );
}

/** Set the queue order: the listed tasks get priorities 0, 1, 2… in that order */
export function reorderTasks(project: Project, ids: string[]): Task[] {
  ids.forEach((id, i) => {
    if (readTask(project, id).priority !== i) mutate(project, id, t => void (t.priority = i));
  });
  return listTasks(project);
}

// -----------------------------------------------------------------------------
// The user's moves (web app)
// -----------------------------------------------------------------------------

export function queueTask(project: Project, id: string, rev?: number): Task {
  return mutate(
    project,
    id,
    t => {
      if (t.status !== 'draft' && t.status !== 'blocked') throw new Error(`Task ${id} is ${t.status}; only a draft or a blocked task can be queued`);
      t.status = 'queued';
    },
    { rev }
  );
}

export function cancelTask(project: Project, id: string, by: Author, note?: string): Task {
  const t = mutate(project, id, t => {
    if (t.status === 'done' || t.status === 'cancelled') throw new Error(`Task ${id} is already ${t.status}`);
    t.status = 'cancelled';
    t.claim = undefined;
    if (note) t.thread.push(entry(by, note, 'status'));
  });
  project.releaseClaim(id);
  return t;
}

/** You accept Claude's result: review → done */
export function acceptTask(project: Project, id: string, note?: string): Task {
  return mutate(project, id, t => {
    if (t.status !== 'review') throw new Error(`Task ${id} is ${t.status}; only a task in review can be accepted`);
    t.status = 'done';
    if (note) t.thread.push(entry('you', note));
  });
}

/** Not right yet: back in the queue, with what to change */
export function reopenTask(project: Project, id: string, note: string): Task {
  if (!note.trim()) throw new Error('Say what still needs changing');
  return mutate(project, id, t => {
    if (t.status !== 'review' && t.status !== 'done') throw new Error(`Task ${id} is ${t.status}; only a finished task can be reopened`);
    t.status = 'queued';
    t.thread.push(entry('you', note, 'reopen'));
  });
}

/** Answer Claude's question: the task goes back in the queue */
export function answerTask(project: Project, id: string, text: string): Task {
  if (!text.trim()) throw new Error('Write an answer first');
  return mutate(project, id, t => {
    if (t.status !== 'blocked') throw new Error(`Task ${id} is ${t.status}, not waiting for an answer`);
    t.status = 'queued';
    t.thread.push(entry('you', text, 'answer'));
  });
}

export function addNote(project: Project, id: string, by: Author, text: string): Task {
  if (!text.trim()) throw new Error('Write something first');
  return mutate(project, id, t => void t.thread.push(entry(by, text)));
}

// -----------------------------------------------------------------------------
// Claude's moves (task_* tools)
// -----------------------------------------------------------------------------

/** The animation/direction pairs a task covers, among those on disk */
export function scopeKeys(project: Project, task: Task): { animation: string; direction: string }[] {
  if (!task.assetId || !project.hasAsset(task.assetId)) return [];
  const asset = project.asset(task.assetId);
  const stage = task.scope?.stage ?? 'frames';
  const onDisk = project.framesOnDisk(asset.id, stage);
  const source = Object.keys(onDisk).length ? onDisk : project.framesOnDisk(asset.id, 'raw');
  const out: { animation: string; direction: string }[] = [];
  for (const animation of Object.keys(source)) {
    if (task.scope?.animation && animation !== task.scope.animation) continue;
    if (!task.scope?.animation && asset.animations[animation]?.derived) continue; // variants follow their source
    for (const direction of asset.directions) {
      if (!source[animation][direction]) continue;
      if (task.scope?.directions?.length && !task.scope.directions.includes(direction)) continue;
      out.push({ animation, direction });
    }
  }
  return out;
}

/** Which stage a task's frames are read from: its scope's, unless that stage is empty */
export function scopeStage(project: Project, task: Task): 'raw' | 'frames' {
  const stage = task.scope?.stage ?? 'frames';
  if (!task.assetId || !project.hasAsset(task.assetId)) return stage;
  return Object.keys(project.framesOnDisk(task.assetId, stage)).length ? stage : 'raw';
}

/** The generation each part of the scope came from, newest first wins: rejecting the result is one asset_revert per entry */
function baselineOf(project: Project, task: Task): Record<string, string> {
  if (!task.assetId || !project.hasAsset(task.assetId)) return {};
  const gens = listGenerations(project, task.assetId);
  const out: Record<string, string> = {};
  for (const { animation, direction } of scopeKeys(project, task)) {
    const key = `${animation}/${direction}`;
    const g = gens.find(g => g.restores.some(r => r === key || r.startsWith(`${key} `) || r.startsWith(`${key}:`)));
    if (g) out[key] = g.genId;
  }
  return out;
}

/** Keep the scope's frames as they are now, for the before/after sheet */
function snapshot(project: Project, task: Task): void {
  const dir = project.snapshotDir(task.id);
  fs.rmSync(dir, { recursive: true, force: true });
  if (!task.assetId || !project.hasAsset(task.assetId)) return;
  const stage = scopeStage(project, task);
  for (const { animation, direction } of scopeKeys(project, task)) {
    const files = project.listFrameFiles(task.assetId, stage, animation, direction);
    const out = path.join(dir, animation, direction);
    fs.mkdirSync(out, { recursive: true });
    for (const f of files) fs.copyFileSync(f, path.join(out, path.basename(f)));
  }
}

/** Frames from the snapshot taken at the claim */
export function snapshotFrames(project: Project, taskId: string, animation: string, direction: string): string[] {
  const dir = path.join(project.snapshotDir(taskId), animation, direction);
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter(f => /^\d+\.png$/.test(f)).sort().map(f => path.join(dir, f));
}

export type ClaimResult = { task: Task; warnings: string[] };

/**
 * Claim a queued task for this session: records the baseline, snapshots the
 * scope's frames and starts tagging provenance and ledger rows with the task.
 * Refused while another live session holds it, or while a task it depends on
 * isn't finished.
 */
export function claimTask(project: Project, id: string): ClaimResult {
  const session = project.sessionId();
  const warnings: string[] = [];
  const before = readTask(project, id);
  const ours = before.claim?.session === session;
  if (before.status === 'claimed' && !ours && claimLive(before)) {
    throw new Error(`Task ${id} is claimed by another running session (pid ${before.claim!.pid}, since ${before.claim!.at}). Skip it.`);
  }
  if (before.status !== 'queued' && before.status !== 'claimed') {
    throw new Error(`Task ${id} is ${before.status}; only queued tasks can be claimed${before.status === 'draft' ? ' (the user hasn\'t queued it yet)' : ''}`);
  }
  const unmet = before.dependsOn.filter(d => !hasTask(project, d) || !['review', 'done'].includes(readTask(project, d).status));
  if (unmet.length) throw new Error(`Task ${id} depends on ${unmet.join(', ')}, which ${unmet.length > 1 ? "aren't" : "isn't"} finished yet`);
  if (before.status === 'claimed' && !ours) warnings.push(`It was claimed by a session that has stopped (pid ${before.claim?.pid}); taken over.`);
  const task = mutate(project, id, t => {
    t.status = 'claimed';
    t.claim = { session, pid: process.pid, at: now() };
    if (!ours || !t.baseline) t.baseline = baselineOf(project, t);
  });
  if (!ours) snapshot(project, task);
  project.holdClaim(id, task.assetId);
  if (task.assetId && !project.hasAsset(task.assetId)) warnings.push(`Asset "${task.assetId}" doesn't exist yet.`);
  return { task, warnings };
}

function assertHeld(project: Project, t: Task): void {
  if (t.status !== 'claimed' || t.claim?.session !== project.sessionId()) {
    throw new Error(`Task ${t.id} is ${t.status}${t.status === 'claimed' ? ' by another session' : ''}: claim it with task_claim first`);
  }
}

/** Generations and human requests made under a task's claims, from provenance and the request rows */
function madeFor(project: Project, id: string): { generations: string[]; requests: string[] } {
  const generations = project
    .provenance()
    .filter(e => e.task === id && e.provider)
    .map(e => e.id);
  const requests = project
    .db()
    .requests({ limit: 500 })
    .filter(r => r.payload.task === id)
    .map(r => r.id)
    .reverse();
  return { generations, requests };
}

export type TaskUpdate = {
  /** a note in the thread */
  message?: string;
  /** a question for the user: the task is blocked until they answer, and the claim is let go */
  block?: string;
  /** a plan and estimate (plan mode): written in the thread, then the task is blocked for the go-ahead */
  plan?: string;
  /** give the task back to the queue unfinished */
  release?: boolean;
};

export function updateTask(project: Project, id: string, u: TaskUpdate): Task {
  const asked = [u.block, u.plan].filter(Boolean).length;
  if (asked > 1) throw new Error('Give block or plan, not both');
  if (asked && u.release) throw new Error('A blocked task is already released: give block (or plan) or release, not both');
  const task = mutate(project, id, t => {
    if (u.block || u.plan || u.release) assertHeld(project, t);
    if (u.message) t.thread.push(entry('claude', u.message));
    if (u.plan) t.thread.push(entry('claude', u.plan, 'plan'));
    if (u.block) t.thread.push(entry('claude', u.block, 'question'));
    if (u.block || u.plan) {
      t.status = 'blocked';
      t.claim = undefined;
    } else if (u.release) {
      t.status = 'queued';
      t.claim = undefined;
    }
  });
  if (task.status !== 'claimed') project.releaseClaim(id);
  return task;
}

export function completeTask(project: Project, id: string, input: { summary: string; generations?: string[]; requests?: string[] }): Task {
  const made = madeFor(project, id);
  const spend = taskSpend(project, id);
  const hasRate = project.db().ledger({ task: id }).every(r => r.usd != null);
  const task = mutate(project, id, t => {
    assertHeld(project, t);
    t.status = 'review';
    t.claim = undefined;
    t.result = {
      summary: input.summary,
      generations: [...new Set([...(t.result?.generations ?? []), ...made.generations, ...(input.generations ?? [])])],
      requests: [...new Set([...made.requests, ...(input.requests ?? [])])],
      usd: hasRate ? Math.round(spend.usd * 10000) / 10000 : null,
      units: spend.units,
      at: now(),
    };
    t.thread.push(entry('claude', input.summary, 'status'));
  });
  project.releaseClaim(id);
  return task;
}

// -----------------------------------------------------------------------------
// Request changes with no conversation waiting
// -----------------------------------------------------------------------------

/** A review's notes, turned into a queued edit task so the feedback isn't lost */
export function taskFromReview(project: Project, opts: { assetId: string; notes: string; requestId: string }): Task {
  const task = createTask(
    project,
    {
      kind: 'edit',
      title: `Changes to ${opts.assetId}: ${opts.notes.length > 60 ? opts.notes.slice(0, 57) + '…' : opts.notes}`,
      assetId: opts.assetId,
      instructions: opts.notes,
      status: 'queued',
    },
    'you'
  );
  return mutate(project, task.id, t => void (t.fromRequest = opts.requestId));
}
