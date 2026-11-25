// Asset stages (Phase 12): where an asset is in the work, worked out from what is on disk and in
// its record, so nothing new has to be kept in step. Next steps (nextsteps.ts) and the Production
// board read it.
import { exportStateOf, type ExportState, type Project, type ProvenanceEntry } from './project.js';
import type { AssetKindName, AssetRecord } from './schema.js';
import { generatedDirections } from './directions.js';
import { primaryDirection } from './generate.js';
import { modelOf } from './models.js';
import { DEFAULT_STAND_ANIMATION } from './pipeline.js';
import { listTasks } from './tasks.js';

export const STAGES = ['concept', 'stills', 'directions', 'model', 'animated', 'checked', 'approved', 'exported'] as const;
export type Stage = (typeof STAGES)[number];

export const STAGE_LABELS: Record<Stage, string> = {
  concept: 'Concept',
  stills: 'Still',
  directions: 'Directions',
  model: 'Model',
  animated: 'Animated',
  checked: 'Checked',
  approved: 'Approved',
  exported: 'Exported',
};

/**
 * The stages each kind goes through, in order. `model` and `animated` in
 * brackets are taken only when the asset has one (a model) or some (animations
 * beyond its still): see stagesFor.
 */
const FULL: Stage[] = ['concept', 'stills', 'directions', 'model', 'animated', 'checked', 'approved', 'exported'];
export const STAGES_BY_KIND: Record<AssetKindName, Stage[]> = {
  character: FULL,
  object: FULL,
  prop: FULL,
  effect: FULL,
  ui: FULL,
  tile: ['concept', 'stills', 'directions', 'checked', 'approved', 'exported'],
  tileset: ['concept', 'stills', 'checked', 'approved', 'exported'],
  // art direction, never exported
  reference: ['concept', 'stills', 'approved'],
  scene: ['concept', 'stills', 'approved'],
  // a kit's still is its parts, cut; its bodies have their own stages
  kit: ['concept', 'stills', 'checked', 'approved', 'exported'],
};

/** Ops whose provenance never changes frames, even when they don't say affectsExport: false */
const NOT_FRAMES = new Set(['export_asset', 'qa_report']);

export type StageFacts = {
  /** the animation holding the asset's still: stand, else its default, else the first drawn */
  still?: string;
  /** directions drawn rather than mirrored */
  drawn: string[];
  /** drawn directions with no still */
  missingStills: string[];
  /** animation → the drawn directions it has no frames in (the record's and its open briefs' animations) */
  missingFrames: Record<string, string[]>;
  /** animations a brief asks for that the record doesn't have yet */
  briefOnly: string[];
  /** when frames last changed (a provenance entry that changes the export), ISO */
  framesChangedAt?: string;
  qa?: AssetRecord['qa'];
  /** QA ran after the frames last changed */
  qaCurrent: boolean;
  export: ExportState;
  model?: { fitted: boolean; iou?: number };
};

export type AssetStage = {
  stage: Stage;
  label: string;
  /** this kind's stages for this asset, each done or not */
  stages: { id: Stage; label: string; done: boolean }[];
  /** the next stage, and in words what it waits for */
  next?: { id: Stage; label: string; needs: string };
  facts: StageFacts;
};

/** Everything a stage needs that is read once for many assets: provenance by asset, open briefs */
export type StageContext = { provenance: Map<string, ProvenanceEntry[]>; briefs: Map<string, string[]>; kitInputs: Set<string> };

export function stageContext(project: Project): StageContext {
  const provenance = new Map<string, ProvenanceEntry[]>();
  for (const e of project.provenance()) if (e.assetId) provenance.set(e.assetId, [...(provenance.get(e.assetId) ?? []), e]);
  return { provenance, briefs: briefAnimations(project), kitInputs: kitInputs(project) };
}

/** Assets a kit uses as its head or its parts' paintings (Phase 13): stills, never animated */
function kitInputs(project: Project): Set<string> {
  const out = new Set<string>();
  for (const a of project.listAssets()) {
    if (a.kind !== 'kit' || !a.kit) continue;
    out.add(a.kit.head.asset);
    for (const p of Object.values(a.kit.parts)) out.add(p.asset);
  }
  return out;
}

/** asset → the animations its briefs (not cancelled) ask for */
function briefAnimations(project: Project, assetId?: string): Map<string, string[]> {
  const briefs = new Map<string, string[]>();
  for (const t of listTasks(project, { assetId })) {
    if (t.kind !== 'brief' || !t.assetId || t.status === 'cancelled' || !t.brief?.animations.length) continue;
    briefs.set(t.assetId, [...(briefs.get(t.assetId) ?? []), ...t.brief.animations.map(a => a.name)]);
  }
  return briefs;
}

/** The still's animation: 'stand' when it's drawn, else the default animation, else the first on disk */
function stillAnimation(onDisk: Record<string, Record<string, string[]>>, asset: AssetRecord): string | undefined {
  if (onDisk[DEFAULT_STAND_ANIMATION]) return DEFAULT_STAND_ANIMATION;
  if (asset.defaultAnimation && onDisk[asset.defaultAnimation]) return asset.defaultAnimation;
  return Object.keys(onDisk).sort()[0];
}

