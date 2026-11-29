import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  AssetRecord,
  DEFAULT_BUDGETS,
  MACHINE_ONLY,
  ProjectConfig,
  Skeleton,
  StyleGuide,
  type AnimationSpec,
} from './schema.js';
import { defaultMirror, resolveDirections } from './directions.js';
import { AtelierDb, type PendingOp } from './db.js';

export type { PendingOp } from './db.js';

export type FrameStage = 'raw' | 'frames';
/**
 * Where frames are stored. 'unmirrored' keeps a provider's real views of
 * directions the asset mirrors (PixelLab always draws every rotation), for the
 * symmetry check and for switching mirroring off without paying again.
 * 'base' keeps the normalised frames before the asset's effects (only when it
 * has some), for walk QA and collision shapes. 'guides' holds the skeleton
 * drawn per frame (skeleton_render_guides).
 */
/** `unlocked`: a kit body's frames before the head lock (Phase 13), which anchors are tracked on */
export type FrameStore = FrameStage | 'unmirrored' | 'base' | 'guides' | 'normals' | 'depth' | 'unlocked' | 'shadow';

export type ProvenanceEntry = {
  id: string;
  time: string;
  assetId?: string;
  op: string;
  provider?: string;
  endpoint?: string;
  request?: unknown;
  outputs?: string[];
  note?: string;
  cost?: unknown;
  /** false for changes that leave exported output as it was (status, notes, QA bookkeeping) */
  affectsExport?: boolean;
  /** the task (tsk_…) this session held a claim for when it did this */
  task?: string;
};

/** Ops a person does in the web app: never tagged with the task Claude is working on */
const UNTAGGED_OPS = new Set(['web_edit', 'web_pose', 'web_motion', 'task_create', 'task_update']);

export const ART_DIR = 'art';

const GITIGNORE_LINES = ['assets/*/sources/', '.atelier/*.db*', '.atelier/snapshots/'];

export function newId(prefix: string): string {
  const t = Date.now().toString(36);
  const r = crypto.randomBytes(3).toString('hex');
  return `${prefix}_${t}${r}`;
}

function readJson<T>(file: string): T {
  return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
}

function writeJson(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n');
}

/** A mirror setting as a target → source map */
export function resolveMirror(m: boolean | 'flip' | 'generate' | Record<string, string>, directions: string[]): Record<string, string> {
  if (m === false || m === 'generate') return {};
  if (m === true || m === 'flip') return defaultMirror(directions);
  for (const [t, src] of Object.entries(m)) {
    if (!directions.includes(t) || !directions.includes(src)) throw new Error(`Mirror ${t} ← ${src}: both must be directions of the asset (${directions.join(', ')})`);
  }
  return m;
}

/** Asset fields whose changes leave the export as it was */
const NO_EXPORT_EFFECT = /^(status|reviewNotes|description|kind|history|provider|rig|references|reference|model|modelHistory|qa|kit\.sweep|drawnAt|review|directionNotes)(\.|$)|^animations\.[^.]+\.(contacts|action|skeleton)$/;

/** Whether changes at these asset paths (from changedPaths) alter the exported output */
export function affectsExport(paths: string[]): boolean {
  return paths.some(p => !NO_EXPORT_EFFECT.test(p));
}

/** Dotted paths (up to three levels) whose values differ between two records */
export function changedPaths(a: unknown, b: unknown, prefix = '', depth = 0): string[] {
  const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
  if (depth < 3 && isObj(a) && isObj(b)) {
    const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])];
    return keys.flatMap(k => changedPaths(a[k], b[k], prefix ? `${prefix}.${k}` : k, depth + 1));
  }
  return JSON.stringify(a) === JSON.stringify(b) ? [] : [prefix];
}

