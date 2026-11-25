// A tournament of models (Phase 14): several image-to-3D generators on the same subject, each
// model scored against every drawn still at the angle it was really drawn (direction_audit), and
// the best kept as the asset's model; the rest stay in modelHistory for asset_revert.
import type { Project } from './project.js';
import { newId } from './project.js';
import type { AssetRecord, ModelRecord } from './schema.js';
import type { Providers } from '../providers/registry.js';
import type { ProviderName } from './env.js';
import { DEFAULT_STAND_ANIMATION, mergeResults, type OpResult } from './pipeline.js';
import { generatedDirections, yawOf } from './directions.js';
import { archiveModel, fitModelView, flatness, generateModel, measureStill, modelOf } from './models.js';
import { loadModel, modelPath, passPng, renderView } from './render.js';
import { viewOf } from './view.js';
import { contactSheet } from '../image/sheet.js';
import { encode, fitWithin } from '../image/raw.js';

const wrap = (d: number) => {
  let v = ((d % 360) + 360) % 360;
  if (v > 180) v -= 360;
  return v;
};
const range = (from: number, to: number, step: number) => Array.from({ length: Math.floor((to - from) / step) + 1 }, (_, i) => from + i * step);
const r3 = (v: number) => Math.round(v * 1000) / 1000;

export type Entrant = { provider?: ProviderName; model?: string; seed?: number; views?: 'auto'; sheet?: boolean; rig?: boolean };

/**
 * The default round: the multi-view generators from the model sheet (when
 * there is one), plus Ludo hero and TRELLIS.2 from the front still, of the
 * providers with keys. About $0.30–1.50 in all.
 */
export function defaultEntrants(asset: AssetRecord, has: (p: ProviderName) => boolean, sheet?: string): Entrant[] {
  const out: Entrant[] = [];
  if (has('fal') && sheet) out.push({ provider: 'fal', model: 'hunyuan3d-mv', sheet: true }, { provider: 'fal', model: 'trellis-multi', sheet: true });
  if (has('ludo')) out.push({ provider: 'ludo', model: asset.kind === 'character' ? 'hero' : 'prop' });
  if (has('fal')) out.push({ provider: 'fal', model: 'trellis-2' });
  return out;
}

export type TournamentResult = { tournament: string; result: OpResult; entrants: (Entrant & { genId?: string; warnings: string[] })[]; scored?: Standings; notes: string[] };

/**
 * Generate every entrant (paid: one model each), then, once they're all in,
 * score them and keep the best. Entrants still running when the wait ends are
 * scored later by model_score { tournament }.
 */
export async function modelTournament(project: Project, providers: Providers, opts: { assetId: string; candidates: Entrant[] | 'default'; sheet?: string; acceptSheet?: boolean; from?: string; timeoutSec?: number }): Promise<TournamentResult> {
  const asset = project.asset(opts.assetId);
  const entrants = opts.candidates === 'default' ? defaultEntrants(asset, p => providers.has(p), opts.sheet) : opts.candidates;
  if (!entrants.length) throw new Error('No entrants: give candidates, or set up a fal or Ludo key for the default round.');
  if (entrants.some(e => e.sheet) && !opts.sheet) throw new Error("An entrant takes the sheet (sheet: true), but no sheet was given: sheet: 'ref:<id>' (reference_generate { mode: 'model-sheet' } makes one).");
  const tournament = newId('tour');
  const results: OpResult[] = [];
  const out: TournamentResult['entrants'] = [];
  const notes: string[] = [];
  for (const e of entrants) {
    try {
      const r = await generateModel(project, providers, {
        assetId: asset.id,
        provider: e.provider,
        model: e.model,
        seed: e.seed,
        views: e.views,
        rig: e.rig,
        sheet: e.sheet ? opts.sheet : undefined,
        acceptSheet: opts.acceptSheet,
        from: opts.from,
        tournament,
        timeoutSec: opts.timeoutSec ?? 600,
      });
      results.push(r);
      out.push({ ...e, genId: r.done[0] ?? r.pending[0]?.id, warnings: r.warnings });
    } catch (err) {
      out.push({ ...e, warnings: [`refused: ${err instanceof Error ? err.message : err}`] });
    }
  }
  const result = mergeResults(asset.id, results);
  let scored: Standings | undefined;
  if (!result.pending.length && results.some(r => r.done.length)) scored = await scoreModels(project, asset.id, { tournament, pick: true });
  else if (result.pending.length) notes.push(`${result.pending.length} model(s) still being made: job_wait collects them, then model_score { assetId: "${asset.id}", tournament: "${tournament}" } scores the round and keeps the best.`);
  return { tournament, result, entrants: out, scored, notes };
}