export function stageFacts(project: Project, asset: AssetRecord, ctx?: StageContext): StageFacts {
  const raw = project.framesOnDisk(asset.id, 'raw');
  const frames = project.framesOnDisk(asset.id, 'frames');
  const has = (anim: string, dir: string) => !!raw[anim]?.[dir]?.length || !!frames[anim]?.[dir]?.length;
  const drawn = generatedDirections(asset.directions, asset.mirror);
  const still = stillAnimation(raw, asset);
  const missingStills = still ? drawn.filter(d => !has(still, d)) : drawn;
  const briefs = (ctx?.briefs ?? briefAnimations(project, asset.id)).get(asset.id) ?? [];
  const wanted = [...new Set([...Object.keys(asset.animations), ...briefs])].filter(a => a !== still && !asset.animations[a]?.derived);
  const missingFrames: Record<string, string[]> = {};
  for (const a of wanted) {
    const missing = drawn.filter(d => !has(a, d));
    if (missing.length) missingFrames[a] = missing;
  }
  const history = ctx ? (ctx.provenance.get(asset.id) ?? []) : project.provenance(asset.id);
  const framesChangedAt = history.filter(e => e.affectsExport !== false && !NOT_FRAMES.has(e.op)).at(-1)?.time;
  const qa = asset.qa;
  const model = modelOf(project, asset);
  return {
    still,
    drawn,
    missingStills,
    missingFrames,
    briefOnly: briefs.filter(b => !asset.animations[b]),
    framesChangedAt,
    qa,
    qaCurrent: !!qa && (!framesChangedAt || qa.at >= framesChangedAt),
    export: exportStateOf(history),
    model: model ? { fitted: !!model.fit, iou: model.fit?.iou } : undefined,
  };
}

/** The stages this asset goes through: its kind's, less model and animated when it has none */
export function stagesFor(asset: AssetRecord, facts: Pick<StageFacts, 'model' | 'missingFrames' | 'still'> & { animations: string[] }): Stage[] {
  const list = STAGES_BY_KIND[asset.kind] ?? FULL;
  return list.filter(s => {
    if (s === 'model') return asset.kind === 'object' || !!facts.model;
    if (s === 'animated') return asset.kind === 'character' || facts.animations.length > 0;
    return true;
  });
}

/** Whether a stage's condition holds, and what it waits for when it doesn't */
function check(stage: Stage, asset: AssetRecord, f: StageFacts, animations: string[]): { done: boolean; needs: string } {
  const isRef = asset.kind === 'reference' || asset.kind === 'scene';
  switch (stage) {
    case 'concept':
      return { done: true, needs: '' };
    case 'stills': {
      const dir = asset.defaultDirection && f.drawn.includes(asset.defaultDirection) ? asset.defaultDirection : primaryDirection(asset);
      const done = !!f.still && !f.missingStills.includes(dir);
      if (asset.kind === 'kit') return { done: !!f.still, needs: 'its parts, cut (kit_update { parts }, or kit_part_add)' };
      return { done, needs: isRef ? 'its images' : asset.kind === 'tileset' ? 'its tiles' : `a still facing ${dir}` };
    }
    case 'directions':
      return { done: !f.missingStills.length, needs: `stills facing ${f.missingStills.join(', ')}` };
    case 'model':
      return { done: !!f.model?.fitted, needs: f.model ? 'its model fitted to the still (model_fit_view)' : 'a 3D model, fitted to the still' };
    case 'animated': {
      const missing = Object.entries(f.missingFrames);
      if (!animations.length) return { done: false, needs: 'an animation' };
      return { done: !missing.length, needs: missing.map(([a, d]) => `${a} in ${d.join(', ')}`).join('; ') };
    }
    case 'checked':
      if (asset.kind === 'kit') {
        // a kit is checked by its sweep, after its parts were last cut
        const sweep = asset.kit?.sweep;
        if (!sweep) return { done: false, needs: 'a sweep (kit_sweep)' };
        return { done: !f.framesChangedAt || sweep.at >= f.framesChangedAt, needs: 'a sweep again: its parts changed since the last one' };
      }
      if (!f.qa) return { done: false, needs: 'a QA report' };
      if (!f.qaCurrent) return { done: false, needs: 'QA again: the frames changed since the last report' };
      return { done: f.qa.status !== 'fail', needs: `its QA errors fixed (${f.qa.counts.error})` };
    case 'approved':
      return { done: asset.status === 'approved', needs: asset.status === 'rejected' ? 'a new approval (it was rejected)' : 'your approval' };
    case 'exported':
      if (!f.export.exported) return { done: false, needs: 'an export' };
      return { done: !f.export.stale, needs: 'a new export: it changed since the last one' };
  }
}

/**
 * The stage an asset has reached: the last of its kind's stages whose
 * condition holds with every one before it holding too. An approved asset
 * whose frames changed after QA is back at the stage before `checked`.
 */
export function assetStage(project: Project, asset: AssetRecord, ctx?: StageContext): AssetStage {
  const facts = stageFacts(project, asset, ctx);
  const animations = [...new Set([...Object.keys(asset.animations), ...facts.briefOnly])].filter(a => a !== facts.still && !asset.animations[a]?.derived);
  const isKitInput = (ctx?.kitInputs ?? kitInputs(project)).has(asset.id);
  const list = stagesFor(asset, { ...facts, animations }).filter(st => !(isKitInput && st === 'animated'));
  const stages: AssetStage['stages'] = [];
  let reached: Stage = 'concept';
  let next: AssetStage['next'];
  let blocked = false;
  for (const id of list) {
    const c = check(id, asset, facts, animations);
    const done = !blocked && c.done;
    stages.push({ id, label: STAGE_LABELS[id], done });
    if (done) reached = id;
    else if (!blocked) {
      blocked = true;
      next = { id, label: STAGE_LABELS[id], needs: c.needs };
    }
  }
  return { stage: reached, label: STAGE_LABELS[reached], stages, next, facts };
}

/** The stage in a line, for tool results: "animated (next: checked, needs a QA report)" */
export function stageLine(s: AssetStage): string {
  return s.next ? `${s.stage} (next: ${s.next.id}, needs ${s.next.needs})` : `${s.stage} (done)`;
}
