import fs from 'node:fs';
import type { JobState, Provider } from '../providers/provider.js';
import type { Providers } from '../providers/registry.js';
import { isBusy, skeletonGenerations, whileBusy, type PixelLabClient, type SkeletonKeypoint } from '../providers/pixellab.js';
import { log, type ProviderName } from './env.js';
import type { PendingOp } from './db.js';
import { directionsToGenerate, toProviderDirection } from './directions.js';
import { collectPending, mergeResults, runOp, type OpResult } from './pipeline.js';
import type { Project } from './project.js';
import type { AnimationSpec, AssetRecord, BoneTrack, Easing, RestPose, Skeleton, SkeletonAnimation } from './schema.js';
import {
  JOINTS,
  MOTION_TEMPLATES,
  MOTION_TEMPLATE_NAMES,
  completeJoints,
  fitRest,
  humanoid,
  motionJoints,
  templateAnimation,
  type Joints,
  type MotionTemplate,
} from './skeleton.js';
import { alphaBBox, blank, blit, decode, encode, imageSize } from '../image/raw.js';
import { contactSheet, type ContactRow } from '../image/sheet.js';
import { drawSkeleton, guideScale } from '../image/skeleton.js';

/** The skeleton endpoints take images up to this size, and 3 to 15 frames */
const MAX_IMAGE = 256;
const FRAME_LIMITS = { min: 3, max: 15 };

/** Joints are kept this many px inside a frame, so a limb at the edge still has somewhere to be drawn */
const MARGIN = 2;

const PITCH_BY_VIEW: Record<string, number> = { side: 0, 'low top-down': 30, 'high top-down': 50 };

/** Degrees the game's camera looks down, from the view providers are asked to draw */
export function cameraPitch(project: Project): number {
  const style = project.styleGuide();
  const byProjection = style.projection === 'side' ? 'side' : style.projection === 'top-down' ? 'high top-down' : 'low top-down';
  return PITCH_BY_VIEW[style.providerStyle.pixellab.view ?? byProjection];
}

// -----------------------------------------------------------------------------
// Skeleton files
// -----------------------------------------------------------------------------

/** Make a skeleton, or add templates to one that exists (a motion already there is kept) */
export function createSkeleton(project: Project, opts: { id?: string; templates?: MotionTemplate[] } = {}) {
  project.assertInitialised();
  const id = opts.id ?? 'humanoid';
  const skeleton = project.hasSkeleton(id) ? project.skeleton(id) : humanoid(id);
  const added: string[] = [];
  for (const template of opts.templates ?? MOTION_TEMPLATE_NAMES) {
    const name = templateAnimation(template);
    if (name in skeleton.animations) continue;
    skeleton.animations[name] = MOTION_TEMPLATES[template]();
    added.push(name);
  }
  return { skeleton: project.saveSkeleton(skeleton), added };
}

/** The skeleton an operation means: the one named, the asset's, or the only one there is (made if there are none) */
export function resolveSkeleton(project: Project, asset?: AssetRecord, id?: string): Skeleton {
  const wanted = id ?? asset?.rig?.skeleton;
  if (wanted) return project.skeleton(wanted);
  const all = project.listSkeletons();
  if (all.length > 1) throw new Error(`Several skeletons exist (${all.join(', ')}): name one with skeletonId.`);
  return all.length ? project.skeleton(all[0]) : createSkeleton(project).skeleton;
}

function motionOf(skeleton: Skeleton, name: string): SkeletonAnimation {
  const motion = skeleton.animations[name];
  if (!motion) {
    throw new Error(`Skeleton "${skeleton.id}" has no animation "${name}" (it has: ${Object.keys(skeleton.animations).join(', ') || 'none'}). Add it with skeleton_animate.`);
  }
  return motion;
}

export type MotionKey = {
  /** 0 to 1 */
  at: number;
  /** a named pose of the skeleton to start from */
  pose?: string;
  /** bone angles (over the pose's) */
  bones?: Record<string, number>;
};

export type MotionOptions = {
  skeletonId?: string;
  animation: string;
  template?: MotionTemplate;
  keys?: MotionKey[];
  tracks?: Record<string, BoneTrack>;
  easing?: Easing;
  frames?: number;
  duration?: number;
  mode?: SkeletonAnimation['mode'];
  contacts?: number[];
  groundLock?: boolean;
  /** named poses to store on the skeleton, usable in keys */
  poses?: Record<string, Record<string, number>>;
};

