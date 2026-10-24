import fs from 'node:fs';
import path from 'node:path';
import type { Project, FrameStage } from './project.js';
import type { AssetRecord } from './schema.js';
import { alphaBBox, decode, type Rgba } from '../image/raw.js';
import { offPaletteRatio, readPaletteFile, softAlphaRatio, type RGB } from '../image/palette.js';

/**
 * Deterministic checks on normalised frames. Nothing here calls a provider:
 * QA is free, so run it after every normalise.
 */

export type QaLevel = 'error' | 'warn' | 'info';
export type QaIssue = { level: QaLevel; where: string; message: string };

type FrameStats = {
  index: number;
  empty: boolean;
  /** lowest opaque row */
  bottom: number;
  centreX: number;
  height: number;
  /** opaque pixel count */
  area: number;
};

function stats(img: Rgba, index: number): FrameStats {
  const box = alphaBBox(img);
  let area = 0;
  for (let i = 3; i < img.data.length; i += 4) if (img.data[i] > 8) area++;
  return box
    ? { index, empty: false, bottom: box.bottom, centreX: (box.left + box.right) / 2, height: box.bottom - box.top + 1, area }
    : { index, empty: true, bottom: 0, centreX: 0, height: 0, area: 0 };
}

/** Mean absolute RGBA difference between two equal-size frames, 0..1 */
function frameDiff(a: Rgba, b: Rgba): number {
  if (a.width !== b.width || a.height !== b.height) return 1;
  let sum = 0;
  for (let i = 0; i < a.data.length; i++) sum += Math.abs(a.data[i] - b.data[i]);
  return sum / (a.data.length * 255);
}

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length ? (s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2) : 0;
};
const range = (xs: number[]) => (xs.length ? Math.max(...xs) - Math.min(...xs) : 0);
const round = (n: number, d = 3) => Math.round(n * 10 ** d) / 10 ** d;

export type WalkCycleReport = {
  animation: string;
  direction: string;
  frames: number;
  contacts: number[] | null;
  /** frames whose lowest row is the lowest in the cycle: likely foot plants */
  suggestedContacts: number[];
  /** per contact frame: lowest row − baseline (0 = planted on the baseline) */
  contactDrift: { frame: number; driftY: number }[];
  /** last → first difference relative to the median frame-to-frame difference */
  seamRatio: number;
  /** (max − min) / mean of the opaque area */
  areaWobble: number;
  heightRange: number;
  centreXRange: number;
  issues: QaIssue[];
};

