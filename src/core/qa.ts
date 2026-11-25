import fs from 'node:fs';
import path from 'node:path';
import type { Project, FrameStage } from './project.js';
import type { AssetRecord } from './schema.js';
import { alphaBBox, decode, type Rgba } from '../image/raw.js';
import { offPaletteRatio, readPaletteFile, softAlphaRatio, type RGB } from '../image/palette.js';
import { MIRROR_MISMATCH_WARN, mirrorChecks } from './mirror.js';
import { tileSeams } from './tiles.js';
import { visibleStrays } from '../image/strays.js';
import { DEFAULT_STAND_ANIMATION } from './pipeline.js';
import { cameraPitch, drawnFrom } from './rig.js';
import { swayOf, type Joints } from './skeleton.js';
import { yawOf } from './directions.js';
import { getMotion, hasMotion, spriteContacts } from './motions.js';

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

/** How far a skeleton animation's own motion moves the outline's centre, in px (0 for anything else) */
function requestedSway(project: Project, asset: AssetRecord, animation: string, direction: string): number {
  const spec = asset.animations[animation];
  const rest = asset.rig?.rest[direction];
  const motion = drawnFrom(project, asset, animation);
  if (!spec || !rest || !motion) return 0;
  return swayOf(motion.joints(rest.joints, { pitch: cameraPitch(project, asset), direction }, spec.frames));
}

/**
 * The sprite is a filled rectangle: a backdrop nobody took off. Seen live: a
 * prop that came back with a dark painted backdrop passed every other check.
 * Each corner of the content's box has to be solid, as well as nearly all of it.
 */
export function hasBackdrop(img: Rgba): boolean {
  const box = alphaBBox(img);
  if (!box) return false;
  const solid = (x: number, y: number) => img.data[(y * img.width + x) * 4 + 3] > 64;
  const inset = 2;
  const corners = [
    [box.left + inset, box.top + inset],
    [box.right - inset, box.top + inset],
    [box.left + inset, box.bottom - inset],
    [box.right - inset, box.bottom - inset],
  ];
  if (!corners.every(([x, y]) => solid(x, y))) return false;
  let filled = 0;
  for (let y = box.top; y <= box.bottom; y++) for (let x = box.left; x <= box.right; x++) if (solid(x, y)) filled++;
  return filled / ((box.right - box.left + 1) * (box.bottom - box.top + 1)) > 0.95;
}

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length ? (s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2) : 0;
};
const range = (xs: number[]) => (xs.length ? Math.max(...xs) - Math.min(...xs) : 0);
const round = (n: number, d = 3) => Math.round(n * 10 ** d) / 10 ** d;

// -----------------------------------------------------------------------------
// Proportions against the stand (QA round, 22 Nov 2026)
// -----------------------------------------------------------------------------

export type FigureMeasure = {
  /** rows from the figure's top to its bottom */
  height: number;
  /** the widest row (opaque pixels counted) in the top 35%: the head, on a chibi */
  head: number;
  /** the widest row in the top 12%: the crown of the head on any build */
  crown: number;
};

/** A figure's height and head width, from its silhouette (alpha above 40) */
export function measureFigure(img: Rgba): FigureMeasure | undefined {
  const rows: number[] = [];
  let top = -1;
  let bottom = -1;
  for (let y = 0; y < img.height; y++) {
    let n = 0;
    for (let x = 0; x < img.width; x++) if (img.data[(y * img.width + x) * 4 + 3] > 40) n++;
    rows.push(n);
    if (n) {
      if (top < 0) top = y;
      bottom = y;
    }
  }
  if (top < 0) return undefined;
  const height = bottom - top + 1;
  const widest = (share: number) => Math.max(...rows.slice(top, top + Math.max(1, Math.round(height * share))));
  return { height, head: widest(0.35), crown: widest(0.12) };
}

/** Below this share of its stand's head width, a frame was drawn with a smaller head (0.85–0.9 worked live) */
export const HEAD_RATIO_WARN = 0.88;

/** The head ratio a direction should reach: back views read about 0.05 lower (the hair or the back of the head is narrower) */
export function headThreshold(direction: string, min = HEAD_RATIO_WARN): number {
  const yaw = yawOf(direction);
  return yaw !== undefined && Math.abs(yaw) > 112.5 ? min - 0.05 : min;
}