/** Key poses as tracks: a bone's stops are the keys that mention it */
function keysToTracks(skeleton: Skeleton, keys: MotionKey[], easing: Easing | undefined, loops: boolean): Record<string, BoneTrack> {
  const stops = new Map<string, { progress: number; value: number }[]>();
  for (const key of [...keys].sort((a, b) => a.at - b.at)) {
    if (key.pose && !skeleton.poses[key.pose]) throw new Error(`Skeleton "${skeleton.id}" has no pose "${key.pose}"`);
    const angles = { ...(key.pose ? skeleton.poses[key.pose] : {}), ...key.bones };
    for (const [bone, value] of Object.entries(angles)) {
      if (!stops.has(bone)) stops.set(bone, []);
      stops.get(bone)!.push({ progress: key.at, value });
    }
  }
  const tracks: Record<string, BoneTrack> = {};
  for (const [bone, list] of stops) {
    // a loop returns to where it started
    if (loops && list.at(-1)!.progress < 1) list.push({ progress: 1, value: list[0].value });
    tracks[bone] = { stops: list, interpolationFunction: easing };
  }
  return tracks;
}

/** Add or change a motion: from a template, key poses or tracks; other fields keep their values */
export function setMotion(project: Project, opts: MotionOptions) {
  const skeleton = resolveSkeleton(project, undefined, opts.skeletonId);
  Object.assign(skeleton.poses, opts.poses);
  const base = opts.template ? MOTION_TEMPLATES[opts.template]() : skeleton.animations[opts.animation];
  const frames = opts.frames ?? base?.frames ?? 8;
  const mode = opts.mode ?? base?.mode ?? 'repeat';
  const keyed = opts.keys?.length ? keysToTracks(skeleton, opts.keys, opts.easing, mode === 'repeat') : {};
  const tracks = { ...base?.tracks, ...keyed, ...opts.tracks };
  if (!Object.keys(tracks).length) throw new Error('Give a template, keys or tracks: this motion has no tracks yet.');
  const contacts = opts.contacts ?? base?.contacts;
  if (contacts?.some(c => c >= frames)) throw new Error(`Contacts must be frames below ${frames}.`);
  skeleton.animations[opts.animation] = {
    duration: opts.duration ?? base?.duration ?? frames / 10,
    frames,
    mode,
    contacts,
    groundLock: opts.groundLock ?? base?.groundLock ?? true,
    tracks,
  };
  return project.saveSkeleton(skeleton);
}

// -----------------------------------------------------------------------------
// Rest poses
// -----------------------------------------------------------------------------

export function stillOf(project: Project, asset: AssetRecord, animation: string, direction: string): string {
  const file = project.listFrameFiles(asset.id, 'raw', animation, direction)[0];
  if (!file) throw new Error(`No raw/${animation}/${direction} still. Generate the character's still poses first (generate_character, or generate_image + generate_rotation).`);
  return file;
}

async function assertSize(file: string, project: Project) {
  const size = await imageSize(file);
  if (size.width > MAX_IMAGE || size.height > MAX_IMAGE) {
    throw new Error(`${project.rel(file)} is ${size.width}×${size.height}; the skeleton endpoints take images up to ${MAX_IMAGE}×${MAX_IMAGE}. Lower resolution.workingScale.`);
  }
  return size;
}

export type EstimateOptions = {
  assetId: string;
  skeletonId?: string;
  /** the still to read (default: the asset's default animation, else stand) */
  animation?: string;
  directions?: string[];
  /** pixellab reads the joints from the image (0.1 generations each); fit places a typical body in the sprite's bounds (free, rough) */
  method?: 'pixellab' | 'fit';
  timeoutSec?: number;
};

