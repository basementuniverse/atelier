import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  AssetRecord,
  ProjectConfig,
  StyleGuide,
  type AnimationSpec,
} from './schema.js';
import { defaultMirror, resolveDirections } from './directions.js';

export type FrameStage = 'raw' | 'frames';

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
};

export type PendingOp = {
  id: string;
  kind: 'character' | 'animation';
  provider: 'pixellab';
  createdAt: string;
  animation?: string;
  /** provider direction name per job id */
  jobs: { jobId: string; direction?: string }[];
  characterId?: string;
  frameCount?: number;
  keepFirstFrame?: boolean;
  request: unknown;
};

export const ART_DIR = 'art';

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
    out[k] = v === null ? undefined : deepMerge(out[k], v);
  }
  return out as T;
}

export class Project {
  readonly root: string;
  readonly art: string;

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
  stageDir(id: string, stage: FrameStage, animation: string, direction: string) {
    return path.join(this.assetDir(id), stage, animation, direction);
  }
  sourcesDir(id: string, genId: string) {
    return path.join(this.assetDir(id), 'sources', genId);
  }
  /** Path relative to the project root, for display */
  rel(p: string) {
    return path.relative(this.root, p) || '.';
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
  }): { created: string[] } {
    const created: string[] = [];
    const name = opts.name ?? path.basename(this.root);
    if (!fs.existsSync(this.configFile)) {
      writeJson(this.configFile, ProjectConfig.parse({ name }));
      created.push(this.rel(this.configFile));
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
    if (!fs.existsSync(gitignore)) {
      // Provider downloads can be large; keep them out of git by default.
      fs.writeFileSync(gitignore, '# Atelier\nassets/*/sources/\n');
      created.push(this.rel(gitignore));
    }
    return { created };
  }

  config(): ProjectConfig {
    this.assertInitialised();
    return ProjectConfig.parse(readJson(this.configFile));
  }

  styleGuide(): StyleGuide {
    this.assertInitialised();
    return StyleGuide.parse(readJson(this.styleGuideFile));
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
    mirror?: boolean | Record<string, string>;
    animations?: Record<string, Partial<AnimationSpec> & { frames: number }>;
  }): AssetRecord {
    this.assertInitialised();
    if (this.hasAsset(input.id)) throw new Error(`Asset "${input.id}" already exists`);
    const directions = resolveDirections(input.directions ?? '4');
    const baselineY = input.baselineY ?? input.canvas.height - Math.max(2, Math.round(input.canvas.height / 16));
    const pivot = input.pivot ?? { x: Math.floor(input.canvas.width / 2), y: baselineY };
    const mirror =
      input.mirror === false
        ? {}
        : typeof input.mirror === 'object'
          ? input.mirror
          : defaultMirror(directions);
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

  // ---------------------------------------------------------------------------
  // Frames
  // ---------------------------------------------------------------------------

  /** Animations present on disk for a stage → directions → frame files */
  framesOnDisk(id: string, stage: FrameStage): Record<string, Record<string, string[]>> {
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

  listFrameFiles(id: string, stage: FrameStage, animation: string, direction: string): string[] {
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
    stage: FrameStage,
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

  // ---------------------------------------------------------------------------
  // Pending provider jobs
  // ---------------------------------------------------------------------------

  pendingFile(id: string) {
    return path.join(this.assetDir(id), 'pending.json');
  }

  pending(id: string): PendingOp[] {
    const f = this.pendingFile(id);
    return fs.existsSync(f) ? readJson<PendingOp[]>(f) : [];
  }

  setPending(id: string, ops: PendingOp[]): void {
    const f = this.pendingFile(id);
    if (ops.length === 0) fs.rmSync(f, { force: true });
    else writeJson(f, ops);
  }

  // ---------------------------------------------------------------------------
  // Provenance
  // ---------------------------------------------------------------------------

  record(entry: Omit<ProvenanceEntry, 'id' | 'time'> & { id?: string }): ProvenanceEntry {
    const full: ProvenanceEntry = {
      ...entry,
      id: entry.id ?? newId(entry.provider ? 'gen' : 'op'),
      time: new Date().toISOString(),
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