export type ProportionReport = {
  animation: string;
  direction: string;
  /** mean head width over the frames ÷ the stand's */
  head: number;
  /** mean figure height ÷ the stand's */
  height: number;
  issues: QaIssue[];
};

/**
 * Each direction of an animation against the same direction's stand: head
 * width and height. Ludo's transfer motion pulls figures towards its own
 * prior (long legs, small head), unpredictably: the same still and guide gave
 * 0.77 in one run and 0.93 in the next, so every animation needs measuring.
 */
export async function qaProportions(
  project: Project,
  asset: AssetRecord,
  animation: string,
  opts: { stage?: FrameStage; against?: string; directions?: string[]; minHeadRatio?: number } = {}
): Promise<ProportionReport[]> {
  const stage = opts.stage ?? 'frames';
  const against = opts.against ?? DEFAULT_STAND_ANIMATION;
  if (asset.kind !== 'character' || animation === against) return [];
  const onDisk = project.framesOnDisk(asset.id, stage);
  const frames = onDisk[animation];
  const stand = onDisk[against];
  if (!frames || !stand) return [];
  const dirs = (opts.directions ?? asset.directions.filter(d => !(d in asset.mirror))).filter(d => frames[d]?.length && stand[d]?.length);
  const reports: ProportionReport[] = [];
  for (const direction of dirs) {
    const base = measureFigure(await decode(stand[direction][0]));
    if (!base) continue;
    const measures = (await Promise.all(frames[direction].map(async f => measureFigure(await decode(f))))).filter((m): m is FigureMeasure => !!m);
    if (!measures.length) continue;
    const mean = (k: keyof FigureMeasure) => measures.reduce((t, m) => t + m[k], 0) / measures.length;
    const head = round(mean('head') / Math.max(1, base.head), 2);
    const height = round(mean('height') / Math.max(1, base.height), 2);
    const where = `${animation}/${direction}`;
    const limit = headThreshold(direction, opts.minHeadRatio);
    const issues: QaIssue[] = [];
    if (head < limit) issues.push({ level: 'warn', where, message: `the head is ${head}× its ${against}'s width (below ${round(limit, 2)}): drawn with other proportions (taller and thinner, a smaller head). Redraw this direction` });
    if (height > 1.15 || height < 0.8) issues.push({ level: 'info', where, message: `the figure is ${height}× its ${against}'s height` });
    reports.push({ animation, direction, head, height, issues });
  }
  return reports;
}

/** A loop's seam above this many typical steps is a visible jump (qa_walk_cycle; animate_* { qa: { maxSeam } }) */
export const SEAM_MAX = 1.75;

export type SeamMeasure = { seam: number; diffs: number[]; typical: number; ratio: number };

/** A loop's last → first change against its typical step (the median frame-to-frame change) */
export function measureSeam(images: Rgba[]): SeamMeasure {
  const diffs = images.slice(1).map((img, i) => frameDiff(images[i], img));
  const seam = images.length > 1 ? frameDiff(images[images.length - 1], images[0]) : 0;
  const typical = median(diffs);
  return { seam, diffs, typical, ratio: typical > 0 ? seam / typical : seam > 0 ? Infinity : 1 };
}

/** A jump must beat both `max` typical steps and every step inside the cycle (steps are rarely even) */
export function seamJumps(m: SeamMeasure, max = SEAM_MAX): boolean {
  return m.diffs.length > 0 && m.ratio > max && m.seam > 1.25 * Math.max(...m.diffs);
}

/** Each direction's loop seam on one stage (raw by default: what animate_* { qa } checks before normalising) */
export async function qaSeams(project: Project, asset: AssetRecord, animation: string, opts: { stage?: FrameStage; directions?: string[]; maxSeam?: number } = {}): Promise<Map<string, { ratio: number; jumps: boolean }>> {
  const frames = project.framesOnDisk(asset.id, opts.stage ?? 'raw')[animation] ?? {};
  const out = new Map<string, { ratio: number; jumps: boolean }>();
  for (const d of opts.directions ?? asset.directions.filter(x => !(x in asset.mirror))) {
    const files = frames[d];
    if (!files || files.length < 3) continue;
    const m = measureSeam(await Promise.all(files.map(f => decode(f))));
    out.set(d, { ratio: round(m.ratio, 2), jumps: seamJumps(m, opts.maxSeam) });
  }
  return out;
}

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
  /** head width and height against the stand's, when there is one */
  proportions?: { head: number; height: number };
  issues: QaIssue[];
};