export type StillScore = { key: string; yaw: number; pitch: number; iou: number; colour: number };
export type ModelScore = NonNullable<ModelRecord['score']> & { front: number };

/** The still animation scored against: stand, else the default */
function stillAnimation(project: Project, asset: AssetRecord): string {
  const raw = project.framesOnDisk(asset.id, 'raw');
  return raw[DEFAULT_STAND_ANIMATION] ? DEFAULT_STAND_ANIMATION : asset.defaultAnimation ?? DEFAULT_STAND_ANIMATION;
}

/** Where a still was drawn: its audit, else its name and the asset's camera */
function drawnOf(asset: AssetRecord, key: string, pitch: number): { yaw: number; pitch: number; audited: boolean } {
  const a = asset.drawnAt?.[key];
  if (a) return { yaw: a.yaw, pitch: a.pitch, audited: true };
  return { yaw: yawOf(key.split('/')[1]) ?? 0, pitch, audited: false };
}

/**
 * How well a model matches every drawn still. Its front is found on the still
 * drawn nearest the front (a whole turn), then each still is fitted within
 * ±20° and ±10° of where it was drawn (its audit, else its name and the
 * asset's camera). The total is the mean IoU, less 0.3 × the mean colour
 * distance, less 0.1 for each flat-model sign on a character. Free.
 */
export async function scoreModel(project: Project, asset: AssetRecord, record: ModelRecord): Promise<ModelScore> {
  const model = await loadModel(modelPath(project, asset, record));
  const animation = stillAnimation(project, asset);
  const pitch0 = viewOf(project.styleGuide(), asset).pitch;
  const keys = generatedDirections(asset.directions, asset.mirror)
    .filter(d => project.listFrameFiles(asset.id, 'raw', animation, d).length && yawOf(d) !== undefined)
    .map(d => `${animation}/${d}`);
  if (!keys.length) throw new Error(`"${asset.id}" has no raw ${animation} stills to score against`);
  // the front: the still drawn nearest facing the camera, over the whole turn
  const frontKey = [...keys].sort((a, b) => Math.abs(drawnOf(asset, a, pitch0).yaw) - Math.abs(drawnOf(asset, b, pitch0).yaw))[0];
  const fd = drawnOf(asset, frontKey, pitch0);
  const first = await measureStill(project, asset, model, { animation, direction: frontKey.split('/')[1], yaws: range(0, 345, 15), pitches: fd.audited ? range(Math.max(0, fd.pitch - 10), Math.min(90, fd.pitch + 10), 5) : range(0, 80, 10) });
  const front = r3(wrap(first.yaw - fd.yaw));
  const stills: StillScore[] = [{ key: frontKey, yaw: r3(wrap(first.yaw - front)), pitch: r3(first.pitch), iou: r3(first.iou), colour: r3(first.colour) }];
  for (const key of keys.filter(k => k !== frontKey)) {
    const d = drawnOf(asset, key, pitch0);
    const fit = await measureStill(project, asset, model, {
      animation,
      direction: key.split('/')[1],
      yaws: range(d.yaw + front - 20, d.yaw + front + 20, 10),
      pitches: range(Math.max(0, d.pitch - 10), Math.min(90, d.pitch + 10), 5),
    });
    stills.push({ key, yaw: r3(wrap(fit.yaw - front)), pitch: r3(fit.pitch), iou: r3(fit.iou), colour: r3(fit.colour) });
  }
  const mean = (f: (s: StillScore) => number) => r3(stills.reduce((t, s) => t + f(s), 0) / stills.length);
  const flat = flatness(model);
  const backStill = stills.find(s => Math.abs(wrap(s.yaw - 180)) <= 45);
  const penalty = asset.kind === 'character' ? (flat.head < 0.5 ? 0.1 : 0) + (flat.whole < 0.3 ? 0.1 : 0) : 0;
  const iou = mean(s => s.iou);
  const colour = mean(s => s.colour);
  return { at: new Date().toISOString(), iou, colour, flat, ...(backStill ? { back: backStill.colour } : {}), total: r3(iou - 0.3 * colour - penalty), stills, front };
}

export type Standings = {
  /** best first */
  models: { genId?: string; file: string; source: string; score: ModelScore; current: boolean }[];
  /** the one kept, and how far ahead of the next */
  winner?: { genId?: string; source: string; lead?: number };
  notes: string[];
};

/**
 * Score the asset's models: a tournament's entrants (`tournament`), or the
 * current model and its history. Scores go on each record; with `pick`, the
 * best becomes the model (the current one goes to the history), and is fitted.
 */
