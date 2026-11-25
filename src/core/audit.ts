// The direction audit (Phase 14): the angle each drawn still was really drawn at. A still named
// s may have been drawn turned towards w and from well above (the review of 24 Nov 2026: the
// car's stand/s). With a model, each still is fitted over the whole turn; without one, the stills
// go to the client's own vision with a rubric, and its answers are recorded.
import fs from 'node:fs';
import type { Project } from './project.js';
import type { AssetRecord } from './schema.js';
import { DEFAULT_STAND_ANIMATION } from './pipeline.js';
import { generatedDirections, PRESETS, yawOf } from './directions.js';
import { assetModel, measureStill, modelOf } from './models.js';
import { passPng, renderView } from './render.js';
import { contactSheet } from '../image/sheet.js';
import { encode, fitWithin } from '../image/raw.js';
import { createReference } from './refsheets.js';

const wrap = (d: number) => {
  let v = ((d % 360) + 360) % 360;
  if (v > 180) v -= 360;
  return v;
};
const range = (from: number, to: number, step: number) => Array.from({ length: Math.floor((to - from) / step) + 1 }, (_, i) => from + i * step);

/** A still this far from its name's yaw is drawn as another direction */
export const DRAWN_OFF = 22.5;

export type AuditEntry = {
  key: string;
  direction: string;
  /** the yaw its name says */
  named: number;
  yaw: number;
  pitch: number;
  iou?: number;
  /** how far it's turned from its name */
  delta: number;
  /** the direction it was really drawn as, when it's off: one of the asset's, else the nearest of 32 (yNNN) */
  really?: string;
  source: 'model' | 'vision' | 'human';
};

/** The still animation the audit looks at: stand, else the default animation */
function stillAnimation(project: Project, asset: AssetRecord, animation?: string): string {
  if (animation) return animation;
  const raw = project.framesOnDisk(asset.id, 'raw');
  return raw[DEFAULT_STAND_ANIMATION] ? DEFAULT_STAND_ANIMATION : asset.defaultAnimation && raw[asset.defaultAnimation] ? asset.defaultAnimation : DEFAULT_STAND_ANIMATION;
}

/** The direction a yaw is: one of the asset's within DRAWN_OFF, else the nearest of compass-16, else yNNN */
export function directionOfYaw(asset: Pick<AssetRecord, 'directions'>, yaw: number): string {
  const near = (names: string[]) =>
    names
      .map(n => ({ n, d: Math.abs(wrap((yawOf(n) ?? 999) - yaw)) }))
      .filter(x => x.d <= DRAWN_OFF / 2 + 0.01)
      .sort((a, b) => a.d - b.d)[0]?.n;
  return near(asset.directions) ?? near(PRESETS['compass-16']) ?? near(PRESETS['yaw-32']) ?? `y${String(Math.round(((yaw % 360) + 360) % 360)).padStart(3, '0')}`;
}

function entryOf(asset: AssetRecord, key: string, v: { yaw: number; pitch: number; iou?: number; source: AuditEntry['source'] }): AuditEntry {
  const direction = key.split('/')[1];
  const named = yawOf(direction) ?? 0;
  const delta = Math.round(wrap(v.yaw - named) * 10) / 10;
  return { key, direction, named, yaw: v.yaw, pitch: v.pitch, iou: v.iou, delta, source: v.source, ...(Math.abs(delta) > DRAWN_OFF ? { really: directionOfYaw(asset, v.yaw) } : {}) };
}

export type AuditResult = {
  entries: AuditEntry[];
  notes: string[];
  /** each still beside the model rendered at the angle found */
  sheet?: Buffer;
  /** without a model: the stills to judge by eye, and how */
  stills?: { key: string; png: Buffer }[];
  rubric?: string;
};

export const RUBRIC =
  "For each still, judge the angle it was drawn at. yaw: which way the subject faces, in degrees: s 0 (facing the viewer), se 45, e 90 (facing right), ne 135, n 180 (facing away), nw −135, w −90 (facing left), sw −45; in between where it's between. pitch: how far the viewer looks down, in degrees: 0 level (the ground line flat, no top surfaces seen), 30 a usual three-quarter view, 55 steeply down (tops large), 90 straight down. Then record them: direction_audit { assetId, record: { '<animation>/<direction>': { yaw, pitch }, … } }.";

