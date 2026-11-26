import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { newId, type Project } from './project.js';
import type { AssetRecord } from './schema.js';
import type { ProviderName } from './env.js';
import { DEFAULT_STAND_ANIMATION, ensureAnimation, fitForAsset, runOp, type LayerInfo, type OpResult } from './pipeline.js';
import { primaryDirection } from './generate.js';
import { readFrameRef } from './references.js';
import type { Providers } from '../providers/registry.js';
import { ReplicateClient } from '../providers/replicate.js';
import { blank, blit, decode, encode, imageSize, resize, type Rgba } from '../image/raw.js';
import { cropObject, findObjects, type FindObjectsOptions, type FoundObject } from '../image/objects.js';
import { contactSheet, type ContactRow } from '../image/sheet.js';
import { referenceFromCrop } from './refsheets.js';

/**
 * Taking a mockup apart: decompose_layers splits an image into RGBA layers
 * (a provider call), extract_objects cuts the objects out of a layer (local,
 * free) into new prop assets or into candidates for an existing asset.
 *
 * A mockup lives in a 'scene' asset: one direction ('default'), its canvas the
 * image's size, the image itself at raw/stand/default. Layer sets go to
 * assets/<scene>/layers/<genId>/ with a layers.json index, full-size and
 * aligned with the source, so objects keep their place in the scene.
 */

export type LayerSet = {
  genId: string;
  dir: string;
  source?: { file: string; width: number; height: number };
  createdAt?: string;
  /** a whole mockup matted into one layer (Phase 17) */
  matte?: boolean;
  layers: LayerInfo[];
};

export function listLayerSets(project: Project, assetId: string): LayerSet[] {
  const base = path.join(project.assetDir(assetId), 'layers');
  if (!fs.existsSync(base)) return [];
  return fs
    .readdirSync(base)
    .sort()
    .flatMap(genId => {
      const index = path.join(base, genId, 'layers.json');
      if (!fs.existsSync(index)) return [];
      const data = JSON.parse(fs.readFileSync(index, 'utf8')) as Omit<LayerSet, 'dir'>;
      return [{ ...data, genId, dir: path.join(base, genId) }];
    });
}

/** A scene asset for a mockup image, unless one with this id exists already */
export async function ensureSceneAsset(project: Project, opts: { assetId: string; image: string; description?: string }): Promise<AssetRecord> {
  if (project.hasAsset(opts.assetId)) return project.asset(opts.assetId);
  const file = path.resolve(project.root, opts.image);
  if (!opts.image) throw new Error(`No asset "${opts.assetId}" and no image to make it from: pass image (a PNG path)`);
  if (!fs.existsSync(file)) throw new Error(`No asset "${opts.assetId}" and no image at ${opts.image}`);
  const png = await sharp(file).ensureAlpha().png().toBuffer();
  const size = await imageSize(png);
  const scale = project.styleGuide().resolution.workingScale;
  project.createAsset({
    id: opts.assetId,
    kind: 'scene',
    description: opts.description ?? `scene mockup (${path.basename(file)})`,
    canvas: { width: Math.max(1, Math.round(size.width / scale)), height: Math.max(1, Math.round(size.height / scale)) },
    directions: ['default'],
    mirror: 'generate',
  });
  project.writeFrames(opts.assetId, 'raw', DEFAULT_STAND_ANIMATION, 'default', [png]);
  ensureAnimation(project, opts.assetId, DEFAULT_STAND_ANIMATION, 1);
  project.record({ assetId: opts.assetId, op: 'scene_import', note: `${size.width}×${size.height} from ${project.rel(file)}` });
  return project.asset(opts.assetId);
}