export async function scoreModels(project: Project, assetId: string, opts: { tournament?: string; pick?: boolean; all?: boolean } = {}): Promise<Standings> {
  let asset = project.asset(assetId);
  const current = modelOf(project, asset);
  if (!current) throw new Error(`"${assetId}" has no 3D model to score`);
  const pool = [current, ...(asset.modelHistory ?? [])].filter(m => (opts.tournament ? m.tournament === opts.tournament : opts.all || m === current));
  if (!pool.length) throw new Error(`No models of tournament ${opts.tournament} on "${assetId}"`);
  const notes: string[] = [];
  const scored: Standings['models'] = [];
  for (const m of pool) {
    try {
      const score = await scoreModel(project, asset, m);
      scored.push({ genId: m.genId, file: m.file, source: m.source, score, current: m === current });
    } catch (e) {
      notes.push(`${m.source} (${m.genId ?? m.file}): not scored: ${e instanceof Error ? e.message : e}`);
    }
  }
  scored.sort((a, b) => b.score.total - a.score.total);
  // the scores, onto each record
  const byFile = new Map(scored.map(s => [s.file, s.score]));
  const strip = ({ front: _f, ...rest }: ModelScore) => rest;
  project.replaceAsset(
    assetId,
    a => {
      if (a.model && byFile.has(a.model.file)) a.model.score = strip(byFile.get(a.model.file)!);
      a.modelHistory = a.modelHistory?.map(m => (byFile.has(m.file) ? { ...m, score: strip(byFile.get(m.file)!) } : m));
    },
    'model_score'
  );
  asset = project.asset(assetId);
  const best = scored[0];
  const winner = best ? { genId: best.genId, source: best.source, lead: scored[1] ? r3(best.score.total - scored[1].score.total) : undefined } : undefined;
  if (opts.pick && best && !best.current) {
    project.replaceAsset(
      assetId,
      a => {
        const chosen = a.modelHistory!.find(m => m.file === best.file)!;
        const now = a.model!;
        a.modelHistory = archiveModel({ ...a, modelHistory: a.modelHistory!.filter(m => m.file !== best.file) }, now);
        a.model = { ...chosen, front: chosen.front.source === 'human' ? chosen.front : { yaw: best.score.front, source: 'fit' } };
      },
      'model_score'
    );
    notes.push(`Kept ${best.source} (${best.genId ?? best.file}) as the model${winner?.lead !== undefined ? `, ${winner.lead} ahead of the next` : ''}; the others are in its history (asset_revert).`);
  }
  if (opts.pick && best) {
    try {
      await fitModelView(project, { assetId });
    } catch (e) {
      notes.push(`The winner couldn't be fitted: ${e instanceof Error ? e.message : e}`);
    }
  }
  if (best && best.score.iou < 0.8) notes.push(`The best model only matches its stills at ${Math.round(best.score.iou * 100)}% on average: audit the stills (direction_audit), or try other generators.`);
  return { models: scored, winner, notes };
}

/**
 * The report card (Phase 14): each still beside the model rendered where it
 * was found, with its IoU and angle. For the Model page and model_score.
 */
export async function reportCard(project: Project, assetId: string): Promise<{ record: ModelRecord; stills: (StillScore & { still: Buffer; render: Buffer })[]; sheet: Buffer } | undefined> {
  const asset = project.asset(assetId);
  const record = modelOf(project, asset);
  if (!record?.score) return undefined;
  const model = await loadModel(modelPath(project, asset, record));
  const out = [];
  const rows = [];
  for (const s of record.score.stills) {
    const [animation, direction] = s.key.split('/');
    const file = project.listFrameFiles(asset.id, 'raw', animation, direction)[0];
    if (!file) continue;
    const front = record.front.yaw;
    const fit = await measureStill(project, asset, model, { animation, direction, yaws: [s.yaw + front], pitches: [s.pitch], fixedPitch: true });
    const r = renderView(model, { pitch: fit.pitch, yaw: fit.yaw, mode: 'orthographic', fov: 30 }, { width: fit.src.width, height: fit.src.height, scale: fit.scale, origin: fit.origin }, { passes: ['colour'] });
    const still = await fitWithin(await encode(fit.src), 256);
    const render = await fitWithin(await passPng(r.colour!), 256);
    out.push({ ...s, still, render });
    rows.push({ label: direction, note: `${Math.round(s.iou * 100)}% at ${Math.round(s.yaw)}°, ${Math.round(s.pitch)}° down`, frames: [still, render], captions: ['still', 'model'] });
  }
  return { record, stills: out, sheet: await contactSheet(rows, { maxWidth: 1000, smooth: true, title: `${asset.id}: ${record.source}, ${Math.round(record.score.iou * 100)}% mean overlap` }) };
}