/** An animation with no contacts drawn from a 3D motion (action model:motion:<id>): the motion's foot plants on its frames */
function motionContacts(project: Project, asset: AssetRecord, animation: string, frames: number): { motion: string; contacts: number[] } | undefined {
  const spec = asset.animations[animation];
  const id = spec?.action?.match(/^model:motion:(.+)$/)?.[1];
  if (!spec || spec.contacts?.length || !id || frames < 2 || !hasMotion(project, id)) return undefined;
  const contacts = spriteContacts(getMotion(project, id).motion, frames);
  return contacts.length ? { motion: id, contacts } : undefined;
}

/**
 * When an animation has no contacts, record the foot plants QA found: the set
 * most directions agree on, if it's a plausible one (at most half the frames).
 * Returns what was recorded.
 */
function recordSuggestedContacts(project: Project, assetId: string, animation: string, reports: WalkCycleReport[]): number[] | undefined {
  const asset = project.asset(assetId);
  const spec = asset.animations[animation];
  if (!spec || spec.contacts?.length) return undefined;
  const votes = new Map<string, number>();
  for (const r of reports) {
    if (!r.suggestedContacts.length || r.suggestedContacts.length > r.frames / 2) continue;
    const key = r.suggestedContacts.join(',');
    votes.set(key, (votes.get(key) ?? 0) + 1);
  }
  const best = [...votes.entries()].sort((a, b) => b[1] - a[1])[0];
  if (!best) return undefined;
  const contacts = best[0].split(',').map(Number);
  project.updateAsset(assetId, { animations: { [animation]: { contacts } } });
  project.record({ assetId, op: 'qa_contacts', note: `${animation}: contacts [${contacts.join(', ')}] (suggested by QA, ${best[1]} of ${reports.length} direction(s) agree)`, affectsExport: false });
  return contacts;
}

export async function qaWalkCycle(
  project: Project,
  opts: { assetId: string; animation: string; direction?: string; tolerance?: number; stage?: FrameStage; recordContacts?: boolean }
): Promise<WalkCycleReport[]> {
  let asset = project.asset(opts.assetId);
  const stage = opts.stage ?? 'frames';
  const tol = opts.tolerance ?? 1;
  // frames before the asset's effects, when it has any (a baked ground shadow would hide where the feet are)
  const onDisk = (stage === 'frames' ? project.framesOnDisk(asset.id, 'base')[opts.animation] : undefined) ?? project.framesOnDisk(asset.id, stage)[opts.animation];
  if (!onDisk) throw new Error(`No ${stage} frames for "${opts.animation}"${stage === 'frames' ? ' — run normalise_frames first' : ''}`);
  // drawn from a 3D motion: its own foot plants, for every direction (QA 7.5: one direction's suggestion was recorded for all)
  const fromMotion = motionContacts(project, asset, opts.animation, Math.max(0, ...Object.values(onDisk).map(f => f.length)));
  if (fromMotion && opts.recordContacts !== false && !opts.direction) {
    project.updateAsset(asset.id, { animations: { [opts.animation]: { contacts: fromMotion.contacts } } });
    project.record({ assetId: asset.id, op: 'qa_contacts', note: `${opts.animation}: contacts [${fromMotion.contacts.join(', ')}] from motion ${fromMotion.motion}`, affectsExport: false });
    asset = project.asset(asset.id);
  }
  const spec = fromMotion && !asset.animations[opts.animation]?.contacts?.length ? { ...asset.animations[opts.animation], contacts: fromMotion.contacts } : asset.animations[opts.animation];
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
    const seamOf = measureSeam(images);
    const { diffs, typical, ratio: seamRatio } = seamOf;
    if (spec?.mode !== 'play-once-and-stop' && spec?.mode !== 'play-once-and-reset') {
      if (seamJumps(seamOf)) {
        issues.push({ level: 'warn', where, message: `loop seam: last → first changes ${round(seamRatio, 2)}× more than a typical step (visible jump)` });
      }
      else if (typical > 0 && seamRatio < 0.15) issues.push({ level: 'warn', where, message: 'last frame almost duplicates the first: the loop will hold for an extra frame' });
      // the same inside the cycle (seen live: two frames 33 bytes apart in a PixelLab walk)
      const held = diffs.flatMap((d, i) => (typical > 0 && d / typical < 0.15 ? [i + 1] : []));
      if (held.length) issues.push({ level: 'warn', where, message: `frame(s) ${held.join(', ')} almost duplicate the frame before: the animation will hold there` });
    }

    // Silhouette stability
    const areas = live.map(f => f.area);
    const meanArea = areas.reduce((t, a) => t + a, 0) / Math.max(1, areas.length);
    const areaWobble = meanArea ? range(areas) / meanArea : 0;
    // a skeleton's stride opens and closes the outline on purpose (seen live: 15-16% on every side-on walk, 3-5% facing the camera)
    if (areaWobble > (spec?.skeleton ? 0.25 : 0.15)) issues.push({ level: 'warn', where, message: `silhouette area varies ${Math.round(areaWobble * 100)}% across frames (shape popping or proportions drifting)` });
    const heightRange = range(live.map(f => f.height));
    const centreXRange = range(live.map(f => f.centreX));
    // a stride moves the outline's centre on purpose: a skeleton animation may sway as far as it was asked to, and a little more
    const swayLimit = Math.max(2, asset.canvas.width * 0.08, requestedSway(project, asset, opts.animation, dir) + 2);
    if (centreXRange > swayLimit) issues.push({ level: 'warn', where, message: `content centre sways ${centreXRange}px horizontally` });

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
  for (const p of await qaProportions(project, asset, opts.animation, { stage, directions: dirs })) {
    const r = reports.find(x => x.direction === p.direction);
    if (!r) continue;
    r.proportions = { head: p.head, height: p.height };
    r.issues.push(...p.issues);
  }
  if (opts.recordContacts !== false && !opts.direction) {
    const recorded = recordSuggestedContacts(project, asset.id, opts.animation, reports);
    if (recorded) {
      for (const r of reports) {
        r.issues = r.issues.map(i =>
          i.message.startsWith('no contacts set')
            ? { ...i, message: `no contacts were set; recorded frames ${recorded.join(', ')} as the foot plants (asset_update animations.${opts.animation}.contacts to change)` }
            : i
        );
      }
    }
  }
  return reports;
}

