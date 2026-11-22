import fs from 'node:fs';
import path from 'node:path';
import type { Project } from './project.js';
import type { PendingOp } from './db.js';
import type { AssetRecord } from './schema.js';
import { DEFAULT_STAND_ANIMATION, applyMirror, jobFileName, ensureAnimation, placeCharacter, placeImages, placeSheet } from './pipeline.js';
import { fromProviderDirection } from './directions.js';
import { listCandidates, selectCandidate } from './generate.js';
import { normaliseAsset } from './ops.js';
import { restoreTiles } from './tiles.js';
import { revertReference } from './refsheets.js';
import { sheetLayout } from '../providers/ludo.js';
import { placeOnRender } from './models.js';
import { decode, encode } from '../image/raw.js';

/**
 * asset_revert: put an earlier generation back, for free, from what its
 * sources/ folder kept. It goes through the same placing code as the import
 * did, so frames land as they first did, on the asset as it is now; sources/ is
 * only read. Generations are often one still or one animation, so a revert
 * restores what that generation made, not the whole asset.
 */

/** Ops that change raw/ with no generation behind them, so sources/ can't bring them back */
const LOCAL_OPS = ['import_frames', 'clean_strays', 'animate_retime', 'render_model'];

/** What a generation can put back, and how */
type Plan = {
  /** what it restores, e.g. "walk/s" */
  what: string[];
  animations: string[];
  restore: (index?: number) => Promise<string[]>;
};

export type Generation = { genId: string; op: string; time: string; note?: string; restores: string[] };

export type RevertResult = { genId: string; restored: string[]; renormalised: string[]; warnings: string[] };

function pngsOf(project: Project, assetId: string, genId: string): string[] {
  const dir = project.sourcesDir(assetId, genId);
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter(f => f.endsWith('.png'))
    .sort()
    .map(f => path.join(dir, f));
}

const stem = (file: string) => path.basename(file, '.png');
/** Our name for a provider direction, or the name itself when it already is ours */
const ours = (asset: AssetRecord, direction: string) => fromProviderDirection(direction, asset.directions) ?? (asset.directions.includes(direction) ? direction : undefined);

/** Images saved as <direction | image>-<n>.png, in the order they came back */
function savedImages(files: string[]) {
  return files
    .map(file => ({ file, m: stem(file).match(/^(.+)-(\d+)$/) }))
    .sort((a, b) => Number(a.m?.[2] ?? 0) - Number(b.m?.[2] ?? 0))
    .map(({ file, m }) => ({ file, direction: m && m[1] !== 'image' ? m[1] : undefined }));
}

function imagesPlan(project: Project, asset: AssetRecord, op: PendingOp, files: string[]): Plan {
  const animation = op.target?.animation ?? DEFAULT_STAND_ANIMATION;
  // an edit's frame and mask went with the request: they're inputs, not results
  const images = savedImages(files.filter(f => !path.basename(f).startsWith('input-')));
  const frame = op.target?.frame;
  const what =
    op.kind === 'rotation'
      ? images.flatMap(i => (i.direction && ours(asset, i.direction) ? [`${animation}/${ours(asset, i.direction)}`] : []))
      : [`${animation}/${op.target?.direction ?? asset.directions[0]}${frame !== undefined ? ` frame ${frame + 1}` : ''}`];
  return {
    what,
    animations: [animation],
    restore: () => placeImages(project, asset.id, op, images.map(i => ({ png: fs.readFileSync(i.file), direction: i.direction }))),
  };
}

function candidatesPlan(project: Project, asset: AssetRecord, op: PendingOp): Plan | undefined {
  const set = listCandidates(project, asset.id).find(c => c.genId === op.id);
  if (!set) return undefined;
  const animation = set.target.animation ?? DEFAULT_STAND_ANIMATION;
  return {
    what: [`${animation}/${set.target.direction ?? asset.directions[0]}: 1 of ${set.files.length} candidates`],
    animations: [animation],
    restore: async index => {
      if (!index) throw new Error(`${op.id} is a set of ${set.files.length} candidates: give the index of the one to restore.`);
      await selectCandidate(project, { assetId: asset.id, genId: op.id, index, note: 'asset_revert' });
      return [];
    },
  };
}

function characterPlan(project: Project, asset: AssetRecord, op: PendingOp, files: string[]): Plan {
  const animation = op.animation ?? DEFAULT_STAND_ANIMATION;
  return {
    what: files.flatMap(f => (ours(asset, stem(f)) ? [`${animation}/${ours(asset, stem(f))}`] : [])),
    animations: [animation],
    restore: async () => {
      const warnings = await placeCharacter(project, asset.id, animation, new Map(files.map(f => [stem(f), fs.readFileSync(f)])));
      // later animations should be drawn from this character, not the one it replaced
      if (op.characterId) project.editAsset(asset.id, { provider: { pixellab: { characterId: op.characterId } } }, 'asset_revert');
      return warnings;
    },
  };
}

