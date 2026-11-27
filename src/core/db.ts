import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import type { DatabaseSync } from 'node:sqlite';
import type { ProviderName } from './env.js';

/**
 * Project-local state that isn't part of the art: the provider job queue, the
 * cost ledger, sessions and human-in-the-loop requests. Lives in
 * art/.atelier/atelier.db (gitignored). Uses node:sqlite, so no native build.
 */

export type JobKind = 'character' | 'animation' | 'image' | 'rotation' | 'edit' | 'remove-background' | 'layers' | 'tileset' | 'skeleton' | 'proxy' | 'depth' | 'reference' | 'model' | 'redraw' | 'motion' | 'body' | 'rig' | 'clip' | 'upscale';
export type JobStatus = 'pending' | 'done' | 'failed' | 'cancelled';

/** Where a job's images go when it finishes */
export type JobTarget = {
  /** raw frames, candidates/<genId>/ for picking later, layers/<genId>/ (full-size, unfitted) or depth/ */
  stage: 'raw' | 'candidates' | 'layers' | 'depth';
  animation?: string;
  direction?: string;
  /** replace one frame (0-based) instead of the whole direction */
  frame?: number;
  /** pre-cut sheets: Ludo returns a sprite sheet per job */
  sheet?: boolean;
};

/** A provider generation that may still be running. Written before polling starts. */
export type PendingOp = {
  id: string;
  kind: JobKind;
  provider: ProviderName;
  createdAt: string;
  animation?: string;
  /** provider direction name per job id */
  jobs: { jobId: string; direction?: string }[];
  characterId?: string;
  animationGroupId?: string;
  /** transfer motion: the animation whose still sets the frames' scale */
  fromAnimation?: string;
  /** transfer motion: take the fps from the length that comes back, which can be far from the one asked for */
  fpsFromResult?: boolean;
  frameCount?: number;
  keepFirstFrame?: boolean;
  request: unknown;
  target?: JobTarget;
  /** the submit response already carried the cost */
  costRecorded?: boolean;
  /** Phase 21, a Ludo sheet made from another: how, and the generation it started from */
  sheetEdit?: { mode: string; of: string };
  /** Phase 21, Ludo views asked for in place of the directions wanted (a rig turned from facing s): view → provider direction */
  viewOf?: Record<string, string>;
  /** Phase 21, upscale_image: the sha256 of the still it enlarges */
  upscaleOf?: string;
  /** tileset: PixelLab's tileset id (GET /tilesets/{id} holds the tiles) and the terrain names to give them */
  tilesetId?: string;
  terrains?: string[];
  /** a chained tileset (Phase 17): the terrain it shares with an earlier set, whose pure tile it keeps */
  chain?: { from: string; terrain: string };
  /** /create-tiles-pro (Phase 17): its id, and the names its tiles get */
  tilesPro?: { id: string; base: string; shape: string };
  /** layers: the image that was decomposed (a project-relative path or frame reference) and its size, which every layer is brought to */
  source?: { file: string; width: number; height: number };
  /** layers: how many were asked for */
  layerCount?: number;
  /** a whole mockup matted into one layer (extract_objects { matte }, Phase 17) */
  matte?: boolean;
  /** depth: the hash of the frame it was asked for, and that frame's size */
  depth?: { hash: string; width: number; height: number };
  /** the task this op was submitted for (Phase 5), so a cost recorded when it's collected is tagged too */
  task?: string;
  /** model (Phase 7): the provider's model name, the hash of the image and the direction it was made from */
  model3d?: { name: string; fromHash: string; direction: string; tournament?: string; /** a scene's blockout (Phase 17): the props, in mask order, each given its own model */ blockout?: string[] };
  /** rig (Phase 9): what kind of body was rigged */
  rig?: { type: 'humanoid' | 'quadruped' | 'other' };
  /** clip (Phase 9): the clip's name, and what made it */
  clip?: { name: string; preset?: string; prompt?: string; loop: boolean };
  /** motion (Phase 8): Meshy library clips to import, and where to */
  meshy?: { actionIds: number[]; into: 'project' | 'library' };
  /** a still re-posed by name (Ludo /assets/sprite/pose, Phase 18): the pose; its suggested motion prompt goes on the animation */
  pose?: { name: string };
  /** keyframes interpolated by PixelLab (Phase 18): one job a pair of keyframes (sources/<id>/keyframe-<n>.png), the in-betweens put between them */
  interpolation?: { keyframes: number; dropLast?: boolean };
  /** motion from a video (Phase 18): one SAM 3D Body job per frame (each job's direction is frame-<i>), built into this motion */
  video?: { id: string; into: 'project' | 'library'; fps: number; frames: number; file: string; name?: string; smooth?: number; tags?: string[] };
  /** body (Phase 8): the still SAM 3D Body measured, and the sizes to scale its keypoints by */
  body?: { direction: string; width: number; stillWidth: number };
  /** edit: the frame it was made from and its mask are in sources/<id>/ (input-frame.png, input-mask.png), so the result is put back on the frame */
  edit?: { masked: boolean };
  /** redraw (Phase 7): a model render repainted in the asset's style, laid back on the render (sources/<id>/render.png) */
  redraw?: {
    animation: string;
    direction: string;
    width: number;
    height: number;
    /** perImage (Phase 14): where each direction sits in render.png, when it holds several */
    cells?: { direction: string; left: number; top: number; width: number; height: number }[];
    /** PixelLab /image-to-pixelart: placed with nearest scaling */
    pixel?: boolean;
  };
  /**
   * reference: images for a reference asset, kept as drawn (trimmed, never fitted to a canvas).
   * `labels` name them in order; `frame` (0-based) replaces one image; `append` adds after the
   * ones there, else they replace them all; `split` cuts a sheet into its separate figures.
   */
  reference?: { labels: string[]; frame?: number; append?: boolean; split?: boolean };
  /** proxy: which step of the chain this is, and what it was built from (see core/proxy.ts) */
  proxy?: {
    step: 'image' | 'model' | 'stills';
    sourceHash: string;
    model: 'prop' | 'hero';
    redrawn: boolean;
    /** hash of the back image, when one was sent */
    back?: string;
    /** stills: the direction asked of the model → the way the figure faces there (a model can come back turned) */
    turned?: Record<string, string>;
  };
};