export async function qaWalkCycle(
  project: Project,
  opts: { assetId: string; animation: string; direction?: string; tolerance?: number; stage?: FrameStage }
): Promise<WalkCycleReport[]> {
  const asset = project.asset(opts.assetId);
  const stage = opts.stage ?? 'frames';
  const tol = opts.tolerance ?? 1;
  const spec = asset.animations[opts.animation];
  const onDisk = project.framesOnDisk(asset.id, stage)[opts.animation];
  if (!onDisk) throw new Error(`No ${stage} frames for "${opts.animation}"${stage === 'frames' ? ' — run normalise_frames first' : ''}`);
  // mirrored directions are flips of their source, so checking the source covers them
  const dirs = (opts.direction ? [opts.direction] : asset.directions.filter(d => !(d in asset.mirror))).filter(d => onDisk[d]);
  const reports: WalkCycleReport[] = [];

  for (const dir of dirs) {
    const where = `${opts.animation}/${dir}`;
    const images = await Promise.all(onDisk[dir].map(f => decode(f)));
    const s = images.map(stats);
    const live = s.filter(f => !f.empty);
    const issues: QaIssue[] = [];
    if (live.length < s.length) issues.push({ level: 'error', where, message: `${s.length - live.length} empty frame(s)` });
    if (images.length < 2) {
      reports.push({
        animation: opts.animation,
        direction: dir,
        frames: images.length,
        contacts: null,
        suggestedContacts: [],
        contactDrift: [],
        seamRatio: 0,
        areaWobble: 0,
        heightRange: 0,
        centreXRange: 0,
        issues: [...issues, { level: 'info', where, message: 'single frame: nothing to check' }],
      });
      continue;
    }

    // Foot contacts
    const lowest = Math.max(...live.map(f => f.bottom));
    const suggested = live.filter(f => f.bottom >= lowest - tol).map(f => f.index);
    const contacts = spec?.contacts?.filter(i => i < images.length) ?? null;
    const contactDrift = (contacts ?? []).map(i => ({ frame: i, driftY: s[i].bottom - asset.baselineY }));
    for (const c of contactDrift) {
      if (Math.abs(c.driftY) > tol) {
        issues.push({
          level: 'warn',
          where,
          message: `contact frame ${c.frame} ${c.driftY < 0 ? `floats ${-c.driftY}px above` : `sinks ${c.driftY}px below`} the baseline`,
        });
      }
    }
    if (contacts?.length) {
      const deepest = Math.max(...contacts.map(i => s[i].bottom));
      const below = live.filter(f => !contacts.includes(f.index) && f.bottom > deepest + tol);
      if (below.length) {
        issues.push({ level: 'warn', where, message: `non-contact frame(s) ${below.map(f => f.index).join(', ')} reach lower than the contact frames (foot sliding through the ground?)` });
      }
    } else {
      issues.push({ level: 'info', where, message: `no contacts set; likely foot plants at frame(s) ${suggested.join(', ')} (asset_update animations.${opts.animation}.contacts)` });
    }

    // Loop seam
    const diffs = images.slice(1).map((img, i) => frameDiff(images[i], img));
    const seam = frameDiff(images[images.length - 1], images[0]);
    const typical = median(diffs);
    const seamRatio = typical > 0 ? seam / typical : seam > 0 ? Infinity : 1;
    if (spec?.mode !== 'play-once-and-stop' && spec?.mode !== 'play-once-and-reset') {
      // a jump must beat both the typical step and every step inside the cycle (steps are rarely even)
      if (seamRatio > 1.75 && seam > 1.25 * Math.max(...diffs)) {
        issues.push({ level: 'warn', where, message: `loop seam: last → first changes ${round(seamRatio, 2)}× more than a typical step (visible jump)` });
      }
      else if (typical > 0 && seamRatio < 0.15) issues.push({ level: 'warn', where, message: 'last frame almost duplicates the first: the loop will hold for an extra frame' });
    }

    // Silhouette stability
    const areas = live.map(f => f.area);
    const meanArea = areas.reduce((t, a) => t + a, 0) / Math.max(1, areas.length);
    const areaWobble = meanArea ? range(areas) / meanArea : 0;
    if (areaWobble > 0.15) issues.push({ level: 'warn', where, message: `silhouette area varies ${Math.round(areaWobble * 100)}% across frames (shape popping or proportions drifting)` });
    const heightRange = range(live.map(f => f.height));
    const centreXRange = range(live.map(f => f.centreX));
    if (centreXRange > Math.max(2, asset.canvas.width * 0.08)) issues.push({ level: 'warn', where, message: `content centre sways ${centreXRange}px horizontally` });

    reports.push({
      animation: opts.animation,
      direction: dir,
      frames: images.length,
      contacts,
      suggestedContacts: suggested,
      contactDrift,
      seamRatio: round(seamRatio, 2),
      areaWobble: round(areaWobble),
      heightRange,
      centreXRange,
      issues,
    });
  }
  return reports;
}

export type QaReport = {
  assetId: string;
  status: 'pass' | 'warn' | 'fail';
  stage: FrameStage;
  issues: QaIssue[];
  walk: WalkCycleReport[];
};

function stylePalette(project: Project): RGB[] | undefined {
  const file = project.styleGuide().palette.file;
  if (!file) return undefined;
  const p = path.resolve(project.styleDir, file);
  return fs.existsSync(p) ? readPaletteFile(p) : undefined;
}

