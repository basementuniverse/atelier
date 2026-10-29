import fs from 'node:fs';
import { Project, resolveMirror } from './project.js';
import type { AssetRecord } from './schema.js';
import { applyMirror, DEFAULT_STAND_ANIMATION } from './pipeline.js';
import { decode } from '../image/raw.js';
import { mirrorMismatch, selfAsymmetry } from '../image/symmetry.js';

/**
 * Mirroring saves credits but swaps left and right: a staff in the right hand
 * ends up in the left on every flipped direction. These checks look for that
 * before any animation is paid for, and asset_set_mirror switches an asset
 * between flipping and drawing every direction.
 */

/** Silhouette mismatch above which an asset probably shouldn't be flipped */
export const MIRROR_MISMATCH_WARN = 0.08;

export type MirrorCheck = {
  /** 'real': a provider's own view of a mirrored direction vs the flipped source; 'self': the front view vs its own mirror image */
  method: 'real' | 'self';
  direction: string;
  /** what it was compared against: the mirror source, or the direction itself */
  against: string;
  /** 0 = same outline, 1 = no overlap */
  mismatch: number;
};

const FRONT = ['s', 'down', 'south'];

/**
 * Compare what we can for one pose (default 'stand'): a provider's real view of
 * each mirrored direction (kept in unmirrored/) against the flipped source, or,
 * when there are none, the front view against itself.
 */
export async function mirrorChecks(project: Project, asset: AssetRecord, animation = DEFAULT_STAND_ANIMATION): Promise<MirrorCheck[]> {
  const out: MirrorCheck[] = [];
  for (const [target, source] of Object.entries(asset.mirror)) {
    const real = project.listFrameFiles(asset.id, 'unmirrored', animation, target)[0];
    const src = project.listFrameFiles(asset.id, 'raw', animation, source)[0];
    if (!real || !src) continue;
    out.push({ method: 'real', direction: target, against: source, mismatch: round(mirrorMismatch(await decode(real), await decode(src))) });
  }
  if (!out.length) {
    const front = FRONT.find(d => asset.directions.includes(d));
    const file = front && project.listFrameFiles(asset.id, 'raw', animation, front)[0];
    if (front && file) out.push({ method: 'self', direction: front, against: front, mismatch: round(selfAsymmetry(await decode(file))) });
  }
  return out;
}

const round = (n: number) => Math.round(n * 1000) / 1000;

/** A warning when an asset that flips directions looks asymmetric, else undefined */
export async function mirrorWarning(project: Project, assetId: string, animation = DEFAULT_STAND_ANIMATION): Promise<string | undefined> {
  const asset = project.asset(assetId);
  if (!Object.keys(asset.mirror).length) return undefined;
  const checks = await mirrorChecks(project, asset, animation);
  const bad = checks.filter(c => c.mismatch > MIRROR_MISMATCH_WARN);
  if (!bad.length) return undefined;
  const pct = (n: number) => `${Math.round(n * 100)}%`;
  const what =
    bad[0].method === 'real'
      ? `the provider's own ${bad.map(c => `${c.direction} view differs from the flipped ${c.against} by ${pct(c.mismatch)}`).join(', ')}`
      : `the ${bad[0].direction} view's outline differs from its own mirror image by ${pct(bad[0].mismatch)}`;
  const flipped = Object.keys(asset.mirror).join(', ');
  return (
    `${asset.id} may not be symmetric: ${what}. ${flipped} are flipped copies, so anything held in one hand or worn on one side swaps sides there. ` +
    `If that matters, ask the user before animating, then asset_set_mirror { assetId: "${asset.id}", mirror: "generate" } draws every direction instead` +
    (bad[0].method === 'real' ? ' (it reuses the real views already drawn; animations cost more).' : ' (those directions then need generating, and animations cost more).')
  );
}

export type SetMirrorResult = {
  mirror: Record<string, string>;
  /** anim/dir restored from a provider's real views */
  restored: string[];
  /** directions that are no longer flipped and have no real view: animation → directions to generate */
  needGenerating: Record<string, string[]>;
  /** directions now produced by flipping */
  mirrored: string[];
};

/**
 * Change which directions are flips. Directions that stop being flipped get
 * the provider's real view back where one was kept (unmirrored/), otherwise
 * their flipped frames are removed and listed to generate. Directions that
 * become flipped keep their current frames in unmirrored/ and are re-flipped.
 */
export async function setMirror(
  project: Project,
  opts: { assetId: string; mirror: boolean | 'flip' | 'generate' | Record<string, string> }
): Promise<SetMirrorResult> {
  let asset = project.asset(opts.assetId);
  const before = asset.mirror;
  const after = resolveMirror(opts.mirror, asset.directions);
  const result: SetMirrorResult = { mirror: after, restored: [], needGenerating: {}, mirrored: [] };
  const raw = project.framesOnDisk(asset.id, 'raw');
  const read = (files: string[]) => files.map(f => fs.readFileSync(f));

  for (const [target, source] of Object.entries(before)) {
    if (after[target] === source) continue;
    for (const anim of Object.keys(raw)) {
      const real = project.listFrameFiles(asset.id, 'unmirrored', anim, target);
      project.removeFrames(asset.id, 'frames', anim, target);
      if (real.length) {
        project.writeFrames(asset.id, 'raw', anim, target, read(real));
        project.removeFrames(asset.id, 'unmirrored', anim, target);
        result.restored.push(`${anim}/${target}`);
      } else {
        project.removeFrames(asset.id, 'raw', anim, target);
        if (!after[target]) (result.needGenerating[anim] ??= []).push(target);
      }
    }
  }
  for (const [target, source] of Object.entries(after)) {
    if (before[target] === source) continue;
    result.mirrored.push(target);
    for (const anim of Object.keys(raw)) {
      const current = project.listFrameFiles(asset.id, 'raw', anim, target);
      if (current.length) project.writeFrames(asset.id, 'unmirrored', anim, target, read(current));
    }
  }

  asset = project.saveAsset({ ...asset, mirror: after });
  for (const anim of Object.keys(project.framesOnDisk(asset.id, 'raw'))) {
    await applyMirror(project, asset, 'raw', anim);
    if (project.framesOnDisk(asset.id, 'frames')[anim]) await applyMirror(project, asset, 'frames', anim);
  }
  const todo = Object.entries(result.needGenerating).map(([a, d]) => `${a}: ${d.join(', ')}`);
  project.record({
    assetId: asset.id,
    op: 'asset_set_mirror',
    note: `${Object.keys(after).length ? Object.entries(after).map(([t, s]) => `${t}←${s}`).join(' ') : 'no mirroring'}${result.restored.length ? `; restored ${result.restored.join(', ')}` : ''}${todo.length ? `; to generate ${todo.join('; ')}` : ''}`,
  });
  return result;
}