/** The bones that move most in a motion, by their joints */
const LIMBS = ['LEFT', 'RIGHT'].flatMap(side => [
  [`${side} SHOULDER`, `${side} ELBOW`],
  [`${side} ELBOW`, `${side} ARM`],
  [`${side} HIP`, `${side} KNEE`],
  [`${side} KNEE`, `${side} LEG`],
]);

/**
 * Below this share a frame has left its pose. In the live gate every one of 56
 * frames scored 1.00 against its own skeleton; against another frame's it fell
 * to 0.86-0.93 wherever the two poses really differ. Joints alone can't tell:
 * they stay on the sprite 83-100% of the time for the wrong pose.
 */
export const FOLLOW_WARN = 0.97;

/** The share of a pose's limbs, sampled a pixel apart, that lie on visible pixels of a frame */
export function limbCoverage(img: Rgba, pose: Joints, pad = 0): number {
  const visible = (x: number, y: number) => {
    const [px, py] = [Math.floor(x + pad), Math.floor(y + pad)];
    return px >= 0 && py >= 0 && px < img.width && py < img.height && img.data[(py * img.width + px) * 4 + 3] > 64;
  };
  let on = 0;
  let total = 0;
  for (const [from, to] of LIMBS) {
    const [a, b] = [pose[from], pose[to]];
    if (!a || !b) continue;
    const steps = Math.max(2, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y)));
    for (let i = 0; i <= steps; i++) {
      total++;
      if (visible(a.x + ((b.x - a.x) * i) / steps, a.y + ((b.y - a.y) * i) / steps)) on++;
    }
  }
  return total ? on / total : 1;
}

export type SkeletonFollowReport = {
  animation: string;
  direction: string;
  /** per frame: the share of the requested limbs that lie on the sprite */
  coverage: number[];
  issues: QaIssue[];
};

