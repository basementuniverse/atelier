import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import type { Project } from './project.js';
import type { AssetRecord, ReferenceInfo } from './schema.js';
import type { PendingOp } from './db.js';
import type { ProviderName } from './env.js';
import { DEFAULT_STAND_ANIMATION, buildPrompt, ensureAnimation, mergeResults, resultsOf, runOp, saveSource, submitEach, type OpResult } from './pipeline.js';
import { FACING } from './generate.js';
import { readLabelledRefs, readStyleReferences, resolveRef } from './references.js';
import { readTask } from './tasks.js';
import { resolveImage, thumbnail } from './layers.js';
import type { Providers } from '../providers/registry.js';
import { OpenAIClient } from '../providers/openai.js';
import type { ImageRequest, JobState, Provider } from '../providers/provider.js';
import { alphaBBox, blank, blit, decode, encode, type Rgba } from '../image/raw.js';
import { cropObject, findObjects } from '../image/objects.js';
import { contactSheet } from '../image/sheet.js';

/**
 * Reference images (kind 'reference'): pictures to work from, not game frames.
 * A cut-out of a prop or a character from a mockup, variations of it, a
 * turnaround or a set of poses. Their images are the frames of
 * raw/stand/default, kept as drawn: trimmed to what's visible and centred on
 * one shared canvas, never fitted or normalised. Labels (`reference.labels`)
 * name them, so "ref:knight/front" points at one. Other assets take them as
 * subject references, per call or standing (`asset.references`).
 */

const DIRECTION = 'default';

/** Lowercase, hyphenated, short: a label usable in "ref:<id>/<label>" */
export function slugLabel(text: string, fallback: string): string {
  const slug = text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/, '');
  return slug || fallback;
}

/** Labels made unique by -2, -3… (a label has to find one image) */
function uniqueLabels(labels: string[]): string[] {
  const seen = new Map<string, number>();
  return labels.map(l => {
    const n = (seen.get(l) ?? 0) + 1;
    seen.set(l, n);
    return n > 1 ? `${l}-${n}` : l;
  });
}

function hasTransparency(img: Rgba): boolean {
  let clear = 0;
  for (let i = 3; i < img.data.length; i += 4) if (img.data[i] < 250) clear++;
  return clear > (img.width * img.height) / 100;
}

/** Cropped to what's visible, plus a margin (an image with no transparency is left alone) */
function trim(img: Rgba, margin = 0.03): Rgba {
  if (!hasTransparency(img)) return img;
  const box = alphaBBox(img, 16);
  if (!box) return img;
  const m = Math.round(Math.max(box.right - box.left, box.bottom - box.top) * margin);
  const left = Math.max(0, box.left - m);
  const top = Math.max(0, box.top - m);
  const right = Math.min(img.width - 1, box.right + m);
  const bottom = Math.min(img.height - 1, box.bottom + m);
  return cropRect(img, { x: left, y: top, width: right - left + 1, height: bottom - top + 1 });
}

function cropRect(img: Rgba, r: { x: number; y: number; width: number; height: number }): Rgba {
  const x0 = Math.max(0, Math.floor(r.x));
  const y0 = Math.max(0, Math.floor(r.y));
  const x1 = Math.min(img.width, Math.ceil(r.x + r.width));
  const y1 = Math.min(img.height, Math.ceil(r.y + r.height));
  if (x1 <= x0 || y1 <= y0) throw new Error(`The box ${Math.round(r.x)},${Math.round(r.y)} ${Math.round(r.width)}×${Math.round(r.height)} is outside the ${img.width}×${img.height} image`);
  const out = blank(x1 - x0, y1 - y0);
  for (let y = y0; y < y1; y++) img.data.copy(out.data, (y - y0) * out.width * 4, (y * img.width + x0) * 4, (y * img.width + x1) * 4);
  return out;
}

/**
 * An opaque image on a flat background (a sheet drawn on white): the
 * background colour keyed out by a flood fill from the edges, so the figures
 * stand apart. Undefined when the edges aren't mostly one colour.
 */