/** The image a layer or object operation works on: a frame reference, "layers:<genId>/<n>", or a path */
export function resolveImage(project: Project, asset: AssetRecord, ref?: string): { png: Buffer; file: string; label: string; origin?: string } {
  if (ref?.startsWith('layers:')) {
    const m = ref.match(/^layers:(?:([^/]+)\/)?(\d+)$/);
    if (!m) throw new Error(`Layer references look like "layers:<genId>/<n>" or "layers:<n>" (latest set): ${ref}`);
    const sets = listLayerSets(project, asset.id);
    const set = m[1] ? sets.find(s => s.genId === m[1]) : sets[sets.length - 1];
    if (!set) throw new Error(m[1] ? `No layer set ${m[1]} for "${asset.id}"` : `"${asset.id}" has no layers yet. Run decompose_layers first.`);
    const layer = set.layers.find(l => l.index === Number(m[2]));
    if (!layer) throw new Error(`Layer ${m[2]} doesn't exist (1–${set.layers.length})`);
    const file = path.resolve(project.root, layer.file);
    return { png: fs.readFileSync(file), file: project.rel(file), label: `layer ${layer.index}`, origin: set.source?.file };
  }
  if (ref) {
    const png = readFrameRef(project, asset, ref);
    return { png, file: ref, label: ref };
  }
  const anim = asset.defaultAnimation ?? DEFAULT_STAND_ANIMATION;
  const dir = primaryDirection(asset);
  const file = project.listFrameFiles(asset.id, 'raw', anim, dir)[0];
  if (!file) throw new Error(`"${asset.id}" has no raw/${anim}/${dir} image. Pass image.`);
  return { png: fs.readFileSync(file), file: project.rel(file), label: `raw:${anim}/${dir}` };
}

/** A copy that fits in max × max (for review sheets of large images) */
export async function thumbnail(png: Buffer, max: number, smooth: boolean): Promise<Buffer> {
  const { width, height } = await imageSize(png);
  if (width <= max && height <= max) return png;
  return sharp(png).resize(max, max, { fit: 'inside', kernel: smooth ? 'lanczos3' : 'nearest' }).png().toBuffer();
}

// -----------------------------------------------------------------------------
// decompose_layers
// -----------------------------------------------------------------------------

export type DecomposeOptions = {
  assetId: string;
  /** frame reference or path; required when the asset doesn't exist (it becomes a scene asset) */
  image?: string;
  /** 2–8, default 4 */
  layers?: number;
  /**
   * What the image shows (default: the asset description; the model captions it
   * if empty). This decides the split: list every object to get one per layer.
   */
  description?: string;
  seed?: number;
  provider?: ProviderName;
  timeoutSec?: number;
};