/** Every check that applies to an asset, in one report. */
export async function qaReport(project: Project, assetId: string): Promise<QaReport> {
  const asset: AssetRecord = project.asset(assetId);
  const style = project.styleGuide();
  const issues: QaIssue[] = [];
  let stage: FrameStage = 'frames';
  let onDisk = project.framesOnDisk(asset.id, 'frames');
  if (!Object.keys(onDisk).length) {
    stage = 'raw';
    onDisk = project.framesOnDisk(asset.id, 'raw');
    issues.push({ level: 'error', where: asset.id, message: 'no normalised frames: run normalise_frames (checking raw frames instead)' });
  }
  if (!Object.keys(onDisk).length) {
    return { assetId, status: 'fail', stage, issues: [{ level: 'error', where: asset.id, message: 'no frames at all' }], walk: [] };
  }

  const palette = style.palette.enforce !== 'off' ? stylePalette(project) : undefined;
  if (style.palette.enforce !== 'off' && !palette) issues.push({ level: 'warn', where: 'style', message: `palette.enforce is ${style.palette.enforce} but no palette file is set` });

  for (const anim of Object.keys(asset.animations)) {
    if (!onDisk[anim]) issues.push({ level: 'error', where: anim, message: `animation has no ${stage} frames` });
  }

  for (const [anim, dirs] of Object.entries(onDisk)) {
    const missing = asset.directions.filter(d => !dirs[d]);
    if (missing.length) issues.push({ level: 'warn', where: anim, message: `missing directions: ${missing.join(', ')}` });
    const counts = [...new Set(Object.values(dirs).map(f => f.length))];
    if (counts.length > 1) issues.push({ level: 'warn', where: anim, message: `directions have different frame counts (${counts.join(', ')})` });
    const spec = asset.animations[anim];
    if (!spec) issues.push({ level: 'info', where: anim, message: 'frames on disk but no animation entry on the asset (exported anyway)' });

    for (const [dir, files] of Object.entries(dirs)) {
      if (dir in asset.mirror && dirs[asset.mirror[dir]]) continue;
      const where = `${anim}/${dir}`;
      let soft = 0,
        off = 0,
        edge = 0,
        empty = 0,
        wrongSize = 0;
      for (const f of files) {
        const img = await decode(f);
        if (stage === 'frames' && (img.width !== asset.canvas.width || img.height !== asset.canvas.height)) wrongSize++;
        const box = alphaBBox(img);
        if (!box) {
          empty++;
          continue;
        }
        if (box.left === 0 || box.top === 0 || box.right === img.width - 1 || box.bottom === img.height - 1) edge++;
        if (style.render === 'pixel' && softAlphaRatio(img) > 0.02) soft++;
        if (palette && offPaletteRatio(img, palette) > 0.01) off++;
      }
      if (empty) issues.push({ level: 'error', where, message: `${empty} empty frame(s)` });
      if (wrongSize) issues.push({ level: 'error', where, message: `${wrongSize} frame(s) not ${asset.canvas.width}×${asset.canvas.height}` });
      if (edge) issues.push({ level: 'warn', where, message: `${edge} frame(s) touch the canvas edge (content may be cut off)` });
      if (soft) issues.push({ level: 'warn', where, message: `${soft} frame(s) have soft (semi-transparent) edges; quantise_palette snaps alpha` });
      if (off) issues.push({ level: style.palette.enforce === 'quantise' ? 'error' : 'warn', where, message: `${off} frame(s) use colours outside the palette; run quantise_palette` });
    }
  }

  const walk: WalkCycleReport[] = [];
  for (const [anim, spec] of Object.entries(asset.animations)) {
    if (!onDisk[anim] || spec.frames < 2) continue;
    if (spec.contacts?.length || /walk|run/i.test(anim)) {
      for (const r of await qaWalkCycle(project, { assetId, animation: anim, stage })) {
        walk.push(r);
        issues.push(...r.issues.filter(i => i.level !== 'info'));
      }
    }
  }

  const status = issues.some(i => i.level === 'error') ? 'fail' : issues.some(i => i.level === 'warn') ? 'warn' : 'pass';
  return { assetId, status, stage, issues, walk };
}

export function formatIssues(issues: QaIssue[]): string {
  const icon: Record<QaLevel, string> = { error: '✗', warn: '!', info: '·' };
  return issues.map(i => `${icon[i.level]} ${i.where}: ${i.message}`).join('\n');
}