async function finishAnimation(project: Project, assetId: string, animation: string) {
  const counts = Object.values(project.framesOnDisk(assetId, 'raw')[animation] ?? {}).map(f => f.length);
  if (counts.length) ensureAnimation(project, assetId, animation, Math.max(...counts));
  await applyMirror(project, project.asset(assetId), 'raw', animation);
}

/** Ludo: one sprite sheet per direction, <direction>-sheet.png, whose grid is in the job's payload */
function sheetsPlan(project: Project, asset: AssetRecord, op: PendingOp, files: string[], animation: string): Plan {
  const sheets = files.map(file => ({ file, direction: stem(file).slice(0, -'-sheet'.length) }));
  const layouts = new Map<string, ReturnType<typeof sheetLayout>>();
  for (const job of op.jobs) {
    const file = path.join(project.sourcesDir(asset.id, op.id), jobFileName(job.jobId));
    if (!job.direction || !fs.existsSync(file)) continue;
    const item = [JSON.parse(fs.readFileSync(file, 'utf8'))].flat().find(i => i?.spritesheet_url);
    const direction = ours(asset, job.direction);
    if (item && direction) layouts.set(direction, sheetLayout(item));
  }
  return {
    what: sheets.map(s => `${animation}/${s.direction}`),
    animations: [animation],
    restore: async () => {
      const warnings: string[] = [];
      for (const s of sheets) {
        const layout = layouts.get(s.direction);
        if (!layout) throw new Error(`sources/${op.id}/ doesn't say how ${path.basename(s.file)} is laid out.`);
        warnings.push(...(await placeSheet(project, project.asset(asset.id), op, animation, s.direction, fs.readFileSync(s.file), layout)));
      }
      await finishAnimation(project, asset.id, animation);
      return warnings;
    },
  };
}

/** PixelLab: every frame saved as <direction>-<n>.png */
function framesPlan(project: Project, asset: AssetRecord, op: PendingOp, files: string[], animation: string): Plan {
  const byDirection = new Map<string, string[]>();
  for (const file of files) {
    const direction = ours(asset, stem(file).replace(/-\d+$/, ''));
    if (direction) byDirection.set(direction, [...(byDirection.get(direction) ?? []), file]);
  }
  return {
    what: [...byDirection.keys()].map(d => `${animation}/${d}`),
    animations: [animation],
    restore: async () => {
      for (const [direction, frames] of byDirection) project.writeFrames(asset.id, 'raw', animation, direction, frames.map(f => fs.readFileSync(f)));
      await finishAnimation(project, asset.id, animation);
      return [];
    },
  };
}

/**
 * A 3D model or a rig (QA round, 22 Nov 2026): a new generate_model used to
 * replace the model, rig and all, and getting back meant pasting the record
 * by hand. Replaced records are kept in asset.modelHistory; this puts one back,
 * rig included, and keeps the current one there.
 */
function modelPlan(project: Project, asset: AssetRecord, op: PendingOp): Plan | undefined {
  const file = op.kind === 'model' ? `models/${op.id}.glb` : `models/rig-${op.id}.glb`;
  if (!fs.existsSync(path.join(project.assetDir(asset.id), file))) return undefined;
  const records = [...(asset.modelHistory ?? [])].reverse();
  if (asset.model) records.unshift(asset.model);
  // the newest record that used it: the model as it was last (its rig, front and fit), or the model a rig was made for
  let record = records.find(r => (op.kind === 'model' ? r.file === file : r.rig?.file === file));
  // a model from before history was kept: its file, as it was first saved
  if (!record && op.kind === 'model') record = { file, source: `${op.provider}:${op.model3d?.name ?? 'model'}`, fromHash: op.model3d?.fromHash, genId: op.id, front: { yaw: 0, source: 'default' } };
  if (!record) return undefined;
  const chosen = structuredClone(record);
  const what = `3D model ${chosen.file}${chosen.rig ? ` with its rig ${chosen.rig.file}` : ''}`;
  return {
    what: [what],
    animations: [],
    restore: async () => {
      const key = (m: NonNullable<AssetRecord['model']>) => `${m.file}|${m.rig?.file ?? ''}`;
      project.replaceAsset(
        asset.id,
        a => {
          const history = (a.modelHistory ?? []).filter(m => key(m) !== key(chosen));
          if (a.model && key(a.model) !== key(chosen)) history.push(a.model);
          a.modelHistory = history.slice(-10);
          a.model = chosen;
        },
        'asset_revert'
      );
      return chosen.fit ? [] : ['It has no fit: run model_fit_view before rendering frames from it.'];
    },
  };
}