export function deepMerge<T>(base: T, patch: unknown): T {
  if (
    patch === null ||
    typeof patch !== 'object' ||
    Array.isArray(patch) ||
    base === null ||
    typeof base !== 'object' ||
    Array.isArray(base)
  ) {
    return (patch === undefined ? base : patch) as T;
  }
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [k, v] of Object.entries(patch as Record<string, unknown>)) {
    if (v === null) delete out[k];
    else out[k] = deepMerge(out[k], v);
  }
  return out as T;
}

export type ExportState = { exported: false } | { exported: true; exportedAt: string; stale: boolean; changesSince: string[] };

/** Project.exportState from an asset's provenance, for callers that read it once for many assets */
export function exportStateOf(history: ProvenanceEntry[]): ExportState {
  const last = history.map(e => e.op).lastIndexOf('export_asset');
  if (last < 0) return { exported: false };
  const changesSince = history
    .slice(last + 1)
    .filter(e => e.affectsExport !== false && e.op !== 'export_asset')
    .map(e => (e.note ? `${e.op} (${e.note.length > 60 ? e.note.slice(0, 57) + '…' : e.note})` : e.op));
  return { exported: true, exportedAt: history[last].time, stale: changesSince.length > 0, changesSince };
}

/** A paid call about to be made, as the spend gate sees it */
export type SpendCall = { provider: string; kind: string; op: string; assetId?: string; estimate?: { amount: number; unit: string; usd?: number } };

export class Project {
  readonly root: string;
  readonly art: string;
  private _db?: AtelierDb;
  private _sessionId?: string;
  /** tasks this session has claimed (newest last), for tagging provenance and the ledger */
  private _claims: { task: string; assetId?: string }[] = [];
  /** a run of the task queue: spend since it started is capped by budgetUsd */
  run?: { startedAt: string; budgetUsd: number };
  /**
   * Called by runOp before anything is sent to a provider (Phase 15): the web
   * app's assistant throws here to ask the user first. Unset, nothing waits.
   */
  spendGate?: (call: SpendCall) => void;

  constructor(root: string) {
    this.root = path.resolve(root);
    this.art = path.join(this.root, ART_DIR);
  }

  // ---------------------------------------------------------------------------
  // Paths
  // ---------------------------------------------------------------------------

  get configFile() {
    return path.join(this.art, 'atelier.json');
  }
  get styleDir() {
    return path.join(this.art, 'style');
  }
  get styleGuideFile() {
    return path.join(this.styleDir, 'style-guide.json');
  }
  get assetsDir() {
    return path.join(this.art, 'assets');
  }
  get internalDir() {
    return path.join(this.art, '.atelier');
  }
  get provenanceFile() {
    return path.join(this.internalDir, 'provenance.jsonl');
  }
  assetDir(id: string) {
    return path.join(this.assetsDir, id);
  }
  assetFile(id: string) {
    return path.join(this.assetDir(id), 'asset.json');
  }
  exportDir() {
    return path.join(this.art, this.config().export.dir);
  }
  stageDir(id: string, stage: FrameStore, animation: string, direction: string) {
    return path.join(this.assetDir(id), stage, animation, direction);
  }
  sourcesDir(id: string, genId: string) {
    return path.join(this.assetDir(id), 'sources', genId);
  }
  candidatesDir(id: string, genId: string) {
    return path.join(this.assetDir(id), 'candidates', genId);
  }
  layersDir(id: string, genId: string) {
    return path.join(this.assetDir(id), 'layers', genId);
  }
  masksDir(id: string) {
    return path.join(this.assetDir(id), 'masks');
  }
  get skeletonsDir() {
    return path.join(this.art, 'skeletons');
  }
  skeletonFile(id: string) {
    return path.join(this.skeletonsDir, `${id}.json`);
  }
  /** task templates (Phase 16), checked in like tasks */
  get templatesDir() {
    return path.join(this.art, 'templates');
  }
  get tasksDir() {
    return path.join(this.art, 'tasks');
  }
  taskDir(id: string) {
    if (!/^tsk_[a-z0-9]+$/.test(id)) throw new Error(`Not a task id: ${id}`);
    return path.join(this.tasksDir, id);
  }
  taskFile(id: string) {
    return path.join(this.taskDir(id), 'task.json');
  }
  /** frames as they were when a task was claimed, for its before/after sheet (gitignored) */
  snapshotDir(taskId: string) {
    return path.join(this.internalDir, 'snapshots', taskId);
  }
  get dbFile() {
    return path.join(this.internalDir, 'atelier.db');
  }
  /** Path relative to the project root, for display and for records: with / on every system, as records travel with the repo */
  rel(p: string) {
    return path.relative(this.root, p).split(path.sep).join('/') || '.';
  }