export function keyBackground(img: Rgba, tolerance = 28): Rgba | undefined {
  const { width, height, data } = img;
  const edge: number[] = [];
  for (let x = 0; x < width; x++) edge.push(x, (height - 1) * width + x);
  for (let y = 1; y < height - 1; y++) edge.push(y * width, y * width + width - 1);
  // the most common edge colour, in steps of 8
  const counts = new Map<number, number>();
  for (const p of edge) {
    const k = ((data[p * 4] >> 3) << 10) | ((data[p * 4 + 1] >> 3) << 5) | (data[p * 4 + 2] >> 3);
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  const [key] = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
  const bg = [((key >> 10) & 31) * 8 + 4, ((key >> 5) & 31) * 8 + 4, (key & 31) * 8 + 4];
  const near = (p: number) => Math.abs(data[p * 4] - bg[0]) + Math.abs(data[p * 4 + 1] - bg[1]) + Math.abs(data[p * 4 + 2] - bg[2]) <= tolerance * 3;
  if (edge.filter(near).length < edge.length * 0.6) return undefined;
  const out: Rgba = { width, height, data: Buffer.from(data) };
  const seen = new Uint8Array(width * height);
  const stack = edge.filter(near);
  for (const p of stack) seen[p] = 1;
  while (stack.length) {
    const p = stack.pop()!;
    out.data[p * 4 + 3] = 0;
    const x = p % width;
    const y = (p - x) / width;
    for (const q of [x > 0 ? p - 1 : -1, x < width - 1 ? p + 1 : -1, y > 0 ? p - width : -1, y < height - 1 ? p + width : -1]) {
      if (q < 0 || seen[q] || !near(q)) continue;
      seen[q] = 1;
      stack.push(q);
    }
  }
  return out;
}

/**
 * The separate figures on a sheet, in reading order: rows (figures whose
 * middles share a band) top to bottom, each left to right. A sheet with no
 * transparency has its flat background keyed out first.
 */
export function splitSheet(img: Rgba): Rgba[] {
  const work = hasTransparency(img) ? img : keyBackground(img);
  if (!work) return [img];
  const found = findObjects(work, { maxShare: 0.95 }).filter(o => !o.background && o.solid >= 0.25);
  // ignore crumbs: anything far smaller than the biggest figure
  const biggest = Math.max(0, ...found.map(o => o.area));
  const objects = found.filter(o => o.area >= biggest * 0.05);
  const rows: (typeof objects)[] = [];
  for (const o of [...objects].sort((a, b) => a.bbox.top + a.bbox.bottom - b.bbox.top - b.bbox.bottom)) {
    const mid = (o.bbox.top + o.bbox.bottom) / 2;
    const row = rows.find(r => r.some(p => mid >= p.bbox.top && mid <= p.bbox.bottom));
    if (row) row.push(o);
    else rows.push([o]);
  }
  return rows.flatMap(r => r.sort((a, b) => a.bbox.left - b.bbox.left)).map(o => cropObject(work, o));
}

/** A reference's images now, decoded, with their labels */
async function currentImages(project: Project, asset: AssetRecord): Promise<{ img: Rgba; label: string }[]> {
  const files = project.listFrameFiles(asset.id, 'raw', DEFAULT_STAND_ANIMATION, DIRECTION);
  return Promise.all(files.map(async (f, i) => ({ img: trim(await decode(f), 0), label: asset.reference?.labels[i] || String(i + 1) })));
}

/**
 * Write a reference's images: each centred on one canvas as big as the
 * largest (in whole working pixels), so the viewer, onion skin and marks line
 * up. The canvas follows them.
 */
async function writeImages(project: Project, assetId: string, items: { img: Rgba; label: string }[]): Promise<void> {
  if (!items.length) throw new Error('No images to write');
  const ws = project.styleGuide().resolution.workingScale;
  const cw = Math.max(1, Math.ceil(Math.max(...items.map(i => i.img.width)) / ws));
  const ch = Math.max(1, Math.ceil(Math.max(...items.map(i => i.img.height)) / ws));
  const W = Math.round(cw * ws);
  const H = Math.round(ch * ws);
  const pngs: Buffer[] = [];
  for (const { img } of items) {
    const out = blank(W, H);
    blit(img, out, Math.floor((W - img.width) / 2), Math.floor((H - img.height) / 2), 0);
    pngs.push(await encode(out));
  }
  project.writeFrames(assetId, 'raw', DEFAULT_STAND_ANIMATION, DIRECTION, pngs);
  const baselineY = ch - 1;
  const asset = project.asset(assetId);
  project.saveAsset({
    ...asset,
    canvas: { width: cw, height: ch },
    pivot: { x: Math.floor(cw / 2), y: baselineY },
    baselineY,
    reference: { ...(asset.reference ?? { labels: [] }), labels: uniqueLabels(items.map(i => i.label)) },
  });
  ensureAnimation(project, assetId, DEFAULT_STAND_ANIMATION, pngs.length);
  // the images are a set to look through, not an animation
  project.updateAsset(assetId, { animations: { [DEFAULT_STAND_ANIMATION]: { fps: 1 } } });
}

/**
 * New images for a reference: replace them all, add them (`append`), or
 * replace one (`frame`). `split` cuts one sheet into its figures, labelled
 * from `labels` when the count matches.
 */
export async function placeReference(project: Project, assetId: string, spec: NonNullable<PendingOp['reference']>, pngs: Buffer[]): Promise<string[]> {
  const warnings: string[] = [];
  const asset = project.asset(assetId);
  let images = await Promise.all(pngs.map(decode));
  let labels = spec.labels.slice(0, images.length);
  if (spec.split && images.length === 1) {
    const parts = splitSheet(images[0]);
    if (parts.length > 1) {
      images = parts;
      if (parts.length === spec.labels.length) labels = spec.labels;
      else {
        labels = parts.map((_, i) => String(i + 1));
        if (spec.labels.length) warnings.push(`Asked for ${spec.labels.length} (${spec.labels.join(', ')}) and the sheet has ${parts.length} separate figures, so they're numbered: check the order and set reference.labels with asset_update.`);
      }
    } else {
      labels = [spec.labels.length > 1 ? 'sheet' : (spec.labels[0] ?? 'sheet')];
      warnings.push("Couldn't find separate figures on the sheet (they touch, or the background isn't flat), so it's kept whole. Cut it up with reference_extract and boxes.");
    }
  }
  const fresh = images.map((img, i) => ({ img: trim(img), label: labels[i] || String(i + 1) }));
  let items = fresh;
  if (spec.frame !== undefined || spec.append) {
    const now = await currentImages(project, asset);
    if (spec.frame !== undefined) {
      if (!now[spec.frame]) throw new Error(`"${assetId}" has no image ${spec.frame + 1}`);
      now[spec.frame] = { img: fresh[0].img, label: spec.labels[0] || now[spec.frame].label };
      items = now;
    } else items = [...now, ...fresh];
  }
  await writeImages(project, assetId, items);
  return warnings;
}

/** The pipeline's importer for kind 'reference': images saved to sources/, then placed */
export async function importReferenceOp(project: Project, provider: Provider, assetId: string, op: PendingOp, jobs: JobState[]): Promise<string[]> {
  // background jobs come back in any order: put them in the order they were asked for
  const order = (j: JobState) => {
    const i = op.jobs.findIndex(x => x.jobId === j.id);
    return i < 0 ? Number.MAX_SAFE_INTEGER : i;
  };
  const results = await resultsOf(provider, op, [...jobs].sort((a, b) => order(a) - order(b)));
  if (!results.length) return [`${op.id}: ${provider.name} returned no images`];
  results.forEach((r, i) => saveSource(project, assetId, op.id, `image-${String(i + 1).padStart(2, '0')}.png`, r.png));
  const spec = op.reference ?? { labels: [] };
  // several requests each return an image; one request with n > 1 returns them all
  return placeReference(project, assetId, spec, spec.frame !== undefined ? [results[0].png] : results.map(r => r.png));
}

/** asset_revert: the images a generation saved, placed again */
export function revertReference(project: Project, assetId: string, op: PendingOp, files: string[]): Promise<string[]> {
  return placeReference(project, assetId, op.reference ?? { labels: [] }, files.sort().map(f => fs.readFileSync(f)));
}

/** An empty reference asset, ready for images */
function newReferenceAsset(project: Project, id: string, description: string, reference: Partial<ReferenceInfo>): AssetRecord {
  const asset = project.createAsset({ id, kind: 'reference', description, canvas: { width: 1, height: 1 }, pivot: { x: 0, y: 0 }, baselineY: 0, directions: ['default'], mirror: 'generate' });
  return project.saveAsset({ ...asset, reference: { labels: [], ...reference } });
}

/** A reference to put new images in: a new one, or (with append) an existing reference */
function targetReference(project: Project, id: string, description: string, append: boolean | undefined, reference: Partial<ReferenceInfo>): { asset: AssetRecord; created: boolean } {
  if (!project.hasAsset(id)) return { asset: newReferenceAsset(project, id, description, reference), created: true };
  const asset = project.asset(id);
  if (asset.kind !== 'reference') throw new Error(`"${id}" is a ${asset.kind}, not a reference: pick a new id`);
  const empty = !project.listFrameFiles(id, 'raw', DEFAULT_STAND_ANIMATION, DIRECTION).length;
  if (!append && !empty) throw new Error(`Reference "${id}" exists: pass append: true to add to it, or pick a new id`);
  return { asset, created: false };
}

/** A sheet of a reference's images, captioned with their labels */
export async function referenceSheet(project: Project, assetId: string): Promise<Buffer> {
  const asset = project.asset(assetId);
  const files = project.listFrameFiles(assetId, 'raw', asset.defaultAnimation ?? DEFAULT_STAND_ANIMATION, asset.directions[0]);
  const smooth = project.styleGuide().render !== 'pixel';
  const frames = await Promise.all(files.map(async f => thumbnail(await encode(trim(await decode(f), 0.02)), 240, smooth)));
  const labels = asset.reference?.labels ?? [];
  const rows = [];
  for (let i = 0; i < frames.length; i += 6) {
    rows.push({ label: i ? '' : assetId, note: i ? undefined : asset.description, frames: frames.slice(i, i + 6), captions: frames.slice(i, i + 6).map((_, j) => `${i + j + 1}${labels[i + j] && labels[i + j] !== String(i + j + 1) ? ` ${labels[i + j]}` : ''}`) });
  }
  return contactSheet(rows, { title: `${assetId} — reference`, maxWidth: 1400, smooth });
}

// -----------------------------------------------------------------------------
// reference_create (local, free)
// -----------------------------------------------------------------------------

export type CreateReferenceOptions = {
  id: string;
  description: string;
  /** project-relative image paths (e.g. art/style/refs/mockup.png) or ref: specs */
  images?: string[];
  /** image data (the web app's uploads) */
  pngs?: Buffer[];
  labels?: string[];
  /** cut each image into its separate figures (a sheet on transparency or a flat background) */
  split?: boolean;
  append?: boolean;
};

export async function createReference(project: Project, opts: CreateReferenceOptions): Promise<{ asset: AssetRecord; warnings: string[]; created: boolean }> {
  const sources = opts.images ?? [];
  const inputs: { png: Buffer; label?: string }[] = [];
  for (const src of sources) {
    if (src.startsWith('ref:')) {
      for (const i of resolveRef(project, src)) inputs.push({ png: fs.readFileSync(i.file), label: i.label });
      continue;
    }
    const file = path.resolve(project.root, src);
    if (!fs.existsSync(file)) throw new Error(`No image at ${src}`);
    inputs.push({ png: await sharp(file).ensureAlpha().png().toBuffer(), label: slugLabel(path.basename(src, path.extname(src)), '') || undefined });
  }
  for (const png of opts.pngs ?? []) inputs.push({ png: await sharp(png).ensureAlpha().png().toBuffer() });
  if (!inputs.length) throw new Error('Give images (paths or ref: specs) to make the reference from');
  const { asset, created } = targetReference(project, opts.id, opts.description, opts.append, { made: 'import', from: { sources } });
  const warnings: string[] = [];
  try {
    if (opts.split) {
      // each image split on its own, so labels go to the figures in order
      const parts: { png: Buffer; label: string }[] = [];
      for (const [i, input] of inputs.entries()) {
        const figures = splitSheet(await decode(input.png));
        if (figures.length < 2) warnings.push(`Image ${i + 1}: no separate figures found, kept whole.`);
        for (const f of figures) parts.push({ png: await encode(f), label: '' });
      }
      const labels = parts.map((_, i) => opts.labels?.[i] ?? String((created ? 0 : project.listFrameFiles(asset.id, 'raw', DEFAULT_STAND_ANIMATION, DIRECTION).length) + i + 1));
      if (opts.labels && opts.labels.length !== parts.length) warnings.push(`${opts.labels.length} label(s) for ${parts.length} figure(s): check them.`);
      warnings.push(...(await placeReference(project, asset.id, { labels, append: !created }, parts.map(p => p.png))));
    } else {
      const labels = inputs.map((x, i) => opts.labels?.[i] ?? x.label ?? String(i + 1));
      warnings.push(...(await placeReference(project, asset.id, { labels, append: !created }, inputs.map(x => x.png))));
    }
  } catch (e) {
    if (created) fs.rmSync(project.assetDir(asset.id), { recursive: true, force: true });
    throw e;
  }
  const n = project.asset(asset.id).reference?.labels.length ?? 0;
  project.record({ assetId: asset.id, op: 'reference_create', note: `${n} image(s)${sources.length ? ` from ${sources.join(', ')}` : ''}`, affectsExport: false });
  return { asset: project.asset(asset.id), warnings, created };
}

// -----------------------------------------------------------------------------
// reference_extract
// -----------------------------------------------------------------------------

export type ExtractRegion = { x: number; y: number; width: number; height: number; label?: string };

export type ExtractReferenceOptions = {
  /** the asset to cut from: a scene, a reference, or any asset */
  assetId: string;
  /** the new reference (or an existing one, with append) */
  id: string;
  description?: string;
  /** the image to cut from: a frame reference ("raw:stand/default/2"), "layers:<genId>/<n>" or a path (default: the asset's first image) */
  image?: string;
  /** boxes in that image's pixels, each one image of the reference */
  regions?: ExtractRegion[];
  /** a mask the image's size, white = keep: a path, or the PNG itself */
  mask?: string;
  maskPng?: Buffer;
  /** take the boxes and the mask from a task's markup (its box marks, or only these ids) */
  taskId?: string;
  marks?: number[];
  /** px of the image kept around each box (default 0) */
  padding?: number;
  /**
   * none (default, free): the crops as they are. background: the provider's background
   * removal on each. redraw: each drawn again on its own from the crop, whole, on
   * transparency (paid: an image per crop).
   */
  cleanup?: 'none' | 'background' | 'redraw';
  /** for redraw: added to the prompt */
  prompt?: string;
  append?: boolean;
  provider?: ProviderName;
  timeoutSec?: number;
};

export type ExtractReferenceResult = { assetId: string; created: boolean; pieces: { label: string; box: ExtractRegion; from: string }[]; result?: OpResult; warnings: string[] };

/** What to cut, from which image: the call's boxes, or a task's marks */
async function piecesToCut(project: Project, source: AssetRecord, opts: ExtractReferenceOptions) {
  type Piece = { image: string; rect?: ExtractRegion; label?: string; mask?: Buffer };
  const pieces: Piece[] = [];
  let mask = opts.maskPng ?? (opts.mask ? fs.readFileSync(path.resolve(project.root, opts.mask)) : undefined);
  let maskImage = opts.image;
  let task: string | undefined;
  if (opts.taskId) {
    const t = readTask(project, opts.taskId);
    if (t.assetId !== source.id) throw new Error(`Task ${t.id} is about ${t.assetId ?? 'no asset'}, not "${source.id}"`);
    task = t.id;
    const boxes = t.annotations.filter(a => a.type === 'box' && (!opts.marks || opts.marks.includes(a.id)));
    if ((t.scope?.stage ?? 'frames') !== 'raw' && boxes.length) throw new Error(`Task ${t.id}'s marks are on the normalised frames; boxes to cut from must be drawn on the raw image`);
    for (const b of boxes) if (b.type === 'box') pieces.push({ image: `raw:${b.at}`, rect: { ...b.rect, label: b.note ? slugLabel(b.note, '') : undefined } });
    if (!mask && t.attachments.mask) {
      mask = fs.readFileSync(path.join(project.taskDir(t.id), t.attachments.mask));
      maskImage = t.attachments.maskAt ? `raw:${t.attachments.maskAt}` : maskImage;
    }
    if (!boxes.length && !mask) throw new Error(`Task ${t.id} has no boxes${opts.marks ? ` with ids ${opts.marks.join(', ')}` : ''} and no mask to cut from`);
  }
  for (const r of opts.regions ?? []) pieces.push({ image: opts.image ?? '', rect: r, label: r.label });
  if (mask) {
    // a mask on its own is one piece; with boxes on the same image it limits each of them
    const same = pieces.filter(p => (p.image || undefined) === (maskImage || undefined) || (!p.image && !maskImage));
    if (same.length) same.forEach(p => (p.mask = mask));
    else pieces.push({ image: maskImage ?? '', mask });
  }
  if (!pieces.length) pieces.push({ image: opts.image ?? '' });
  return { pieces, task };
}

export async function extractReference(project: Project, providers: Providers, opts: ExtractReferenceOptions): Promise<ExtractReferenceResult> {
  const source = project.asset(opts.assetId);
  const { pieces, task } = await piecesToCut(project, source, opts);
  const cleanup = opts.cleanup ?? 'none';
  const crops: { png: Buffer; label: string; box: ExtractRegion; from: string }[] = [];
  const cache = new Map<string, { img: Rgba; label: string }>();
  for (const [i, p] of pieces.entries()) {
    if (!cache.has(p.image)) {
      const src = resolveImage(project, source, p.image || undefined);
      cache.set(p.image, { img: await decode(src.png), label: src.label });
    }
    const { img, label: from } = cache.get(p.image)!;
    let work = img;
    if (p.mask) {
      const m = await decode(p.mask);
      if (m.width !== img.width || m.height !== img.height) throw new Error(`The mask is ${m.width}×${m.height}; ${from} is ${img.width}×${img.height}`);
      work = { width: img.width, height: img.height, data: Buffer.from(img.data) };
      for (let q = 0; q < m.data.length; q += 4) {
        const keep = m.data[q + 3] > 127 && (m.data[q] + m.data[q + 1] + m.data[q + 2]) / 3 > 127;
        if (!keep) work.data[q + 3] = 0;
      }
    }
    let rect = p.rect;
    if (!rect) {
      const box = p.mask ? alphaBBox(work, 8) : { left: 0, top: 0, right: img.width - 1, bottom: img.height - 1 };
      if (!box) throw new Error(`The mask on ${from} is empty`);
      rect = { x: box.left, y: box.top, width: box.right - box.left + 1, height: box.bottom - box.top + 1 };
    }
    const pad = opts.padding ?? 0;
    const grown = { x: rect.x - pad, y: rect.y - pad, width: rect.width + 2 * pad, height: rect.height + 2 * pad };
    const crop = cropRect(work, grown);
    if (!alphaBBox(crop, 8)) throw new Error(`Box ${i + 1} on ${from} has nothing in it`);
    crops.push({
      png: await encode(crop),
      label: slugLabel(rect.label ?? p.label ?? '', String(i + 1)),
      box: { x: Math.round(grown.x), y: Math.round(grown.y), width: Math.round(grown.width), height: Math.round(grown.height) },
      from,
    });
  }

  const description = opts.description ?? `cut from ${source.id}`;
  const regions = crops.map(c => ({ ...c.box, label: c.label }));
  const { asset, created } = targetReference(project, opts.id, description, opts.append, {
    made: 'extract',
    from: { sources: [`ref:${source.id}`], regions, masked: pieces.some(p => p.mask) || undefined, task },
  });
  const before = created ? 0 : (asset.reference?.labels.length ?? 0);
  const warnings: string[] = [];
  try {
    warnings.push(...(await placeReference(project, asset.id, { labels: crops.map(c => c.label), append: !created }, crops.map(c => c.png))));
  } catch (e) {
    if (created) fs.rmSync(project.assetDir(asset.id), { recursive: true, force: true });
    throw e;
  }
  project.record({ assetId: asset.id, op: 'reference_extract', note: `${crops.length} from ${source.id}: ${crops.map(c => `${c.label} ${c.box.width}×${c.box.height} at (${c.box.x}, ${c.box.y})`).join('; ')}`, affectsExport: false });
  project.record({ assetId: source.id, op: 'reference_extract', note: `${crops.length} cut out → ${asset.id}`, affectsExport: false });

  const out: ExtractReferenceResult = { assetId: asset.id, created, pieces: crops.map(c => ({ label: c.label, box: c.box, from: c.from })), warnings };
  if (cleanup === 'none') return out;

  // one paid op per crop, each replacing its own image, so a refused or failed one leaves the crop
  const results: OpResult[] = [];
  const subject = opts.description ?? source.description;
  for (const [i, c] of crops.entries()) {
    const frame = before + i;
    const current = project.asset(asset.id);
    try {
      if (cleanup === 'background') {
        const provider = providers.choose(project, 'remove-background', opts.provider);
        const size = { width: current.canvas.width, height: current.canvas.height };
        results.push(
          await runOp(project, providers, {
            asset: current,
            provider,
            op: 'reference_extract',
            kind: 'reference',
            target: { stage: 'raw', animation: DEFAULT_STAND_ANIMATION, direction: DIRECTION, frame },
            timeoutSec: opts.timeoutSec ?? 120,
            affectsExport: false,
            note: `${c.label}: background removed`,
            extra: { reference: { labels: [c.label], frame } },
            submit: () => provider.removeBackground!({ image: c.png, size, hint: subject }),
          })
        );
      } else {
        const provider = providers.choose(project, 'image', opts.provider, n => n !== 'ludo');
        const label = c.label && !/^\d+$/.test(c.label) ? c.label.replace(/-/g, ' ') : subject;
        const req: ImageRequest = {
          prompt: buildPrompt(
            project,
            { description: `${label}: exactly the one in the input image, drawn again on its own: whole and uncropped (complete any part that is hidden by other things or cut off by the edge), keeping its design, colours and art style` },
            opts.prompt
          ),
          size: await drawSize(project, [c.png], 1),
          n: 1,
          transparent: true,
          kind: 'generic',
          references: [c.png],
          styleImages: [],
        };
        results.push(
          await runOp(project, providers, {
            asset: current,
            provider,
            op: 'reference_extract',
            kind: 'reference',
            target: { stage: 'raw', animation: DEFAULT_STAND_ANIMATION, direction: DIRECTION, frame },
            timeoutSec: opts.timeoutSec ?? 180,
            estimate: provider instanceof OpenAIClient ? provider.estimate(1) : undefined,
            affectsExport: false,
            note: `${c.label}: redrawn on its own`,
            extra: { reference: { labels: [c.label], frame } },
            submit: () => provider.generateImage!(req),
          })
        );
      }
    } catch (e) {
      // nothing was paid for this one (the first submit failed or the budget refused it): the rest wait too
      warnings.push(`${c.label}: ${e instanceof Error ? e.message : String(e)}. The crop is kept; the rest weren't sent.`);
      break;
    }
  }
  return { ...out, result: mergeResults(asset.id, results) };
}

// -----------------------------------------------------------------------------
// reference_generate
// -----------------------------------------------------------------------------

export type ReferenceMode = 'variations' | 'turnaround' | 'poses' | 'custom' | 'model-sheet';

export type GenerateReferenceOptions = {
  /** the reference to make (or add to, with append) */
  id: string;
  /** what to draw from: ref: specs ("ref:knight", "ref:knight/front"), asset ids or project-relative paths */
  from: string[];
  mode: ReferenceMode;
  /**
   * variations: what each should be ("an oak", "a pine"…; default count unnamed ones).
   * poses: the poses ("running", "swinging a sword"). custom: what each image shows.
   */
  items?: string[];
  /** variations without items: how many (default 4) */
  count?: number;
  /** turnaround: the facings (default s, w, n: front, side, back) */
  directions?: string[];
  /** separate (default): one image each, one request each. sheet: one image with them all, cut into its figures */
  layout?: 'separate' | 'sheet';
  /** added to every prompt */
  prompt?: string;
  /** the new reference's description (default from what it's drawn from) */
  description?: string;
  /** style references instead of the style guide's ([] for none) */
  styleReferences?: string[];
  append?: boolean;
  seed?: number;
  provider?: ProviderName;
  timeoutSec?: number;
};

export type ReferencePlanItem = { label: string; prompt: string };

/** What each image should show, and its label */
export function referencePlan(mode: ReferenceMode, subject: string, sources: number, opts: Pick<GenerateReferenceOptions, 'items' | 'count' | 'directions'> & { character?: boolean }): ReferencePlanItem[] {
  const them = sources > 1 ? 'the input images' : 'the input image';
  const keep = 'keeping its design, outfit, colours and proportions exactly';
  switch (mode) {
    case 'variations': {
      const items = opts.items?.length ? opts.items : [...Array(Math.max(1, Math.min(8, opts.count ?? 4))).keys()].map(() => '');
      return items.map((item, i) => ({
        label: item ? slugLabel(item, `variation-${i + 1}`) : `variation-${i + 1}`,
        prompt: `${subject}: a new variation of what ${them} show${sources > 1 ? '' : 's'}: the same kind of thing in the same art style, colours and level of detail, but a different one (a different shape, size and details)${item ? `: ${item}` : ''}`,
      }));
    }
    case 'turnaround':
      return (opts.directions?.length ? opts.directions : ['s', 'w', 'n']).map(d => ({
        label: d,
        prompt: `${subject}: the same character as in ${them}, ${FACING[d] ?? `facing ${d}`}, standing in a neutral pose, full body, ${keep}`,
      }));
    case 'poses':
      if (!opts.items?.length) throw new Error('mode "poses" needs items: the poses, e.g. ["running", "swinging a sword", "crouching"]');
      return opts.items.map((pose, i) => ({ label: slugLabel(pose, `pose-${i + 1}`), prompt: `${subject}: the same character as in ${them}, ${pose}, full body, ${keep}` }));
    case 'model-sheet': {
      // Phase 14: what image-to-3D wants: level, orthographic, flat light, one scale and ground line
      const level = 'seen exactly level (the camera at mid-height, no view from above or below), orthographic with no perspective, flat even lighting with no cast shadows, full figure, nothing cut off, on a plain background';
      const pose = opts.character ? ', standing in an A-pose (arms held a little away from the body, legs slightly apart)' : '';
      return [
        { label: 'front', prompt: `${subject}: the same ${opts.character ? 'character' : 'object'} as in ${them}, from the front${pose}, ${level}, ${keep}` },
        { label: 'side', prompt: `${subject}: the same ${opts.character ? 'character' : 'object'} as in ${them}, from its left side (facing left)${pose}, ${level}, ${keep}` },
        { label: 'back', prompt: `${subject}: the same ${opts.character ? 'character' : 'object'} as in ${them}, from behind${pose}, ${level}, ${keep}` },
      ];
    }
    case 'custom':
      if (!opts.items?.length) throw new Error('mode "custom" needs items: what each image shows');
      return opts.items.map((item, i) => ({ label: slugLabel(item, `image-${i + 1}`), prompt: `${subject}: ${item}, keeping the design of ${them}` }));
  }
}

/** The size to ask for: about 1024 px on the longer side (pixel art: the source's own size, 64–256), × columns for a sheet */
async function drawSize(project: Project, sources: Buffer[], columns: number): Promise<{ width: number; height: number }> {
  const first = sources[0] ? trim(await decode(sources[0]), 0) : { width: 1, height: 1 };
  const aspect = first.width / first.height || 1;
  const pixel = project.styleGuide().render === 'pixel';
  const long = pixel ? Math.max(64, Math.min(256, Math.max(first.width, first.height))) : 1024;
  const one = aspect >= 1 ? { width: long, height: Math.round(long / aspect) } : { width: Math.round(long * aspect), height: long };
  return { width: one.width * columns, height: one.height };
}

export async function generateReference(project: Project, providers: Providers, opts: GenerateReferenceOptions): Promise<{ result: OpResult; created: boolean; plan: ReferencePlanItem[] }> {
  if (!opts.from.length) throw new Error('from: what to draw from (ref:<asset>, an asset id or an image path)');
  const specs = opts.from.map(f => (f.startsWith('ref:') || /[/.]/.test(f) ? f : `ref:${f}`));
  const firstRef = specs.find(s => s.startsWith('ref:'));
  const sourceAsset = firstRef ? project.asset(firstRef.slice(4).split('/')[0]) : undefined;
  const subject = (opts.description ?? sourceAsset?.description ?? 'the subject').trim();
  const sources = readLabelledRefs(project, sourceAsset ?? ({ id: '' } as AssetRecord), specs);
  if (!sources.length) throw new Error(`Nothing to draw from in ${opts.from.join(', ')}`);
  const references = sources.slice(0, 4).map(s => s.png);
  const plan = referencePlan(opts.mode, subject, references.length, { ...opts, character: sourceAsset?.kind === 'character' });
  // a model sheet's views share one scale and ground line only when drawn on one image
  const layout = opts.layout ?? (opts.mode === 'model-sheet' ? 'sheet' : 'separate');
  const provider = providers.choose(project, 'image', opts.provider, n => n !== 'ludo');
  const description = opts.description ?? `${opts.mode} of ${sourceAsset?.id ?? 'a reference'}: ${subject}`;
  const { asset, created } = targetReference(project, opts.id, description, opts.append, { made: 'generate', mode: opts.mode, from: { sources: specs } });
  const style = readStyleReferences(project, asset, opts.styleReferences);
  const warnings = sources.length > 4 ? [`Sent the first 4 of ${sources.length} images to draw from.`] : [];

  const request = async (prompt: string, columns: number, seed?: number): Promise<ImageRequest> => ({
    prompt: buildPrompt(project, { description: prompt }, opts.prompt),
    size: await drawSize(project, references, columns),
    n: 1,
    seed,
    transparent: true,
    kind: 'generic',
    references,
    styleImages: style,
  });
  let result: OpResult;
  try {
    if (layout === 'sheet') {
      const list = plan.map((p, i) => `${i + 1}. ${p.prompt.slice(subject.length + 2)}`).join('; ');
      const prompt = `${subject}: a reference sheet on one image with ${plan.length} separate drawings side by side in one row, evenly spaced with clear empty space between them, none overlapping or cut off by the edge, on a plain background. From left to right: ${list}`;
      const req = await request(prompt, Math.min(plan.length, 3), opts.seed);
      result = await runOp(project, providers, {
        asset,
        provider,
        op: 'reference_generate',
        kind: 'reference',
        target: { stage: 'raw', animation: DEFAULT_STAND_ANIMATION, direction: DIRECTION },
        timeoutSec: opts.timeoutSec ?? 240,
        estimate: provider instanceof OpenAIClient ? provider.estimate(1) : undefined,
        affectsExport: false,
        note: `${opts.mode} sheet: ${plan.map(p => p.label).join(', ')}`,
        extra: { reference: { labels: plan.map(p => p.label), append: !created, split: true } },
        submit: () => provider.generateImage!(req),
      });
    } else {
      const reqs = await Promise.all(plan.map((p, i) => request(p.prompt, 1, opts.seed != null ? opts.seed + i : undefined)));
      result = await runOp(project, providers, {
        asset,
        provider,
        op: 'reference_generate',
        kind: 'reference',
        target: { stage: 'raw', animation: DEFAULT_STAND_ANIMATION, direction: DIRECTION },
        timeoutSec: opts.timeoutSec ?? 300,
        estimate: provider instanceof OpenAIClient ? provider.estimate(plan.length) : undefined,
        affectsExport: false,
        note: `${opts.mode}: ${plan.map(p => p.label).join(', ')}`,
        extra: { reference: { labels: plan.map(p => p.label), append: !created } },
        submit: () => submitEach(reqs, r => provider.generateImage!(r), r => plan[reqs.indexOf(r)].label),
      });
    }
  } catch (e) {
    // nothing was sent (a refused budget, a first request that failed): leave no empty reference behind
    if (created && !project.provenance(asset.id).length) fs.rmSync(project.assetDir(asset.id), { recursive: true, force: true });
    throw e;
  }
  return { result: { ...result, warnings: [...warnings, ...result.warnings] }, created, plan };
}

/** extract_objects into "references": each object its own reference asset */
export async function referenceFromCrop(project: Project, id: string, description: string, crop: Rgba, from: string): Promise<void> {
  newReferenceAsset(project, id, description, { made: 'extract', from: { sources: [from] } });
  await placeReference(project, id, { labels: ['1'] }, [await encode(crop)]);
}

// -----------------------------------------------------------------------------
// Model sheets (Phase 14)
// -----------------------------------------------------------------------------

export type SheetCheck = { ok: boolean; warnings: string[]; heights: Record<string, number>; widths: Record<string, number> };

/**
 * Before a model sheet goes to image-to-3D: its front, side and back are the
 * same height (one scale), and the side is a plausible depth for the front
 * (between a sixth and six times its width).
 */
export function checkModelSheet(images: { label: string; img: Rgba }[]): SheetCheck {
  const heights: Record<string, number> = {}, widths: Record<string, number> = {};
  const warnings: string[] = [];
  for (const { label, img } of images) {
    const box = alphaBBox(img, 127);
    if (!box) continue;
    heights[label] = box.bottom - box.top + 1;
    widths[label] = box.right - box.left + 1;
  }
  for (const l of ['front', 'side', 'back']) if (!(l in heights)) warnings.push(`the sheet has no "${l}" view (labels: ${images.map(i => i.label).join(', ')})`);
  const hs = Object.values(heights);
  if (hs.length > 1) {
    const spread = (Math.max(...hs) - Math.min(...hs)) / Math.max(...hs);
    if (spread > 0.06) warnings.push(`the views aren't one height (${Object.entries(heights).map(([l, h]) => `${l} ${h}`).join(', ')} px; ${Math.round(spread * 100)}% apart): drawn at different scales, a model can't agree with all of them`);
  }
  if (widths.front && widths.side) {
    const r = widths.side / widths.front;
    if (r < 1 / 6 || r > 6) warnings.push(`the side is ${r.toFixed(2)}× the front's width: one of them isn't the view it's labelled`);
  }
  return { ok: !warnings.length, warnings, heights, widths };
}

/** A model sheet's views by label, checked */
export async function sheetViews(project: Project, spec: string, accept?: boolean): Promise<{ front: Buffer; side?: Buffer; back?: Buffer; warnings: string[] }> {
  const ref = spec.startsWith('ref:') ? spec : `ref:${spec}`;
  const images = resolveRef(project, ref);
  const decoded = await Promise.all(images.map(async i => ({ label: i.label, img: await decode(i.file), file: i.file })));
  const check = checkModelSheet(decoded);
  if (!check.ok && !accept) throw new Error(`The model sheet ${ref} fails its checks: ${check.warnings.join('; ')}. Draw it again (reference_generate { mode: 'model-sheet' }), fix its labels, or pass acceptSheet.`);
  const by = (l: string) => decoded.find(d => d.label === l);
  const front = by('front');
  if (!front) throw new Error(`${ref} has no "front" image`);
  const read = (l: string) => (by(l) ? fs.readFileSync(by(l)!.file) : undefined);
  return { front: fs.readFileSync(front.file), side: read('side'), back: read('back'), warnings: check.ok ? [] : check.warnings.map(w => `model sheet: ${w}`) };
}