/**
 * Audit every drawn still (one animation: stand by default). With a model:
 * each still fitted over the whole turn and pitches 0–80°. The results go on
 * the record as `drawnAt`; nothing else changes. Free.
 */
export async function directionAudit(project: Project, opts: { assetId: string; animation?: string; directions?: string[] }): Promise<AuditResult> {
  const asset = project.asset(opts.assetId);
  const animation = stillAnimation(project, asset, opts.animation);
  const directions = (opts.directions ?? generatedDirections(asset.directions, asset.mirror)).filter(d => project.listFrameFiles(asset.id, 'raw', animation, d).length);
  if (!directions.length) throw new Error(`"${asset.id}" has no raw ${animation} stills to audit`);
  const notes: string[] = [];

  if (!modelOf(project, asset)) {
    const stills = [];
    for (const d of directions) stills.push({ key: `${animation}/${d}`, png: await fitWithin(fs.readFileSync(project.listFrameFiles(asset.id, 'raw', animation, d)[0]), 512) });
    notes.push(`${asset.id} has no 3D model, so the stills are for your own eyes: judge each with the rubric and record them. With a model (generate_model), the audit fits each still itself.`);
    return { entries: existing(asset), notes, stills, rubric: RUBRIC };
  }

  const { record, model } = await assetModel(project, asset.id);
  const found: Record<string, { yaw: number; pitch: number; iou: number }> = {};
  const rows = [];
  for (const d of directions) {
    const fit = await measureStill(project, asset, model, { animation, direction: d, yaws: range(0, 345, 15), pitches: range(0, 80, 10) });
    // the view's yaw less the model's front: the direction convention
    const yaw = Math.round(wrap(fit.yaw - record.front.yaw) * 10) / 10;
    found[`${animation}/${d}`] = { yaw, pitch: Math.round(fit.pitch * 10) / 10, iou: Math.round(fit.iou * 1000) / 1000 };
    const r = renderView(model, { pitch: fit.pitch, yaw: fit.yaw, mode: 'orthographic', fov: 30 }, { width: fit.src.width, height: fit.src.height, scale: fit.scale, origin: fit.origin }, { passes: ['colour'] });
    rows.push({ label: d, note: `drawn at ${yaw}°, ${Math.round(fit.pitch)}° down, ${Math.round(fit.iou * 100)}%`, frames: [await fitWithin(await encode(fit.src), 256), await fitWithin(await passPng(r.colour!), 256)], captions: ['still', 'model there'] });
  }
  const at = new Date().toISOString();
  project.replaceAsset(asset.id, a => void (a.drawnAt = { ...(a.drawnAt ?? {}), ...Object.fromEntries(Object.entries(found).map(([k, v]) => [k, { ...v, source: 'model' as const, at }])) }), 'direction_audit');
  const entries = Object.entries(found).map(([k, v]) => entryOf(asset, k, { ...v, source: 'model' }));
  // every still turned the same way says more about the model's front than about the stills
  const deltas = entries.map(e => e.delta).sort((a, b) => a - b);
  const median = deltas[Math.floor(deltas.length / 2)];
  if (entries.length >= 3 && Math.abs(median) > 10 && entries.filter(e => Math.abs(e.delta - median) < 15).length >= entries.length * 0.6) {
    notes.push(`Most stills are turned about ${Math.round(median)}° from their names together: the model's front is probably off by that much rather than every still. Set the front on the Model page (or model_fit_view), then audit again.`);
  }
  for (const e of entries.filter(e => e.really)) {
    notes.push(`${e.direction} was drawn at ${e.yaw}° (${e.really}), not ${e.named}°: direction_audit { rename: { from: '${e.direction}', to: '${e.really}' } } moves it, or { keepAsReference: '${e.direction}' } keeps it as a reference at its real angle.`);
  }
  for (const e of entries.filter(e => (e.iou ?? 1) < 0.6)) notes.push(`${e.direction}: the model only matches it at ${Math.round((e.iou ?? 0) * 100)}%, so its angle is a guess.`);
  return { entries, notes, sheet: await contactSheet(rows, { maxWidth: 1200, smooth: true, title: `${asset.id}: where each still was drawn` }) };
}

const existing = (asset: AssetRecord) => Object.entries(asset.drawnAt ?? {}).map(([k, v]) => entryOf(asset, k, v));