  // ---------------------------------------------------------------------------
  // Init / config
  // ---------------------------------------------------------------------------

  isInitialised(): boolean {
    return fs.existsSync(this.configFile);
  }

  assertInitialised(): void {
    if (!this.isInitialised()) {
      throw new Error(
        `No Atelier project at ${this.root} (missing ${ART_DIR}/atelier.json). Run project_init first.`
      );
    }
  }

  init(opts: {
    name?: string;
    render?: StyleGuide['render'];
    projection?: StyleGuide['projection'];
    mirror?: ProjectConfig['defaults']['mirror'];
  }): { created: string[] } {
    const created: string[] = [];
    const name = opts.name ?? path.basename(this.root);
    if (!fs.existsSync(this.configFile)) {
      writeJson(this.configFile, ProjectConfig.parse({ name, defaults: { mirror: opts.mirror }, budgets: DEFAULT_BUDGETS }));
      created.push(this.rel(this.configFile));
    } else if (opts.mirror) {
      this.updateConfig({ defaults: { mirror: opts.mirror } });
    }
    if (!fs.existsSync(this.styleGuideFile)) {
      const render = opts.render ?? 'pixel';
      const projection = opts.projection ?? 'three-quarter';
      writeJson(
        this.styleGuideFile,
        StyleGuide.parse({
          name,
          render,
          projection,
          resolution: {
            workingScale: 1,
            downscaleKernel: render === 'pixel' ? 'nearest' : 'lanczos3',
          },
          providerStyle: {
            pixellab: {
              view: projection === 'side' ? 'side' : 'low top-down',
            },
          },
        })
      );
      created.push(this.rel(this.styleGuideFile));
    }
    for (const dir of [
      path.join(this.styleDir, 'refs'),
      this.assetsDir,
      this.internalDir,
    ]) {
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
        created.push(this.rel(dir) + '/');
      }
    }
    const gitignore = path.join(this.art, '.gitignore');
    if (!fs.existsSync(gitignore)) created.push(this.rel(gitignore));
    this.ensureGitignore();
    return { created };
  }

  /** Provider downloads can be large, and the job/ledger DB is local state: keep both out of git. */
  private ensureGitignore(): void {
    const gitignore = path.join(this.art, '.gitignore');
    const current = fs.existsSync(gitignore) ? fs.readFileSync(gitignore, 'utf8') : '# Atelier\n';
    const missing = GITIGNORE_LINES.filter(l => !current.split('\n').includes(l));
    if (missing.length) {
      fs.writeFileSync(gitignore, current.replace(/\n?$/, '\n') + missing.join('\n') + '\n');
    }
  }

  config(): ProjectConfig {
    this.assertInitialised();
    return ProjectConfig.parse(readJson(this.configFile));
  }

  styleGuide(): StyleGuide {
    this.assertInitialised();
    return StyleGuide.parse(readJson(this.styleGuideFile));
  }

  /** Whether an asset's frames are pixel art: the game's style, or a painted asset with pixelate on it */
  isPixelArt(asset: Pick<AssetRecord, 'pixelate'>): boolean {
    return this.styleGuide().render === 'pixel' || !!asset.pixelate;
  }

  /** What atelier.json sets that only the user's own machine may (MACHINE_ONLY): ignored, and worth saying so */
  ignoredSettings(config: unknown = readJson(this.configFile)): string[] {
    const c = config as Record<string, Record<string, unknown> | undefined> | null;
    return MACHINE_ONLY.filter(({ path: [a, b] }) => c?.[a]?.[b] != null).map(({ path: p, instead }) => `${p.join('.')} can't be set in atelier.json: ${instead}`);
  }

  updateConfig(patch: unknown): ProjectConfig {
    const refused = this.ignoredSettings(patch);
    if (refused.length) throw new Error(refused.join('. '));
    const next = ProjectConfig.parse(deepMerge(this.config(), patch));
    writeJson(this.configFile, next);
    return next;
  }

  updateStyleGuide(patch: unknown): StyleGuide {
    const next = StyleGuide.parse(deepMerge(this.styleGuide(), patch));
    writeJson(this.styleGuideFile, next);
    return next;
  }

  // ---------------------------------------------------------------------------
  // Assets
  // ---------------------------------------------------------------------------

  listAssets(): AssetRecord[] {
    if (!fs.existsSync(this.assetsDir)) return [];
    return fs
      .readdirSync(this.assetsDir)
      .filter(d => fs.existsSync(this.assetFile(d)))
      .map(d => this.asset(d));
  }

  hasAsset(id: string): boolean {
    return fs.existsSync(this.assetFile(id));
  }

  asset(id: string): AssetRecord {
    if (!this.hasAsset(id)) throw new Error(`No asset "${id}"`);
    return AssetRecord.parse(readJson(this.assetFile(id)));
  }

  saveAsset(record: AssetRecord): AssetRecord {
    const parsed = AssetRecord.parse(record);
    writeJson(this.assetFile(parsed.id), parsed);
    return parsed;
  }

  createAsset(input: {
    id: string;
    description: string;
    kind?: AssetRecord['kind'];
    canvas: { width: number; height: number };
    pivot?: { x: number; y: number };
    baselineY?: number;
    directions?: string | string[];
    /** true/'flip': east-facing directions are flips; false/'generate': draw all; or a target → source map. Default: atelier.json defaults.mirror */
    mirror?: boolean | 'flip' | 'generate' | Record<string, string>;
    animations?: Record<string, Partial<AnimationSpec> & { frames: number }>;
  }): AssetRecord {
    this.assertInitialised();
    if (this.hasAsset(input.id)) throw new Error(`Asset "${input.id}" already exists`);
    const directions = resolveDirections(input.directions ?? '4');
    const baselineY = input.baselineY ?? input.canvas.height - Math.max(2, Math.round(input.canvas.height / 16));
    const pivot = input.pivot ?? { x: Math.floor(input.canvas.width / 2), y: baselineY };
    const mirror = resolveMirror(input.mirror ?? this.config().defaults.mirror, directions);
    return this.saveAsset(
      AssetRecord.parse({
        id: input.id,
        kind: input.kind ?? 'character',
        description: input.description,
        canvas: input.canvas,
        pivot,
        baselineY,
        directions,
        mirror,
        animations: input.animations ?? {},
      })
    );
  }

  updateAsset(id: string, patch: unknown): AssetRecord {
    const current = this.asset(id);
    const next = AssetRecord.parse(deepMerge(current, patch));
    if (next.id !== id) throw new Error('Asset id cannot be changed');
    return this.saveAsset(next);
  }

  /**
   * An edit made by a person or by Claude (asset_update, the web app): applied,
   * and recorded in provenance only when something actually changed.
   */
  editAsset(id: string, patch: unknown, op: string): { asset: AssetRecord; changed: string[] } {
    const before = this.asset(id);
    const asset = this.updateAsset(id, patch);
    const changed = changedPaths(before, asset);
    if (changed.length) {
      this.record({ assetId: id, op, note: changed.join(', '), affectsExport: affectsExport(changed) });
    }
    return { asset: this.asset(id), changed };
  }

  /**
   * Like editAsset, for values that must be replaced whole rather than
   * deep-merged (an effect, a variant, a collision shape): `change` edits a
   * copy of the record.
   */
  replaceAsset(id: string, change: (asset: AssetRecord) => void, op: string): { asset: AssetRecord; changed: string[] } {
    const before = this.asset(id);
    const next = structuredClone(before);
    change(next);
    if (next.id !== id) throw new Error('Asset id cannot be changed');
    const asset = this.saveAsset(next);
    const changed = changedPaths(before, asset);
    if (changed.length) this.record({ assetId: id, op, note: changed.join(', '), affectsExport: affectsExport(changed) });
    return { asset: this.asset(id), changed };
  }

  /**
   * Whether the asset's export is up to date: anything recorded after the last
   * export_asset that changes the output (frames, geometry, timing) makes it stale.
   */
  exportState(id: string): ExportState {
    return exportStateOf(this.provenance(id));
  }

  // ---------------------------------------------------------------------------
  // Skeletons
  // ---------------------------------------------------------------------------

  listSkeletons(): string[] {
    if (!fs.existsSync(this.skeletonsDir)) return [];
    return fs
      .readdirSync(this.skeletonsDir)
      .filter(f => f.endsWith('.json'))
      .map(f => f.slice(0, -'.json'.length))
      .sort();
  }

  hasSkeleton(id: string): boolean {
    return fs.existsSync(this.skeletonFile(id));
  }

  skeleton(id: string): Skeleton {
    if (!this.hasSkeleton(id)) throw new Error(`No skeleton "${id}". Run skeleton_create first.`);
    return Skeleton.parse(readJson(this.skeletonFile(id)));
  }

  saveSkeleton(skeleton: Skeleton): Skeleton {
    const parsed = Skeleton.parse(skeleton);
    writeJson(this.skeletonFile(parsed.id), parsed);
    return parsed;
  }

  // ---------------------------------------------------------------------------
  // Frames
  // ---------------------------------------------------------------------------

  /** Animations present on disk for a stage → directions → frame files */
  /** A frame store's folder under the asset */
  storeDir(id: string, store: FrameStore): string {
    return path.join(this.assetDir(id), store);
  }

  framesOnDisk(id: string, stage: FrameStore): Record<string, Record<string, string[]>> {
    const base = path.join(this.assetDir(id), stage);
    const out: Record<string, Record<string, string[]>> = {};
    if (!fs.existsSync(base)) return out;
    for (const anim of fs.readdirSync(base)) {
      const animDir = path.join(base, anim);
      if (!fs.statSync(animDir).isDirectory()) continue;
      for (const dir of fs.readdirSync(animDir)) {
        const files = this.listFrameFiles(id, stage, anim, dir);
        if (files.length) {
          out[anim] ??= {};
          out[anim][dir] = files;
        }
      }
    }
    return out;
  }

  listFrameFiles(id: string, stage: FrameStore, animation: string, direction: string): string[] {
    const dir = this.stageDir(id, stage, animation, direction);
    if (!fs.existsSync(dir)) return [];
    return fs
      .readdirSync(dir)
      .filter(f => /^\d+\.png$/.test(f))
      .sort()
      .map(f => path.join(dir, f));
  }

  writeFrames(
    id: string,
    stage: FrameStore,
    animation: string,
    direction: string,
    frames: Buffer[]
  ): string[] {
    const dir = this.stageDir(id, stage, animation, direction);
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    return frames.map((buf, i) => {
      const file = path.join(dir, `${String(i + 1).padStart(4, '0')}.png`);
      fs.writeFileSync(file, buf);
      return file;
    });
  }

  removeFrames(id: string, stage: FrameStore, animation: string, direction: string): void {
    fs.rmSync(this.stageDir(id, stage, animation, direction), { recursive: true, force: true });
  }

  // ---------------------------------------------------------------------------
  // Database: jobs, ledger, sessions, human requests
  // ---------------------------------------------------------------------------

  /** The project's SQLite database, opened on first use. */
  db(): AtelierDb {
    if (!this._db) {
      this.assertInitialised();
      this.ensureGitignore();
      this._db = new AtelierDb(this.dbFile);
      this.migratePendingFiles(this._db);
    }
    return this._db;
  }

  /** One session per Project instance (i.e. per MCP server process or CLI run); budgets apply per session. */
  sessionId(): string {
    if (!this._sessionId) {
      this._sessionId = newId('ses');
      this.db().startSession(this._sessionId);
    }
    return this._sessionId;
  }

  /** Start tagging this session's provenance and ledger rows with a task */
  holdClaim(task: string, assetId?: string): void {
    this._claims = [...this._claims.filter(c => c.task !== task), { task, assetId }];
  }

  releaseClaim(task: string): void {
    this._claims = this._claims.filter(c => c.task !== task);
  }

  /**
   * The task a change to this asset is being made for: the newest claim this
   * session holds on the asset, else its newest claim. A claim released
   * elsewhere (the web app cancelled the task) stops counting at once.
   */
  taskFor(assetId?: string): string | undefined {
    if (!this._claims.length || !this._sessionId) return undefined;
    this._claims = this._claims.filter(c => {
      try {
        const t = readJson<{ status?: string; claim?: { session?: string } }>(this.taskFile(c.task));
        return t.status === 'claimed' && t.claim?.session === this._sessionId;
      } catch {
        return false;
      }
    });
    const mine = this._claims.filter(c => assetId && c.assetId === assetId);
    return (mine.length ? mine : this._claims).at(-1)?.task;
  }

  close(): void {
    this._db?.close();
    this._db = undefined;
  }

  /** Phase 0 kept pending jobs in assets/<id>/pending.json; move them into the jobs table. */
  private migratePendingFiles(db: AtelierDb): void {
    if (!fs.existsSync(this.assetsDir)) return;
    for (const id of fs.readdirSync(this.assetsDir)) {
      const f = path.join(this.assetDir(id), 'pending.json');
      if (!fs.existsSync(f)) continue;
      for (const op of readJson<PendingOp[]>(f)) db.putJob(id, op);
      fs.rmSync(f);
    }
  }

  /** Provider jobs not yet collected for an asset, oldest first */
  pending(id: string): PendingOp[] {
    return this.db()
      .jobs({ assetId: id, status: 'pending' })
      .map(j => j.op);
  }

  addPending(assetId: string, op: PendingOp): void {
    this.db().putJob(assetId, op);
  }

  finishPending(op: PendingOp, status: 'done' | 'failed' | 'cancelled', error?: string): void {
    this.db().setJobStatus(op.id, status, error);
  }

  // ---------------------------------------------------------------------------
  // Provenance
  // ---------------------------------------------------------------------------

  record(entry: Omit<ProvenanceEntry, 'id' | 'time'> & { id?: string }): ProvenanceEntry {
    const task = entry.task ?? (UNTAGGED_OPS.has(entry.op) ? undefined : this.taskFor(entry.assetId));
    const full: ProvenanceEntry = {
      ...entry,
      id: entry.id ?? newId(entry.provider ? 'gen' : 'op'),
      time: new Date().toISOString(),
      ...(task ? { task } : {}),
    };
    fs.mkdirSync(this.internalDir, { recursive: true });
    fs.appendFileSync(this.provenanceFile, JSON.stringify(full) + '\n');
    if (entry.assetId && this.hasAsset(entry.assetId)) {
      const a = this.asset(entry.assetId);
      a.history.push(full.id);
      this.saveAsset(a);
    }
    return full;
  }

  provenance(assetId?: string): ProvenanceEntry[] {
    if (!fs.existsSync(this.provenanceFile)) return [];
    return fs
      .readFileSync(this.provenanceFile, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map(l => JSON.parse(l) as ProvenanceEntry)
      .filter(e => !assetId || e.assetId === assetId);
  }
}