/** Whether frames drawn from a skeleton follow it: raw frames, because that's where the joints are */
export async function qaSkeletonFollow(project: Project, asset: AssetRecord, animation: string): Promise<SkeletonFollowReport[]> {
  const spec = asset.animations[animation];
  const motion = drawnFrom(project, asset, animation);
  if (!spec || !motion) return [];
  const reports: SkeletonFollowReport[] = [];
  for (const [direction, rest] of Object.entries(asset.rig?.rest ?? {})) {
    const files = project.listFrameFiles(asset.id, 'raw', animation, direction);
    if (!files.length || files.length !== spec.frames) continue;
    const poses = motion.joints(rest.joints, { pitch: cameraPitch(project, asset), direction }, spec.frames);
    const coverage: number[] = [];
    for (const [i, file] of files.entries()) coverage.push(round(limbCoverage(await decode(file), poses[i], motion.pad)));
    const off = coverage.flatMap((c, i) => (c < FOLLOW_WARN ? [i] : []));
    const issues: QaIssue[] = off.length
      ? [{ level: 'warn', where: `${animation}/${direction}`, message: `frame(s) ${off.join(', ')} left their pose: only ${Math.round(Math.min(...coverage) * 100)}% of the requested limbs are on the sprite (skeleton_render_guides over: raw shows it; redraw with a new seed)` }]
      : [];
    reports.push({ animation, direction, coverage, issues });
  }
  return reports;
}

