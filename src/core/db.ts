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

export type JobKind = 'character' | 'animation' | 'image' | 'rotation' | 'edit' | 'remove-background' | 'layers' | 'tileset' | 'skeleton' | 'proxy' | 'depth';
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
  /** tileset: PixelLab's tileset id (GET /tilesets/{id} holds the tiles) and the terrain names to give them */
  tilesetId?: string;
  terrains?: string[];
  /** layers: the image that was decomposed (a project-relative path or frame reference) and its size, which every layer is brought to */
  source?: { file: string; width: number; height: number };
  /** layers: how many were asked for */
  layerCount?: number;
  /** depth: the hash of the frame it was asked for, and that frame's size */
  depth?: { hash: string; width: number; height: number };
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
};

export type HumanKind = 'pick' | 'review' | 'mask' | 'pose';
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
        `INSERT INTO ledger (time, session_id, provider, op, gen_id, asset_id, amount, unit, usd, estimated, note)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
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
        e.note ?? null
      );
    return { ...e, id: Number(r.lastInsertRowid), time };
  }

  ledger(filter: { sessionId?: string; limit?: number } = {}): LedgerEntry[] {
    const rows = (
      filter.sessionId
        ? this.db.prepare('SELECT * FROM ledger WHERE session_id = ? ORDER BY id DESC LIMIT ?').all(filter.sessionId, filter.limit ?? 500)
        : this.db.prepare('SELECT * FROM ledger ORDER BY id DESC LIMIT ?').all(filter.limit ?? 500)
    ) as Row[];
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

  /** Spend totals: USD (estimated where needed) and raw amounts per "<provider>:<unit>" */
  spend(sessionId?: string): { usd: number; units: Record<string, number>; calls: number } {
    const rows = (
      sessionId
        ? this.db
            .prepare('SELECT provider, unit, SUM(amount) a, SUM(COALESCE(usd, 0)) u, COUNT(*) n FROM ledger WHERE session_id = ? GROUP BY provider, unit')
            .all(sessionId)
        : this.db.prepare('SELECT provider, unit, SUM(amount) a, SUM(COALESCE(usd, 0)) u, COUNT(*) n FROM ledger GROUP BY provider, unit').all()
    ) as Row[];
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

  /** Mark a request finished. Returns false if it was no longer pending. */
  finishRequest(id: string, status: Exclude<HumanStatus, 'pending'>, result?: Record<string, unknown>): boolean {
    const r = this.db
      .prepare(`UPDATE human_requests SET status = ?, result = ?, updated_at = ? WHERE id = ? AND status = 'pending'`)
      .run(status, result ? JSON.stringify(result) : null, now(), id);
    return Number(r.changes) > 0;
  }
}