/** What this generation can restore; undefined when it left nothing in raw/ to go back to */
function planFor(project: Project, asset: AssetRecord, op: PendingOp): Plan | undefined {
  if (op.target?.stage === 'candidates') return candidatesPlan(project, asset, op);
  if (op.kind === 'model' || op.kind === 'rig') return modelPlan(project, asset, op);
  const files = pngsOf(project, asset.id, op.id);
  if (!files.length) return undefined;
  switch (op.kind) {
    case 'character':
      return characterPlan(project, asset, op, files);
    case 'animation': {
      const animation = op.animation ?? op.target?.animation ?? 'anim';
      const sheets = files.filter(f => f.endsWith('-sheet.png'));
      return sheets.length ? sheetsPlan(project, asset, op, sheets, animation) : framesPlan(project, asset, op, files, animation);
    }
    case 'image':
    case 'rotation':
    case 'edit':
    case 'remove-background':
      return imagesPlan(project, asset, op, files);
    case 'tileset':
      return {
        what: [`${files.length} tiles`],
        animations: files.map(stem),
        restore: async () => {
          await restoreTiles(project, asset.id, op, files.map(f => ({ name: stem(f), png: fs.readFileSync(f) })));
          return [];
        },
      };
    case 'reference': {
      const images = files.filter(f => /^image-\d+\.png$/.test(path.basename(f)));
      const frame = op.reference?.frame;
      return {
        what: [frame !== undefined ? `reference image ${frame + 1}` : `${images.length} reference image(s)${op.reference?.append ? ' (added again)' : ''}`],
        animations: [],
        restore: () => revertReference(project, asset.id, op, images),
      };
    }
    case 'redraw': {
      const info = op.redraw;
      const redraw = files.find(f => path.basename(f) === 'redraw.png');
      const render = files.find(f => path.basename(f) === 'render.png');
      if (!info || !redraw || !render) return undefined;
      return {
        what: [`${info.animation}/${info.direction}`],
        animations: [info.animation],
        restore: async () => {
          const placed = await placeOnRender(fs.readFileSync(redraw), await decode(render));
          project.writeFrames(asset.id, 'raw', info.animation, info.direction, [await encode(placed.image)]);
          await applyMirror(project, project.asset(asset.id), 'raw', info.animation);
          return [];
        },
      };
    }
    default:
      return undefined; // layers, depth and joints aren't frames
  }
}

/** Every generation of an asset that can be restored, newest first */
export function listGenerations(project: Project, assetId: string): Generation[] {
  const asset = project.asset(assetId);
  const out: Generation[] = [];
  for (const e of project.provenance(assetId)) {
    const row = e.provider ? project.db().job(e.id) : undefined;
    const plan = row?.status === 'done' ? planFor(project, asset, row.op) : undefined;
    if (plan?.what.length) out.push({ genId: e.id, op: e.op, time: e.time, note: e.note, restores: plan.what });
  }
  return out.reverse();
}

/** Later work that a restore overwrites and sources/ doesn't hold, by animation */
function localWorkSince(project: Project, assetId: string, genId: string, animations: string[]): string[] {
  const history = project.provenance(assetId);
  const touches = (note = '') => note.split('; ').some(part => animations.includes(part.split(/[/:]/)[0]));
  return history
    .slice(history.findIndex(e => e.id === genId) + 1)
    .filter(e => LOCAL_OPS.includes(e.op) && touches(e.note))
    .map(e => `${e.op} (${e.note})`);
}

export async function revertAsset(project: Project, opts: { assetId: string; genId: string; index?: number }): Promise<RevertResult> {
  const asset = project.asset(opts.assetId);
  const row = project.db().job(opts.genId);
  if (!row || row.assetId !== asset.id) throw new Error(`"${asset.id}" has no generation ${opts.genId}. Call asset_revert without genId to list them.`);
  if (row.status !== 'done') throw new Error(`${opts.genId} is ${row.status}, so it has nothing to restore.`);
  const plan = planFor(project, asset, row.op);
  if (!plan) throw new Error(`${opts.genId} (${row.op.kind}) left no frames in sources/ to restore.`);
  const warnings = await plan.restore(opts.index);

  const lost = localWorkSince(project, asset.id, opts.genId, plan.animations);
  if (lost.length) warnings.push(`This undid later work that isn't in sources/: ${lost.join('; ')}. Run it again, or get it from git if art/ was committed.`);
  const stale = Object.entries(asset.rig?.rest ?? {}).filter(([, r]) => plan.animations.includes(r.animation));
  if (stale.length) warnings.push(`The rest poses of ${stale.map(([d]) => d).join(', ')} were placed on frames that have changed: check them with human_pose.`);
  project.record({ assetId: asset.id, op: 'asset_revert', note: `${opts.genId}: ${plan.what.join(', ')}` });

  const normalised = project.framesOnDisk(asset.id, 'frames');
  const renormalised: string[] = [];
  for (const animation of plan.animations) {
    if (!normalised[animation]) continue;
    await normaliseAsset(project, { assetId: asset.id, animation });
    renormalised.push(animation);
  }
  return { genId: opts.genId, restored: plan.what, renormalised, warnings };
}