/** Record angles judged by eye (the client's vision) or by hand */
export function recordDrawnAt(project: Project, assetId: string, values: Record<string, { yaw: number; pitch: number }>, source: 'vision' | 'human'): AuditEntry[] {
  const asset = project.asset(assetId);
  const at = new Date().toISOString();
  for (const key of Object.keys(values)) {
    const [animation, direction] = key.split('/');
    if (!direction || !asset.directions.includes(direction)) throw new Error(`"${key}": give "<animation>/<direction>", a direction of ${asset.id}'s`);
    if (!project.listFrameFiles(asset.id, 'raw', animation, direction).length) throw new Error(`"${key}": no raw frames there`);
  }
  const r = project.replaceAsset(assetId, a => void (a.drawnAt = { ...(a.drawnAt ?? {}), ...Object.fromEntries(Object.entries(values).map(([k, v]) => [k, { yaw: wrap(v.yaw), pitch: v.pitch, source, at }])) }), 'direction_audit');
  return Object.entries(r.asset.drawnAt ?? {}).filter(([k]) => k in values).map(([k, v]) => entryOf(r.asset, k, v));
}

/**
 * Move a still (every frame of an animation) to the direction it was really
 * drawn as, swapping with what's there. Its audit moves with it.
 */
export function renameStill(project: Project, assetId: string, opts: { from: string; to: string; animation?: string }): string[] {
  const asset = project.asset(assetId);
  const animation = stillAnimation(project, asset, opts.animation);
  for (const d of [opts.from, opts.to]) {
    if (!asset.directions.includes(d)) throw new Error(`"${asset.id}" has no direction "${d}"${d === opts.to ? `: add it first (asset_update { directions })` : ''}`);
    if (asset.mirror[d]) throw new Error(`${d} is flipped from ${asset.mirror[d]}: rename to or from ${asset.mirror[d]} instead`);
  }
  const read = (d: string) => project.listFrameFiles(asset.id, 'raw', animation, d).map(f => fs.readFileSync(f));
  const from = read(opts.from), to = read(opts.to);
  if (!from.length) throw new Error(`No raw ${animation}/${opts.from}`);
  project.writeFrames(asset.id, 'raw', animation, opts.to, from);
  if (to.length) project.writeFrames(asset.id, 'raw', animation, opts.from, to);
  else project.removeFrames(asset.id, 'raw', animation, opts.from);
  project.replaceAsset(
    asset.id,
    a => {
      const k = (d: string) => `${animation}/${d}`;
      const was = { ...(a.drawnAt ?? {}) };
      if (was[k(opts.from)] || was[k(opts.to)]) {
        const f = was[k(opts.from)], t = was[k(opts.to)];
        delete was[k(opts.from)];
        delete was[k(opts.to)];
        if (f) was[k(opts.to)] = f;
        if (t) was[k(opts.from)] = t;
        a.drawnAt = was;
      }
    },
    'direction_rename'
  );
  project.record({ assetId: asset.id, op: 'direction_rename', note: `${animation}: ${opts.from} → ${opts.to}${to.length ? ` (and ${opts.to} → ${opts.from})` : ''}` });
  return [`Moved raw ${animation}/${opts.from} to ${opts.to}${to.length ? `, and what was there to ${opts.from}` : ''}. Normalise the asset to see it.`];
}

/** Keep a still as a reference image at its real angle (a new reference asset, or added to one) */
export async function keepStillAsReference(project: Project, assetId: string, opts: { direction: string; animation?: string; id?: string }): Promise<string> {
  const asset = project.asset(assetId);
  const animation = stillAnimation(project, asset, opts.animation);
  const file = project.listFrameFiles(asset.id, 'raw', animation, opts.direction)[0];
  if (!file) throw new Error(`No raw ${animation}/${opts.direction}`);
  const drawn = asset.drawnAt?.[`${animation}/${opts.direction}`];
  const label = drawn ? `${directionOfYaw(asset, drawn.yaw)}-pitch-${Math.round(drawn.pitch)}` : opts.direction;
  const id = opts.id ?? `${asset.id}-drawn`;
  await createReference(project, { id, description: `${asset.description}, as drawn${drawn ? ` at ${drawn.yaw}° and ${Math.round(drawn.pitch)}° down` : ''}`, images: [project.rel(file)], labels: [label], append: project.hasAsset(id) });
  return `ref:${id}/${label}`;
}