export async function decomposeLayers(project: Project, providers: Providers, opts: DecomposeOptions): Promise<OpResult> {
  const existed = project.hasAsset(opts.assetId);
  const asset = existed
    ? project.asset(opts.assetId)
    : await ensureSceneAsset(project, { assetId: opts.assetId, image: opts.image ?? '', description: opts.description });
  // a new scene asset already holds the image at raw/stand/default
  const source = resolveImage(project, asset, existed ? opts.image : undefined);
  const png = await sharp(source.png).ensureAlpha().png().toBuffer();
  const size = await imageSize(png);
  const provider = providers.choose(project, 'layers', opts.provider);
  const layers = Math.max(2, Math.min(8, opts.layers ?? 4));
  const description = opts.description ?? (asset.kind === 'scene' && /^scene mockup \(/.test(asset.description) ? undefined : asset.description);
  const req = { image: png, layers, description, seed: opts.seed };
  return runOp(project, providers, {
    asset,
    provider,
    op: 'decompose_layers',
    kind: 'layers',
    target: { stage: 'layers' },
    timeoutSec: opts.timeoutSec ?? 300,
    estimate: provider instanceof ReplicateClient ? provider.estimate(provider.style.layersModel, ReplicateClient.layersInput(req, provider.style), layers) : undefined,
    note: `${source.label} → ${layers} layers`,
    extra: { source: { file: source.file, width: size.width, height: size.height }, layerCount: layers },
    submit: () => provider.decomposeLayers!(req),
  });
}

/** A review sheet of one layer set: one row, layer thumbnails captioned with their coverage */
export async function layerSheet(project: Project, assetId: string, genId?: string): Promise<Buffer> {
  const sets = listLayerSets(project, assetId);
  const set = genId ? sets.find(s => s.genId === genId) : sets[sets.length - 1];
  if (!set) throw new Error(`No layers for "${assetId}"`);
  const smooth = project.styleGuide().render !== 'pixel';
  const frames = await Promise.all(set.layers.map(l => thumbnail(fs.readFileSync(path.resolve(project.root, l.file)), 220, smooth)));
  return contactSheet(
    [{ label: set.genId, note: `${set.layers.length} layers`, frames, captions: set.layers.map(l => `${l.index}: ${Math.round(l.coverage * 100)}%`) }],
    { title: `${assetId} — layers`, maxWidth: 1400, smooth }
  );
}

// -----------------------------------------------------------------------------
// extract_objects
// -----------------------------------------------------------------------------

export type ExtractOptions = FindObjectsOptions & {
  assetId: string;
  /** frame references, "layers:<genId>/<n>" / "layers:<n>", or paths. Default: every layer of the latest set, else the asset's image */
  sources?: string[];
  /**
   * 'assets' (default): one new prop asset per object; 'candidates': crops fitted to targetAssetId's
   * canvas, to pick from; 'references': one reference asset per object, kept as drawn (art direction, not exported)
   */
  into?: 'assets' | 'candidates' | 'references';
  targetAssetId?: string;
  /** new asset ids: names[i] for the i-th object, else <prefix>-01, -02… (default prefix: <assetId>-obj) */
  names?: string[];
  prefix?: string;
  /** canvas pixels left around each new prop (default 2) */
  padding?: number;
  /** mockup px → working px, when the mockup was drawn bigger or smaller than the game (default 1) */
  scale?: number;
  /** keep objects that cover most of the image (default false) */
  includeBackground?: boolean;
  /** objects with a smaller share of solid pixels are glows, shadows or ghosts of other layers (default 0.25; 0 keeps them) */
  minSolid?: number;
  /** list what would be extracted, without writing anything */
  dryRun?: boolean;
  /** keep only these objects (1-based, in the order a dry run lists them; names then go with them in this order) */
  only?: number[];
};

export type ExtractedObject = {
  label: string;
  source: string;
  /** box in the source image */
  bbox: { left: number; top: number; right: number; bottom: number };
  area: number;
  assetId?: string;
  candidate?: number;
};

export type ExtractResult = {
  objects: ExtractedObject[];
  skipped: { label: string; reason: string }[];
  /** candidate set id when into = 'candidates' */
  candidates?: string;
  sheet?: Buffer;
  /** one PNG per object, at most 160 px (the sheet's cells), for the object picker widget */
  thumbnails?: Buffer[];
};

function nextIds(project: Project, prefix: string, count: number, names: string[] = []): string[] {
  const ids: string[] = [];
  let n = 1;
  for (let i = 0; i < count; i++) {
    if (names[i]) {
      if (project.hasAsset(names[i]) || ids.includes(names[i])) throw new Error(`Asset "${names[i]}" already exists`);
      ids.push(names[i]);
      continue;
    }
    let id: string;
    do id = `${prefix}-${String(n++).padStart(2, '0')}`;
    while (project.hasAsset(id) || ids.includes(id) || names.includes(id));
    ids.push(id);
  }
  return ids;
}

/** A prop's raw frame: the crop on a working canvas with `padding` around it, standing on the baseline */
async function propFrame(project: Project, crop: Rgba, padding: number, scale: number) {
  const style = project.styleGuide();
  const ws = style.resolution.workingScale;
  let img = crop;
  if (scale !== 1) {
    const kernel = style.render === 'pixel' ? 'nearest' : 'lanczos3';
    img = await resize(crop, Math.max(1, Math.round(crop.width * scale)), Math.max(1, Math.round(crop.height * scale)), kernel);
  }
  const canvas = { width: Math.ceil(img.width / ws) + 2 * padding, height: Math.ceil(img.height / ws) + 2 * padding };
  const baselineY = canvas.height - 1 - padding;
  const pivot = { x: Math.floor(canvas.width / 2), y: baselineY };
  const work = blank(Math.round(canvas.width * ws), Math.round(canvas.height * ws));
  blit(img, work, Math.round((work.width - img.width) / 2), Math.round((baselineY + 1) * ws) - img.height, 0);
  return { canvas, baselineY, pivot, png: await encode(work) };
}

/** Share of two objects' pixels that they have in common */
function overlap(a: FoundObject, b: FoundObject): number {
  const seen = new Set(a.pixels);
  const both = b.pixels.reduce((n, p) => n + (seen.has(p) ? 1 : 0), 0);
  return both / (a.pixels.length + b.pixels.length - both);
}

/** Mean colour difference from the source over an object's solid pixels: how faithful this copy of it is */
function distanceFrom(source: Rgba, layer: Rgba, obj: FoundObject): number {
  let sum = 0;
  let n = 0;
  for (const p of obj.pixels) {
    if (layer.data[p * 4 + 3] < 200) continue;
    n++;
    for (let c = 0; c < 3; c++) sum += Math.abs(layer.data[p * 4 + c] - source.data[p * 4 + c]);
  }
  return n ? sum / n / 3 : Infinity;
}

/** Two objects with this much of their pixels in common are the same thing, drawn on two layers */
const SAME_OBJECT = 0.6;

export async function extractObjects(project: Project, opts: ExtractOptions): Promise<ExtractResult> {
  const asset = project.asset(opts.assetId);
  const into = opts.into ?? 'assets';
  const target = into === 'candidates' ? project.asset(opts.targetAssetId ?? '') : undefined;
  if (into === 'candidates' && !opts.targetAssetId) throw new Error('into "candidates" needs targetAssetId');

  let sources = opts.sources;
  if (!sources?.length) {
    const latest = listLayerSets(project, asset.id).pop();
    sources = latest ? latest.layers.map(l => `layers:${latest.genId}/${l.index}`) : [''];
  }

  const found: { label: string; source: string; crop: Rgba; found: FoundObject; distance: number; obj: ExtractedObject }[] = [];
  const skipped: ExtractResult['skipped'] = [];
  const minSolid = opts.minSolid ?? 0.25;
  const origins = new Map<string, Rgba>();
  for (const ref of sources) {
    const src = resolveImage(project, asset, ref || undefined);
    const img = await decode(src.png);
    if (src.origin && !origins.has(src.origin)) origins.set(src.origin, await decode(readFrameRef(project, asset, src.origin)));
    const origin = src.origin ? origins.get(src.origin) : undefined;
    const objects = findObjects(img, opts);
    if (!objects.length) skipped.push({ label: src.label, reason: 'no objects' });
    objects.forEach((o, i) => {
      const label = `${src.label} #${i + 1}`;
      if (o.background && !opts.includeBackground) {
        skipped.push({ label, reason: `background (covers ${o.bbox.right - o.bbox.left + 1}×${o.bbox.bottom - o.bbox.top + 1} of ${img.width}×${img.height}; raise maxShare if it's an object)` });
        return;
      }
      if (o.solid < minSolid) {
        skipped.push({ label, reason: `faint (${Math.round(o.solid * 100)}% solid: a glow, a shadow or a ghost of another layer; lower minSolid to keep it)` });
        return;
      }
      const distance = origin && origin.width === img.width && origin.height === img.height ? distanceFrom(origin, img, o) : Infinity;
      found.push({ label, source: src.label, crop: cropObject(img, o), found: o, distance, obj: { label, source: ref || src.label, bbox: o.bbox, area: o.area } });
    });
  }
  // the model can draw one object on two layers: keep the copy closest to the source, or else the first
  for (let i = 0; i < found.length; i++) {
    for (let j = i + 1; j < found.length; j++) {
      if (found[i].source === found[j].source || overlap(found[i].found, found[j].found) < SAME_OBJECT) continue;
      const drop = found[j].distance < found[i].distance ? i : j;
      skipped.push({ label: found[drop].label, reason: `the same object as ${found[drop === i ? j : i].label}, further from the source` });
      found.splice(drop, 1);
      i--;
      break;
    }
  }

  if (opts.only) {
    const keep = new Set(opts.only);
    const missing = opts.only.filter(n => n < 1 || n > found.length);
    if (missing.length) throw new Error(`No object ${missing.join(', ')}: there are ${found.length} (run with dryRun to list them)`);
    for (let i = found.length - 1; i >= 0; i--) {
      if (keep.has(i + 1)) continue;
      skipped.push({ label: found[i].label, reason: 'not chosen' });
      found.splice(i, 1);
    }
  }

  const smooth = project.styleGuide().render !== 'pixel';
  const result: ExtractResult = { objects: found.map(f => f.obj), skipped };

  if (!opts.dryRun && found.length && into === 'assets') {
    const ids = nextIds(project, opts.prefix ?? `${asset.id}-obj`, found.length, opts.names);
    for (const [i, f] of found.entries()) {
      const frame = await propFrame(project, f.crop, opts.padding ?? 2, opts.scale ?? 1);
      project.createAsset({
        id: ids[i],
        kind: 'prop',
        description: `object from ${asset.id} (${f.label})`,
        canvas: frame.canvas,
        pivot: frame.pivot,
        baselineY: frame.baselineY,
        directions: ['default'],
        mirror: 'generate',
      });
      project.writeFrames(ids[i], 'raw', DEFAULT_STAND_ANIMATION, 'default', [frame.png]);
      ensureAnimation(project, ids[i], DEFAULT_STAND_ANIMATION, 1);
      const b = f.obj.bbox;
      project.record({
        assetId: ids[i],
        op: 'extract_objects',
        note: `${asset.id} ${f.label}: ${b.right - b.left + 1}×${b.bottom - b.top + 1} at (${b.left}, ${b.top})`,
      });
      f.obj.assetId = ids[i];
      // where it stood (Phase 17): its pivot at the middle of its box's bottom edge; drawn back to front by that edge
      project.replaceAsset(
        ids[i],
        a =>
          void (a.placement = {
            scene: asset.id,
            bbox: { left: b.left, top: b.top, width: b.right - b.left + 1, height: b.bottom - b.top + 1 },
            x: (b.left + b.right + 1) / 2,
            y: b.bottom + 1,
            scale: opts.scale ?? 1,
            z: b.bottom + 1,
            source: f.obj.source,
          }),
        'placement'
      );
    }
    project.record({ assetId: asset.id, op: 'extract_objects', note: `${found.length} object(s) → ${ids.join(', ')}`, affectsExport: false });
  }

  if (!opts.dryRun && found.length && into === 'references') {
    const ids = nextIds(project, opts.prefix ?? `${asset.id}-ref`, found.length, opts.names);
    for (const [i, f] of found.entries()) {
      await referenceFromCrop(project, ids[i], `cut from ${asset.id} (${f.label})`, f.crop, `ref:${asset.id}`);
      const b = f.obj.bbox;
      project.record({ assetId: ids[i], op: 'extract_objects', note: `${asset.id} ${f.label}: ${b.right - b.left + 1}×${b.bottom - b.top + 1} at (${b.left}, ${b.top})`, affectsExport: false });
      f.obj.assetId = ids[i];
    }
    project.record({ assetId: asset.id, op: 'extract_objects', note: `${found.length} object(s) → references ${ids.join(', ')}`, affectsExport: false });
  }

  if (!opts.dryRun && found.length && into === 'candidates' && target) {
    const setId = newId('gen');
    const dir = project.candidatesDir(target.id, setId);
    fs.mkdirSync(dir, { recursive: true });
    for (const [i, f] of found.entries()) {
      fs.writeFileSync(path.join(dir, `${String(i + 1).padStart(2, '0')}.png`), await fitForAsset(project, target, await encode(f.crop)));
      f.obj.candidate = i + 1;
    }
    fs.writeFileSync(
      path.join(dir, 'target.json'),
      JSON.stringify({ stage: 'candidates', animation: DEFAULT_STAND_ANIMATION, direction: primaryDirection(target), provider: 'local', kind: 'extract' }, null, 2)
    );
    project.record({ assetId: target.id, op: 'extract_objects', note: `${found.length} candidate(s) from ${asset.id} → candidates/${setId}`, affectsExport: false });
    result.candidates = setId;
  }

  if (found.length) {
    const frames = await Promise.all(found.map(async f => thumbnail(await encode(f.crop), 160, smooth)));
    result.thumbnails = frames;
    const rows: ContactRow[] = [];
    for (let i = 0; i < frames.length; i += 8) {
      const slice = found.slice(i, i + 8);
      rows.push({
        label: `objects ${i + 1}–${i + slice.length}`,
        note: opts.dryRun ? 'dry run' : into,
        frames: frames.slice(i, i + 8),
        captions: slice.map(f => f.obj.assetId ?? (f.obj.candidate ? `#${f.obj.candidate}` : f.label)),
      });
    }
    result.sheet = await contactSheet(rows, { title: `${asset.id} — objects`, maxWidth: 1400, smooth });
  }
  return result;
}