export type JobRow = {
  id: string;
  assetId: string;
  provider: string;
  kind: JobKind;
  status: JobStatus;
  createdAt: string;
  updatedAt: string;
  op: PendingOp;
  error?: string;
};

export type CostUnit = 'usd' | 'credits' | 'generations';

export type LedgerEntry = {
  id: number;
  time: string;
  sessionId: string;
  provider: string;
  op: string;
  genId?: string;
  assetId?: string;
  amount: number;
  unit: CostUnit;
  /** estimated USD (null when the unit has no known rate) */
  usd: number | null;
  estimated: boolean;
  note?: string;
  /** the task (tsk_…) a claim was held for when it was spent */
  task?: string;
};

/** A recipe run (Phase 12): running · waiting (on a request or provider jobs) · done · stopped · failed · interrupted */
export type RunStatus = 'running' | 'waiting' | 'done' | 'stopped' | 'failed' | 'interrupted';
export type RunLogEntry = { at: string; step: string; note: string };
export type RecipeRunRow = {
  id: string;
  recipe: string;
  assetId?: string;
  status: RunStatus;
  /** the step to run next (or the one waiting) */
  step: number;
  args: Record<string, unknown>;
  state: Record<string, unknown>;
  log: RunLogEntry[];
  /** "request:<id>" or "jobs:<genId>,…" while waiting */
  waitingOn?: string;
  error?: string;
  task?: string;
  /** the process running it, while running */
  pid?: number;
  createdAt: string;
  updatedAt: string;
};

export type HumanKind = 'pick' | 'review' | 'mask' | 'pose' | 'annotate' | 'look' | 'model';
export type HumanStatus = 'pending' | 'done' | 'cancelled';

export type HumanRequest = {
  id: string;
  kind: HumanKind;
  assetId?: string;
  status: HumanStatus;
  title: string;
  createdAt: string;
  updatedAt: string;
  payload: Record<string, unknown>;
  result?: Record<string, unknown>;
  /** until when a job_wait is polling it: a conversation is waiting for the answer */
  watchedUntil?: string;
};