/** Find a character's joints in each direction's still and keep them on the asset */
export async function estimateRest(project: Project, providers: Providers, opts: EstimateOptions): Promise<OpResult & { sheet: Buffer }> {
  let asset = project.asset(opts.assetId);
  const skeleton = resolveSkeleton(project, asset, opts.skeletonId);
  asset = project.updateAsset(asset.id, { rig: { skeleton: skeleton.id } });
  const animation = opts.animation ?? asset.defaultAnimation ?? 'stand';
  const directions = directionsToGenerate(asset, opts.directions);
  if (!directions.length) throw new Error(`None of those directions belong to "${asset.id}" (${asset.directions.join(', ')}).`);
  const stills = directions.map(direction => ({ direction, file: stillOf(project, asset, animation, direction) }));
  const method = opts.method ?? (providers.has('pixellab') ? 'pixellab' : 'fit');

  const warnings: string[] = [];
  const results: OpResult[] = [];
  if (method === 'fit') {
    const pitch = cameraPitch(project);
    for (const { direction, file } of stills) {
      const box = alphaBBox(await decode(file));
      if (!box) throw new Error(`${project.rel(file)} is empty.`);
      const rest: RestPose = { animation, size: await imageSize(file), joints: fitRest(box, direction, pitch), source: 'fit' };
      project.editAsset(asset.id, { rig: { rest: { [direction]: rest } } }, 'skeleton_estimate');
    }
    warnings.push('These joints are a typical body fitted to the sprite, not read from it: check them on the sheet.');
  } else {
    const client = providers.pixellab(project);
    for (const s of stills) await assertSize(s.file, project);
    const failed: string[] = [];
    let firstError: unknown;
    for (const { direction, file } of stills) {
      try {
        results.push(
          await runOp(project, providers, {
            asset,
            provider: client,
            op: 'skeleton_estimate',
            kind: 'skeleton',
            timeoutSec: opts.timeoutSec ?? 60,
            target: { stage: 'raw', animation, direction },
            estimate: { amount: 0.1, unit: 'generations' },
            note: `rest pose of ${animation}/${direction}`,
            affectsExport: false,
            submit: () => client.estimateSkeleton(fs.readFileSync(file)),
          })
        );
      } catch (e) {
        firstError ??= e;
        failed.push(direction);
        warnings.push(`${direction}: estimate failed: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    // nothing came back (or was paid for): fail outright
    if (!results.length) throw firstError;
    if (failed.length) warnings.push(`Run skeleton_estimate again with directions: [${failed.map(d => `"${d}"`).join(', ')}].`);
  }
  const merged = mergeResults(asset.id, results);
  return { ...merged, warnings: [...warnings, ...merged.warnings], sheet: await restSheet(project, project.asset(asset.id), directions) };
}

/** Keypoints as PixelLab returns them: fractions of the image, though labels and scale aren't taken on trust */
function parseKeypoints(payload: unknown, size: { width: number; height: number }): Joints {
  const list = (payload as Record<string, unknown> | undefined)?.keypoints;
  if (!Array.isArray(list)) return {};
  const points = list.filter(p => typeof p?.x === 'number' && typeof p?.y === 'number' && typeof p?.label === 'string');
  const pixels = points.some(p => p.x > 1 || p.y > 1);
  const joints: Joints = {};
  for (const p of points) {
    const label = p.label.toUpperCase().replace(/_/g, ' ').trim();
    joints[label] = {
      x: pixels ? p.x : p.x * size.width,
      y: pixels ? p.y : p.y * size.height,
      ...(typeof p.z_index === 'number' ? { z: Math.round(p.z_index) } : {}),
    };
  }
  return joints;
}

/** A finished /estimate-skeleton: the joints become the direction's rest pose */
export async function importEstimate(project: Project, provider: Provider, assetId: string, op: PendingOp, jobs: JobState[]): Promise<string[]> {
  const { animation, direction } = op.target ?? {};
  if (!animation || !direction) return [`${op.id}: no direction recorded for this estimate.`];
  const size = await imageSize(stillOf(project, project.asset(assetId), animation, direction));
  const found = parseKeypoints(provider.jobPayload(jobs[0]), size);
  if (!Object.keys(found).length) return [`${direction}: ${provider.name} found no skeleton in the image.`];
  const { joints, filled, missing } = completeJoints(found);
  const rest: RestPose = { animation, size, joints, source: 'estimate' };
  project.updateAsset(assetId, { rig: { rest: { [direction]: rest } } });
  const warnings: string[] = [];
  if (filled.length) warnings.push(`${direction}: guessed ${filled.join(', ')} from the rest of the head.`);
  if (missing.length) warnings.push(`${direction}: no ${missing.join(', ')}. It can't be animated until it has them; try method "fit".`);
  return warnings;
}

/** Each direction's still with its rest skeleton on it */
export async function restSheet(project: Project, asset: AssetRecord, directions: string[]): Promise<Buffer> {
  const smooth = project.styleGuide().render !== 'pixel';
  const rows: ContactRow[] = [];
  for (const direction of directions) {
    const rest = asset.rig?.rest[direction];
    if (!rest) continue;
    const file = stillOf(project, asset, rest.animation, direction);
    // barely faded: the sheet is for judging joints on the character, and fading turns dark colours grey
    const frame = await drawSkeleton(rest.joints, rest.size, { over: fs.readFileSync(file), dim: 0.85, smooth });
    rows.push({ label: direction, note: rest.source, frames: [frame], captions: ['rest'] });
  }
  return contactSheet(rows, { title: `${asset.id}: rest poses`, smooth });
}

// -----------------------------------------------------------------------------
// Guides
// -----------------------------------------------------------------------------

export type GuideOptions = {
  /** without one, the motion is shown on a stand-in figure */
  assetId?: string;
  skeletonId?: string;
  animation: string;
  directions?: string[];
  frames?: number;
  /** draw over the rest still (default), the raw frames drawn from this motion, or nothing */
  over?: 'rest' | 'raw' | 'none';
};

/** A stand-in rest pose, so a motion can be looked at before any character has one */
const STAND_IN = { width: 64, height: 64, box: { left: 20, top: 4, right: 43, bottom: 61 } };

/**
 * Draw a motion, frame by frame and free of charge. With an asset, the
 * skeletons are also saved under guides/, each on transparency, for use as
 * references. `over: 'raw'` lays the requested skeletons on what came back, to
 * check a provider followed them.
 */
export async function renderGuides(project: Project, opts: GuideOptions): Promise<{ sheet: Buffer; written: string[]; warnings: string[] }> {
  const asset = opts.assetId ? project.asset(opts.assetId) : undefined;
  const spec: AnimationSpec | undefined = asset?.animations[opts.animation];
  const over = opts.over ?? 'rest';
  if (over === 'raw' && !asset) throw new Error('over: "raw" needs an assetId.');
  if (over === 'raw' && !spec?.skeleton) throw new Error(`"${opts.animation}" wasn't drawn from a skeleton, so there's nothing to compare it with.`);
  const skeleton = resolveSkeleton(project, asset, opts.skeletonId ?? spec?.skeleton?.id);
  const motion = motionOf(skeleton, spec?.skeleton?.animation ?? opts.animation);
  const pitch = cameraPitch(project);
  const frames = over === 'raw' ? spec!.frames : opts.frames ?? motion.frames;
  const pad = over === 'raw' ? spec!.skeleton!.pad : 0;
  const smooth = project.styleGuide().render !== 'pixel';
  const directions = asset ? directionsToGenerate(asset, opts.directions) : opts.directions ?? (pitch === 0 ? ['right'] : ['s', 'w', 'n']);

  const rows: ContactRow[] = [];
  const written: string[] = [];
  const warnings: string[] = [];
  for (const direction of directions) {
    const rest = asset?.rig?.rest[direction];
    if (asset && !rest) warnings.push(`${direction}: no rest pose yet; drawn on a typical body. Run skeleton_estimate.`);
    const size = rest?.size ?? { width: STAND_IN.width, height: STAND_IN.height };
    const joints = rest?.joints ?? fitRest(STAND_IN.box, direction, pitch);
    const poses = motionJoints(skeleton, motion, joints, { pitch, direction }, frames);
    const scale = guideScale(size.height);
    // room for limbs that leave the frame, as animate_from_skeleton gives them
    const margin = over === 'raw' ? pad : overflow(poses, size);
    const framed = { width: size.width + margin * 2, height: size.height + margin * 2 };

    const still = rest && over === 'rest' ? await padded(stillOf(project, asset!, rest.animation, direction), margin) : undefined;
    const rawFiles = asset && over === 'raw' ? project.listFrameFiles(asset.id, 'raw', opts.animation, direction) : [];
    if (over === 'raw' && !rawFiles.length) {
      warnings.push(`${direction}: no raw frames for ${opts.animation}.`);
      continue;
    }

    const drawn: Buffer[] = [];
    for (const [i, pose] of poses.entries()) {
      const backdrop = rawFiles[i] ? fs.readFileSync(rawFiles[i]) : still;
      drawn.push(await drawSkeleton(pose, framed, { over: backdrop, dim: rawFiles[i] ? 0.75 : 0.35, scale, offset: margin, smooth }));
    }
    rows.push({ label: direction, note: over === 'raw' ? 'requested skeleton on the frames' : `${frames} frames`, frames: drawn });
    if (asset && over !== 'raw') {
      const plain = await Promise.all(poses.map(pose => drawSkeleton(pose, framed, { scale, offset: margin })));
      written.push(...project.writeFrames(asset.id, 'guides', opts.animation, direction, plain));
    }
  }
  const sheet = await contactSheet(rows, { title: `${asset?.id ?? skeleton.id}: ${opts.animation}`, smooth });
  return { sheet, written: written.map(f => project.rel(f)), warnings };
}

// -----------------------------------------------------------------------------
// Animation
// -----------------------------------------------------------------------------

export type SkeletonAnimateOptions = {
  assetId: string;
  /** the skeleton's animation */
  animation: string;
  /** the name to give it on the asset (default: the same) */
  as?: string;
  skeletonId?: string;
  directions?: string[];
  frames?: number;
  fps?: number;
  mode?: AnimationSpec['mode'];
  /** the motion's short label for the model (default: the animation's name) */
  action?: string;
  /** the body a joint's depth comes from: mannequin (default), bear, cat, dog, horse, lion */
  templateId?: string;
  seed?: number;
  timeoutSec?: number;
  provider?: ProviderName;
};

/** How far the joints reach past a frame, keeping them MARGIN px inside it */
function overflow(poses: Joints[], size: { width: number; height: number }): number {
  let over = 0;
  for (const pose of poses) {
    for (const j of Object.values(pose)) {
      over = Math.max(over, MARGIN - j.x, MARGIN - j.y, j.x - (size.width - 1 - MARGIN), j.y - (size.height - 1 - MARGIN));
    }
  }
  return Math.ceil(over);
}

function toKeypoints(joints: Joints, size: { width: number; height: number }, pad: number): SkeletonKeypoint[] {
  const fraction = (v: number, whole: number) => Math.round(Math.min(1, Math.max(0, (v + pad) / whole)) * 10000) / 10000;
  return JOINTS.map(label => ({
    label,
    x: fraction(joints[label].x, size.width + pad * 2),
    y: fraction(joints[label].y, size.height + pad * 2),
    z_index: joints[label].z,
  }));
}

async function padded(file: string, pad: number): Promise<Buffer> {
  if (!pad) return fs.readFileSync(file);
  const img = await decode(file);
  const out = blank(img.width + pad * 2, img.height + pad * 2);
  blit(img, out, pad, pad);
  return encode(out);
}

/**
 * Draw a skeleton's motion on a character. Every direction is its own op, recorded
 * before anything waits on it. They're sent as fast as the account allows: a tier
 * with several job slots runs them side by side, and one with a single slot gets
 * a 429 until the job before it finishes (about 2 to 5 minutes each).
 */
export async function animateFromSkeleton(project: Project, providers: Providers, opts: SkeletonAnimateOptions): Promise<OpResult> {
  const asset = project.asset(opts.assetId);
  const skeleton = resolveSkeleton(project, asset, opts.skeletonId);
  const motion = motionOf(skeleton, opts.animation);
  const provider = providers.choose(project, 'skeleton', opts.provider ?? 'pixellab');
  const client = provider as PixelLabClient;

  const name = opts.as ?? opts.animation;
  const frames = opts.frames ?? motion.frames;
  if (frames < FRAME_LIMITS.min || frames > FRAME_LIMITS.max) {
    throw new Error(`Skeleton animation takes ${FRAME_LIMITS.min} to ${FRAME_LIMITS.max} frames; "${opts.animation}" would be ${frames}.`);
  }
  const directions = directionsToGenerate(asset, opts.directions);
  if (!directions.length) throw new Error(`None of those directions belong to "${asset.id}" (${asset.directions.join(', ')}).`);
  const unposed = directions.filter(d => !asset.rig?.rest[d]);
  if (unposed.length) throw new Error(`No rest pose for ${unposed.join(', ')}. Run skeleton_estimate first.`);

  const pitch = cameraPitch(project);
  const plans = await Promise.all(
    directions.map(async direction => {
      const providerDir = toProviderDirection(direction);
      if (!providerDir) throw new Error(`Direction "${direction}" has no PixelLab equivalent; use compass names (s, sw, w …) or left/right/up/down.`);
      const rest = asset.rig!.rest[direction];
      const incomplete = JOINTS.filter(j => !rest.joints[j]);
      if (incomplete.length) throw new Error(`The ${direction} rest pose has no ${incomplete.join(', ')}. Run skeleton_estimate again.`);
      const file = stillOf(project, asset, rest.animation, direction);
      await assertSize(file, project);
      return { direction, providerDir, rest, file, poses: motionJoints(skeleton, motion, rest.joints, { pitch, direction }, frames) };
    })
  );

  const warnings: string[] = [];
  // the same margin in every direction, so frames stay comparable; redrawing some
  // directions keeps the margin of the ones already drawn, which `pad` also describes
  const earlier = asset.animations[name]?.skeleton;
  const kept = earlier?.id === skeleton.id && earlier.animation === opts.animation ? earlier.pad : 0;
  const needed = Math.max(kept, ...plans.map(p => overflow(p.poses, p.rest.size)));
  const room = Math.floor((MAX_IMAGE - Math.max(...plans.map(p => Math.max(p.rest.size.width, p.rest.size.height)))) / 2);
  const pad = Math.min(needed, room);
  if (needed > pad) warnings.push(`The motion reaches ${needed - pad}px past the ${MAX_IMAGE}px limit; those joints were held at the edge.`);

  const scaled = (c: number) => Math.round((c * frames) / motion.frames) % frames;
  project.updateAsset(asset.id, {
    animations: {
      [name]: {
        frames,
        fps: opts.fps ?? asset.animations[name]?.fps ?? Math.round((motion.frames / motion.duration) * 10) / 10,
        mode: opts.mode ?? motion.mode,
        // null clears contacts left by an earlier motion (and only an existing key may be null)
        ...(motion.contacts ? { contacts: motion.contacts.map(scaled) } : asset.animations[name]?.contacts ? { contacts: null } : {}),
        action: `skeleton:${skeleton.id}/${opts.animation}`,
        skeleton: { id: skeleton.id, animation: opts.animation, pad },
      },
    },
  });

  const style = project.styleGuide();
  const timeoutSec = opts.timeoutSec ?? 600;
  const deadline = Date.now() + timeoutSec * 1000;
  const results: OpResult[] = [];
  /** Import whatever has finished, so waiting for a job slot doesn't hold back frames that are ready */
  const collect = async (timeout: number) => {
    results.push(await collectPending(project, providers, asset.id, timeout, results.flatMap(r => r.pending.map(p => p.id))));
  };
  let unsent: string[] = [];
  let firstError: unknown;
  for (const [i, plan] of plans.entries()) {
    const first = await padded(plan.file, pad);
    const send = () =>
      client.animateWithSkeleton({
        // the frame and the skeletons carry the style and the pose: this is what it looks like
        description: asset.description,
        action: opts.action ?? opts.animation,
        direction: plan.providerDir,
        firstFrame: first,
        firstFrameKeypoints: toKeypoints(plan.rest.joints, plan.rest.size, pad),
        keypoints: plan.poses.map(pose => toKeypoints(pose, plan.rest.size, pad)),
        view: style.providerStyle.pixellab.view,
        templateId: opts.templateId,
        seed: opts.seed,
      });
    try {
      results.push(
        await runOp(project, providers, {
          asset,
          provider,
          op: 'animate_from_skeleton',
          kind: 'animation',
          timeoutSec: 0,
          estimate: { amount: skeletonGenerations(frames), unit: 'generations' },
          note: `${name} (${plan.direction}): ${skeleton.id}/${opts.animation}`,
          extra: { animation: name, frameCount: frames },
          submit: async () => {
            const sub = await whileBusy(send, { deadline, interval: client.pollInterval, label: plan.direction, onBusy: () => collect(0) });
            sub.jobs = sub.jobs.map(j => ({ ...j, direction: plan.providerDir }));
            return sub;
          },
        })
      );
    } catch (e) {
      firstError ??= e;
      const message = e instanceof Error ? e.message : String(e);
      if (isBusy(e)) {
        warnings.push(`${plan.direction}: PixelLab was still busy at the timeout (${message})`);
        unsent = plans.slice(i).map(p => p.direction);
        break;
      }
      warnings.push(`${plan.direction}: animate request failed: ${message}`);
    }
  }
  // nothing was submitted (or paid for): fail outright
  if (!results.length && firstError) throw firstError;
  if (unsent.length) {
    warnings.push(
      `Not sent within the ${timeoutSec}s timeout: ${unsent.join(', ')}. Once the pending jobs are collected (job_wait), ` +
        `call animate_from_skeleton again with directions: [${unsent.map(d => `"${d}"`).join(', ')}].`
    );
  }
  for (const w of warnings) log(w);

  await collect(Math.max(0, (deadline - Date.now()) / 1000));
  const merged = mergeResults(asset.id, results);
  // an op can be pending in several results by now: what's still pending is what the last check says
  const pending = results.at(-1)!.pending;
  return { ...merged, pending, warnings: [...warnings, ...merged.warnings] };
}