export type QaReport = {
  assetId: string;
  status: 'pass' | 'warn' | 'fail';
  stage: FrameStage;
  issues: QaIssue[];
  walk: WalkCycleReport[];
  skeleton: SkeletonFollowReport[];
  /** head width and height against the stand, per animation and direction */
  proportions: ProportionReport[];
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
  const tileset = asset.kind === 'tileset';
  let stage: FrameStage = 'frames';
  let onDisk = project.framesOnDisk(asset.id, 'frames');
  if (!Object.keys(onDisk).length) {
    stage = 'raw';
    onDisk = project.framesOnDisk(asset.id, 'raw');
    issues.push({ level: 'error', where: asset.id, message: 'no normalised frames: run normalise_frames (checking raw frames instead)' });
  }
  if (!Object.keys(onDisk).length) {
    const none: QaIssue[] = [{ level: 'error', where: asset.id, message: 'no frames at all' }];
    recordQa(project, assetId, 'fail', stage, none);
    return { assetId, status: 'fail', stage, issues: none, walk: [], skeleton: [], proportions: [] };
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
        wrongSize = 0,
        backdrop = 0;
      const strayFrames: number[] = [];
      let strayPx = 0;
      for (const [i, f] of files.entries()) {
        const img = await decode(f);
        // tiles touch their edges by design, and terrain textures are full of separate specks
        const strays = tileset ? [] : visibleStrays(img);
        if (strays.length) {
          strayFrames.push(i + 1);
          strayPx += strays.reduce((t, c) => t + c.area, 0);
        }
        if (stage === 'frames' && (img.width !== asset.canvas.width || img.height !== asset.canvas.height)) wrongSize++;
        const box = alphaBBox(img);
        if (!box) {
          empty++;
          continue;
        }
        if (!tileset && (box.left === 0 || box.top === 0 || box.right === img.width - 1 || box.bottom === img.height - 1)) edge++;
        if (project.isPixelArt(asset) && softAlphaRatio(img) > 0.02) soft++;
        if (palette && offPaletteRatio(img, palette) > 0.01) off++;
        // tiles and scenes are meant to fill their frame
        if (!tileset && asset.kind !== 'scene' && hasBackdrop(img)) backdrop++;
      }
      if (empty) issues.push({ level: 'error', where, message: `${empty} empty frame(s)` });
      if (strayFrames.length) {
        issues.push({ level: 'warn', where, message: `detached specks (${strayPx} px) in frame(s) ${strayFrames.join(', ')}; clean_strays removes them` });
      }
      if (wrongSize) issues.push({ level: 'error', where, message: `${wrongSize} frame(s) not ${asset.canvas.width}×${asset.canvas.height}` });
      if (edge) issues.push({ level: 'warn', where, message: `${edge} frame(s) touch the canvas edge (content may be cut off)` });
      if (backdrop) issues.push({ level: 'warn', where, message: `${backdrop} frame(s) fill their whole box: that looks like a background, not a cut-out sprite; remove_background takes it off` });
      if (soft) issues.push({ level: 'warn', where, message: `${soft} frame(s) have soft (semi-transparent) edges; quantise_palette snaps alpha` });
      if (off) issues.push({ level: style.palette.enforce === 'quantise' ? 'error' : 'warn', where, message: `${off} frame(s) use colours outside the palette; run quantise_palette` });
    }
  }

  if (tileset && stage === 'frames') {
    const seams = await tileSeams(project, asset);
    for (const seam of seams.slice(0, 8)) {
      issues.push({ level: 'warn', where: `tiles ${seam.where}`, message: `visible seam (edge difference ${seam.diff}, ${seam.ratio}× the tiles' own texture)` });
    }
    if (seams.length > 8) issues.push({ level: 'warn', where: 'tiles', message: `${seams.length - 8} more seams` });
  }

  const walk: WalkCycleReport[] = [];
  for (const [anim, spec] of Object.entries(asset.animations)) {
    if (!onDisk[anim] || spec.frames < 2 || spec.derived) continue;
    if (spec.contacts?.length || /walk|run/i.test(anim)) {
      for (const r of await qaWalkCycle(project, { assetId, animation: anim, stage })) {
        walk.push(r);
        issues.push(...r.issues.filter(i => i.level !== 'info'));
      }
    }
  }

  const skeleton: SkeletonFollowReport[] = [];
  for (const anim of Object.keys(asset.animations)) {
    for (const r of await qaSkeletonFollow(project, asset, anim)) {
      skeleton.push(r);
      issues.push(...r.issues);
    }
  }

  // proportions against the stand, for what walk QA didn't cover; and hands where a motion holds them
  const proportions: ProportionReport[] = walk.flatMap(w => (w.proportions ? [{ animation: w.animation, direction: w.direction, ...w.proportions, issues: [] }] : []));
  for (const [anim, spec] of Object.entries(asset.animations)) {
    if (!onDisk[anim] || spec.derived || walk.some(w => w.animation === anim)) continue;
    for (const r of await qaProportions(project, asset, anim, { stage })) {
      proportions.push(r);
      issues.push(...r.issues.filter(i => i.level !== 'info'));
    }
  }
  const { qaHands } = await import('./rigmodel.js');
  for (const anim of Object.keys(asset.animations)) {
    for (const r of await qaHands(project, asset, anim)) issues.push(...r.issues);
  }

  if (Object.keys(asset.mirror).length && !tileset) {
    const pose = project.framesOnDisk(asset.id, 'raw')[DEFAULT_STAND_ANIMATION] ? DEFAULT_STAND_ANIMATION : asset.defaultAnimation;
    for (const c of pose ? await mirrorChecks(project, asset, pose) : []) {
      if (c.mismatch <= MIRROR_MISMATCH_WARN) continue;
      issues.push({
        level: 'warn',
        where: `mirror/${c.direction}`,
        message:
          c.method === 'real'
            ? `the provider's real ${c.direction} view differs from the flipped ${c.against} by ${Math.round(c.mismatch * 100)}%: the design may be one-sided (asset_set_mirror "generate" draws every direction)`
            : `the ${c.direction} view is ${Math.round(c.mismatch * 100)}% asymmetric, but east-facing directions are flips: anything held or worn on one side swaps sides (asset_set_mirror "generate" draws every direction)`,
      });
    }
  }

  const status = issues.some(i => i.level === 'error') ? 'fail' : issues.some(i => i.level === 'warn') ? 'warn' : 'pass';
  recordQa(project, assetId, status, stage, issues);
  return { assetId, status, stage, issues, walk, skeleton, proportions };
}

/** The last report on the record (Phase 12): asset stages and next steps read it. Leaves the export as it was. */
function recordQa(project: Project, assetId: string, status: QaReport['status'], stage: FrameStage, issues: QaIssue[]) {
  const count = (level: QaLevel) => issues.filter(i => i.level === level).length;
  const qa = {
    at: new Date().toISOString(),
    status,
    stage,
    counts: { error: count('error'), warn: count('warn'), info: count('info') },
    issues: issues.filter(i => i.level !== 'info').slice(0, 12),
  };
  // replaced whole: a merge would keep the last run's issues past this one's
  project.replaceAsset(assetId, a => void (a.qa = qa), 'qa_report');
}

export function formatIssues(issues: QaIssue[]): string {
  const icon: Record<QaLevel, string> = { error: '✗', warn: '!', info: '·' };
  return issues.map(i => `${icon[i.level]} ${i.where}: ${i.message}`).join('\n');
}