/** A conversation with the web app's assistant (Phase 15): the API messages as sent, and a paid call waiting for the user */
export type ConversationRow = {
  id: string;
  title: string;
  messages: unknown[];
  pending?: unknown;
  usd: number;
  createdAt: string;
  updatedAt: string;
};

/** An unattended run of the queue (Phase 15): headless Claude Code working through the tasks */
export type WorkRunRow = {
  id: string;
  status: 'running' | 'done' | 'failed' | 'stopped';
  trigger: 'cli' | 'web' | 'schedule';
  budgetUsd: number;
  pid?: number;
  /** progress lines, the last 200 */
  log: { at: string; text: string }[];
  costUsd?: number;
  summary?: string;
  error?: string;
  startedAt: string;
  finishedAt?: string;
};

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  started_at TEXT NOT NULL,
  pid INTEGER
);
CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY,
  asset_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  kind TEXT NOT NULL,
  status TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  op TEXT NOT NULL,
  error TEXT
);
CREATE INDEX IF NOT EXISTS jobs_status ON jobs (status, asset_id);
CREATE TABLE IF NOT EXISTS ledger (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  time TEXT NOT NULL,
  session_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  op TEXT NOT NULL,
  gen_id TEXT,
  asset_id TEXT,
  amount REAL NOT NULL,
  unit TEXT NOT NULL,
  usd REAL,
  estimated INTEGER NOT NULL DEFAULT 0,
  note TEXT
);
CREATE INDEX IF NOT EXISTS ledger_session ON ledger (session_id);
CREATE TABLE IF NOT EXISTS human_requests (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  asset_id TEXT,
  status TEXT NOT NULL,
  title TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  payload TEXT NOT NULL,
  result TEXT
);
CREATE INDEX IF NOT EXISTS human_status ON human_requests (status);
CREATE TABLE IF NOT EXISTS recipe_runs (
  id TEXT PRIMARY KEY,
  recipe TEXT NOT NULL,
  asset_id TEXT,
  status TEXT NOT NULL,
  step INTEGER NOT NULL DEFAULT 0,
  args TEXT NOT NULL,
  state TEXT NOT NULL,
  log TEXT NOT NULL,
  waiting_on TEXT,
  error TEXT,
  task TEXT,
  pid INTEGER,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS recipe_runs_status ON recipe_runs (status);
CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  messages TEXT NOT NULL,
  pending TEXT,
  usd REAL NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS work_runs (
  id TEXT PRIMARY KEY,
  status TEXT NOT NULL,
  trigger TEXT NOT NULL,
  budget_usd REAL NOT NULL,
  pid INTEGER,
  log TEXT NOT NULL,
  cost_usd REAL,
  summary TEXT,
  error TEXT,
  started_at TEXT NOT NULL,
  finished_at TEXT
);
`;

type Row = Record<string, unknown>;
const now = () => new Date().toISOString();
const str = (v: unknown) => (v == null ? undefined : String(v));

export class AtelierDb {
  readonly file: string;
  private readonly db: DatabaseSync;

  constructor(file: string) {
    this.file = file;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    // loaded on first use so the CLI can filter node:sqlite's ExperimentalWarning first
    const sqlite = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');
    this.db = new sqlite.DatabaseSync(file);
    // WAL lets the web app and a CLI command read while the MCP server writes
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
    this.db.exec(SCHEMA);
    this.db.prepare(`INSERT OR IGNORE INTO meta (key, value) VALUES ('schema', '1')`).run();
    this.addColumn('ledger', 'task', 'TEXT');
    this.addColumn('human_requests', 'watched_until', 'TEXT');
    this.db.exec('CREATE INDEX IF NOT EXISTS ledger_task ON ledger (task)');
  }

  /** Columns added after a table was first created (Phase 5) */
  private addColumn(table: string, column: string, type: string): void {
    const cols = this.db.prepare(`PRAGMA table_info(${table})`).all() as Row[];
    if (!cols.some(c => c.name === column)) this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
  }

  close(): void {
    this.db.close();
  }

  // ---------------------------------------------------------------------------
  // Sessions
  // ---------------------------------------------------------------------------

  startSession(id: string): void {
    this.db.prepare('INSERT INTO sessions (id, started_at, pid) VALUES (?, ?, ?)').run(id, now(), process.pid);
  }

  session(id: string): { id: string; startedAt: string } | undefined {
    const r = this.db.prepare('SELECT * FROM sessions WHERE id = ?').get(id) as Row | undefined;
    return r ? { id: String(r.id), startedAt: String(r.started_at) } : undefined;
  }

  // ---------------------------------------------------------------------------
  // Jobs
  // ---------------------------------------------------------------------------

  private toJob(r: Row): JobRow {
    return {
      id: String(r.id),
      assetId: String(r.asset_id),
      provider: String(r.provider),
      kind: r.kind as JobKind,
      status: r.status as JobStatus,
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
      op: JSON.parse(String(r.op)) as PendingOp,
      error: str(r.error),
    };
  }

  /** Insert or replace a pending op */
  putJob(assetId: string, op: PendingOp, status: JobStatus = 'pending', error?: string): void {
    this.db
      .prepare(
        `INSERT INTO jobs (id, asset_id, provider, kind, status, created_at, updated_at, op, error)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET status = excluded.status, updated_at = excluded.updated_at,
           op = excluded.op, error = excluded.error`
      )
      .run(op.id, assetId, op.provider, op.kind, status, op.createdAt ?? now(), now(), JSON.stringify(op), error ?? null);
  }

  setJobStatus(id: string, status: JobStatus, error?: string): void {
    this.db.prepare('UPDATE jobs SET status = ?, error = ?, updated_at = ? WHERE id = ?').run(status, error ?? null, now(), id);
  }

  job(id: string): JobRow | undefined {
    const r = this.db.prepare('SELECT * FROM jobs WHERE id = ?').get(id) as Row | undefined;
    return r ? this.toJob(r) : undefined;
  }

  jobs(filter: { assetId?: string; status?: JobStatus; limit?: number } = {}): JobRow[] {
    const where: string[] = [];
    const args: (string | number)[] = [];
    if (filter.assetId) {
      where.push('asset_id = ?');
      args.push(filter.assetId);
    }
    if (filter.status) {
      where.push('status = ?');
      args.push(filter.status);
    }
    const sql = `SELECT * FROM jobs ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY created_at ${
      filter.status === 'pending' ? 'ASC' : 'DESC'
    } LIMIT ?`;
    return (this.db.prepare(sql).all(...args, filter.limit ?? 200) as Row[]).map(r => this.toJob(r));
  }

  // ---------------------------------------------------------------------------
  // Ledger
  // ---------------------------------------------------------------------------

  addCost(e: Omit<LedgerEntry, 'id' | 'time'>): LedgerEntry {
    const time = now();
    const r = this.db
      .prepare(
        `INSERT INTO ledger (time, session_id, provider, op, gen_id, asset_id, amount, unit, usd, estimated, note, task)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        time,
        e.sessionId,
        e.provider,
        e.op,
        e.genId ?? null,
        e.assetId ?? null,
        e.amount,
        e.unit,
        e.usd,
        e.estimated ? 1 : 0,
        e.note ?? null,
        e.task ?? null
      );
    return { ...e, id: Number(r.lastInsertRowid), time };
  }

  ledger(filter: { sessionId?: string; task?: string; provider?: string; limit?: number } = {}): LedgerEntry[] {
    const where: string[] = [];
    const args: (string | number)[] = [];
    if (filter.sessionId) (where.push('session_id = ?'), args.push(filter.sessionId));
    if (filter.task) (where.push('task = ?'), args.push(filter.task));
    if (filter.provider) (where.push('provider = ?'), args.push(filter.provider));
    const rows = this.db
      .prepare(`SELECT * FROM ledger ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY id DESC LIMIT ?`)
      .all(...args, filter.limit ?? 500) as Row[];
    return rows.map(r => ({
      id: Number(r.id),
      time: String(r.time),
      sessionId: String(r.session_id),
      provider: String(r.provider),
      op: String(r.op),
      genId: str(r.gen_id),
      assetId: str(r.asset_id),
      amount: Number(r.amount),
      unit: r.unit as CostUnit,
      usd: r.usd == null ? null : Number(r.usd),
      estimated: !!r.estimated,
      note: str(r.note),
      task: str(r.task),
    }));
  }

  /** USD spent with one provider (estimated where needed), optionally since an ISO time */
  usdSince(provider: string, since?: string): number {
    const row = (
      since
        ? this.db.prepare('SELECT SUM(COALESCE(usd, 0)) u FROM ledger WHERE provider = ? AND time >= ?').get(provider, since)
        : this.db.prepare('SELECT SUM(COALESCE(usd, 0)) u FROM ledger WHERE provider = ?').get(provider)
    ) as Row | undefined;
    return Number(row?.u ?? 0);
  }

  /**
   * Spend totals: USD (estimated where needed) and raw amounts per "<provider>:<unit>".
   * A string is a session id; an object filters by session, a start time and/or a task.
   */
  spend(filter?: string | { sessionId?: string; since?: string; task?: string }): { usd: number; units: Record<string, number>; calls: number } {
    const f = typeof filter === 'string' ? { sessionId: filter } : (filter ?? {});
    const where: string[] = [];
    const args: string[] = [];
    if (f.sessionId) (where.push('session_id = ?'), args.push(f.sessionId));
    if (f.since) (where.push('time >= ?'), args.push(f.since));
    if (f.task) (where.push('task = ?'), args.push(f.task));
    const rows = this.db
      .prepare(
        `SELECT provider, unit, SUM(amount) a, SUM(COALESCE(usd, 0)) u, COUNT(*) n FROM ledger ${where.length ? `WHERE ${where.join(' AND ')}` : ''} GROUP BY provider, unit`
      )
      .all(...args) as Row[];
    const units: Record<string, number> = {};
    let usd = 0;
    let calls = 0;
    for (const r of rows) {
      units[`${r.provider}:${r.unit}`] = Number(r.a);
      usd += Number(r.u);
      calls += Number(r.n);
    }
    return { usd, units, calls };
  }

  // ---------------------------------------------------------------------------
  // Human requests
  // ---------------------------------------------------------------------------

  private toRequest(r: Row): HumanRequest {
    return {
      id: String(r.id),
      kind: r.kind as HumanKind,
      assetId: str(r.asset_id),
      status: r.status as HumanStatus,
      title: String(r.title),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
      payload: JSON.parse(String(r.payload)),
      result: r.result == null ? undefined : JSON.parse(String(r.result)),
      watchedUntil: str(r.watched_until),
    };
  }

  addRequest(req: { id: string; kind: HumanKind; assetId?: string; title: string; payload: Record<string, unknown> }): HumanRequest {
    const t = now();
    this.db
      .prepare(
        `INSERT INTO human_requests (id, kind, asset_id, status, title, created_at, updated_at, payload)
         VALUES (?, ?, ?, 'pending', ?, ?, ?, ?)`
      )
      .run(req.id, req.kind, req.assetId ?? null, req.title, t, t, JSON.stringify(req.payload));
    return this.request(req.id)!;
  }

  request(id: string): HumanRequest | undefined {
    const r = this.db.prepare('SELECT * FROM human_requests WHERE id = ?').get(id) as Row | undefined;
    return r ? this.toRequest(r) : undefined;
  }

  requests(filter: { status?: HumanStatus; limit?: number } = {}): HumanRequest[] {
    const rows = (
      filter.status
        ? this.db.prepare('SELECT * FROM human_requests WHERE status = ? ORDER BY created_at DESC LIMIT ?').all(filter.status, filter.limit ?? 100)
        : this.db.prepare('SELECT * FROM human_requests ORDER BY created_at DESC LIMIT ?').all(filter.limit ?? 100)
    ) as Row[];
    return rows.map(r => this.toRequest(r));
  }

  /** A job_wait is polling this request until `until`: a conversation is still waiting for the answer */
  watchRequest(id: string, until: string): void {
    this.db.prepare('UPDATE human_requests SET watched_until = ? WHERE id = ?').run(until, id);
  }

  /** Mark a request finished. Returns false if it was no longer pending. */
  finishRequest(id: string, status: Exclude<HumanStatus, 'pending'>, result?: Record<string, unknown>): boolean {
    const r = this.db
      .prepare(`UPDATE human_requests SET status = ?, result = ?, updated_at = ? WHERE id = ? AND status = 'pending'`)
      .run(status, result ? JSON.stringify(result) : null, now(), id);
    return Number(r.changes) > 0;
  }

  // ---------------------------------------------------------------------------
  // The assistant's conversations (Phase 15)
  // ---------------------------------------------------------------------------

  addConversation(id: string, title: string): ConversationRow {
    const t = now();
    this.db.prepare(`INSERT INTO conversations (id, title, messages, usd, created_at, updated_at) VALUES (?, ?, '[]', 0, ?, ?)`).run(id, title, t, t);
    return this.conversation(id)!;
  }

  conversation(id: string): ConversationRow | undefined {
    const r = this.db.prepare('SELECT * FROM conversations WHERE id = ?').get(id) as Row | undefined;
    return r ? this.toConversation(r) : undefined;
  }

  /** Newest first, without their messages */
  conversations(limit = 30): Omit<ConversationRow, 'messages' | 'pending'>[] {
    return (this.db.prepare('SELECT id, title, usd, created_at, updated_at FROM conversations ORDER BY updated_at DESC LIMIT ?').all(limit) as Row[]).map(r => ({
      id: String(r.id),
      title: String(r.title),
      usd: Number(r.usd),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    }));
  }

  updateConversation(id: string, patch: { title?: string; messages?: unknown[]; pending?: unknown | null; addUsd?: number }): void {
    const cols: string[] = [];
    const vals: (string | number | null)[] = [];
    if (patch.title !== undefined) (cols.push('title = ?'), vals.push(patch.title));
    if (patch.messages !== undefined) (cols.push('messages = ?'), vals.push(JSON.stringify(patch.messages)));
    if (patch.pending !== undefined) (cols.push('pending = ?'), vals.push(patch.pending === null ? null : JSON.stringify(patch.pending)));
    if (patch.addUsd) (cols.push('usd = usd + ?'), vals.push(patch.addUsd));
    cols.push('updated_at = ?');
    vals.push(now());
    this.db.prepare(`UPDATE conversations SET ${cols.join(', ')} WHERE id = ?`).run(...vals, id);
  }

  deleteConversation(id: string): void {
    this.db.prepare('DELETE FROM conversations WHERE id = ?').run(id);
  }

  private toConversation(r: Row): ConversationRow {
    return {
      id: String(r.id),
      title: String(r.title),
      messages: JSON.parse(String(r.messages)),
      pending: r.pending == null ? undefined : JSON.parse(String(r.pending)),
      usd: Number(r.usd),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    };
  }

  // ---------------------------------------------------------------------------
  // Unattended runs of the queue (Phase 15)
  // ---------------------------------------------------------------------------

  addWorkRun(run: { id: string; trigger: WorkRunRow['trigger']; budgetUsd: number; pid?: number }): WorkRunRow {
    this.db
      .prepare(`INSERT INTO work_runs (id, status, trigger, budget_usd, pid, log, started_at) VALUES (?, 'running', ?, ?, ?, '[]', ?)`)
      .run(run.id, run.trigger, run.budgetUsd, run.pid ?? null, now());
    return this.workRun(run.id)!;
  }

  workRun(id: string): WorkRunRow | undefined {
    const r = this.db.prepare('SELECT * FROM work_runs WHERE id = ?').get(id) as Row | undefined;
    return r ? this.toWorkRun(r) : undefined;
  }

  workRuns(limit = 20): WorkRunRow[] {
    return (this.db.prepare('SELECT * FROM work_runs ORDER BY started_at DESC LIMIT ?').all(limit) as Row[]).map(r => this.toWorkRun(r));
  }

  updateWorkRun(id: string, patch: Partial<Pick<WorkRunRow, 'status' | 'pid' | 'log' | 'costUsd' | 'summary' | 'error' | 'finishedAt'>>): void {
    const cols: string[] = [];
    const vals: (string | number | null)[] = [];
    const set = (col: string, v: string | number | null) => (cols.push(`${col} = ?`), vals.push(v));
    if (patch.status !== undefined) set('status', patch.status);
    if ('pid' in patch) set('pid', patch.pid ?? null);
    if (patch.log !== undefined) set('log', JSON.stringify(patch.log));
    if ('costUsd' in patch) set('cost_usd', patch.costUsd ?? null);
    if ('summary' in patch) set('summary', patch.summary ?? null);
    if ('error' in patch) set('error', patch.error ?? null);
    if ('finishedAt' in patch) set('finished_at', patch.finishedAt ?? null);
    if (!cols.length) return;
    this.db.prepare(`UPDATE work_runs SET ${cols.join(', ')} WHERE id = ?`).run(...vals, id);
  }

  private toWorkRun(r: Row): WorkRunRow {
    return {
      id: String(r.id),
      status: String(r.status) as WorkRunRow['status'],
      trigger: String(r.trigger) as WorkRunRow['trigger'],
      budgetUsd: Number(r.budget_usd),
      pid: r.pid == null ? undefined : Number(r.pid),
      log: JSON.parse(String(r.log)),
      costUsd: r.cost_usd == null ? undefined : Number(r.cost_usd),
      summary: str(r.summary),
      error: str(r.error),
      startedAt: String(r.started_at),
      finishedAt: str(r.finished_at),
    };
  }

  // ---------------------------------------------------------------------------
  // Recipe runs (Phase 12)
  // ---------------------------------------------------------------------------

  addRun(run: { id: string; recipe: string; assetId?: string; args: Record<string, unknown>; pid: number }): RecipeRunRow {
    const t = now();
    this.db
      .prepare(
        `INSERT INTO recipe_runs (id, recipe, asset_id, status, step, args, state, log, pid, created_at, updated_at)
         VALUES (?, ?, ?, 'running', 0, ?, '{}', '[]', ?, ?, ?)`
      )
      .run(run.id, run.recipe, run.assetId ?? null, JSON.stringify(run.args), run.pid, t, t);
    return this.run(run.id)!;
  }

  run(id: string): RecipeRunRow | undefined {
    const r = this.db.prepare('SELECT * FROM recipe_runs WHERE id = ?').get(id) as Row | undefined;
    return r ? this.toRun(r) : undefined;
  }

  runs(filter: { status?: RunStatus[]; assetId?: string; limit?: number } = {}): RecipeRunRow[] {
    const where: string[] = [];
    const args: (string | number)[] = [];
    if (filter.status?.length) {
      where.push(`status IN (${filter.status.map(() => '?').join(', ')})`);
      args.push(...filter.status);
    }
    if (filter.assetId) {
      where.push('asset_id = ?');
      args.push(filter.assetId);
    }
    const sql = `SELECT * FROM recipe_runs ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY created_at DESC LIMIT ?`;
    return (this.db.prepare(sql).all(...args, filter.limit ?? 100) as Row[]).map(r => this.toRun(r));
  }

  updateRun(id: string, patch: Partial<Pick<RecipeRunRow, 'status' | 'step' | 'state' | 'log' | 'waitingOn' | 'error' | 'pid'>>): void {
    const cols: string[] = [];
    const vals: (string | number | null)[] = [];
    const set = (col: string, v: string | number | null) => {
      cols.push(`${col} = ?`);
      vals.push(v);
    };
    if (patch.status !== undefined) set('status', patch.status);
    if (patch.step !== undefined) set('step', patch.step);
    if (patch.state !== undefined) set('state', JSON.stringify(patch.state));
    if (patch.log !== undefined) set('log', JSON.stringify(patch.log));
    if ('waitingOn' in patch) set('waiting_on', patch.waitingOn ?? null);
    if ('error' in patch) set('error', patch.error ?? null);
    if ('pid' in patch) set('pid', patch.pid ?? null);
    set('updated_at', now());
    this.db.prepare(`UPDATE recipe_runs SET ${cols.join(', ')} WHERE id = ?`).run(...vals, id);
  }

  /** Take a waiting run for this process: false when another process got there first */
  claimRun(id: string, pid: number): boolean {
    const r = this.db.prepare(`UPDATE recipe_runs SET status = 'running', pid = ?, updated_at = ? WHERE id = ? AND status = 'waiting'`).run(pid, now(), id);
    return Number(r.changes) > 0;
  }

  private toRun(r: Row): RecipeRunRow {
    return {
      id: String(r.id),
      recipe: String(r.recipe),
      assetId: str(r.asset_id),
      status: String(r.status) as RunStatus,
      step: Number(r.step),
      args: JSON.parse(String(r.args)),
      state: JSON.parse(String(r.state)),
      log: JSON.parse(String(r.log)),
      waitingOn: str(r.waiting_on),
      error: str(r.error),
      task: str(r.task),
      pid: r.pid == null ? undefined : Number(r.pid),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    };
  }
}
