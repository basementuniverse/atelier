import fs from 'node:fs';
import { NeedsConfirmation } from './confirm.js';
import path from 'node:path';
import { Project, type FrameStage } from './project.js';
import { refreshNormals } from './normals.js';
import { pixelateFrames, pixelatePalette } from './pixelate.js';
import type { AnimationSpec, AssetRecord, Body, Motion, PixelLabProportions } from './schema.js';
import { checkSeam, motionSeconds, useMotion } from './motions.js';
import { bodyOf } from './motion3d.js';
import { encodeVideo, mannequinFrames } from './mannequin.js';
import { cameraPitch } from './rig.js';
import { log, type ProviderName } from './env.js';
import { ROUTES, type Providers } from '../providers/registry.js';
import { LUDO_POSE_CREDITS, LUDO_VIEW, LudoClient, nearestDuration, type LudoPose, type LudoViewPerspective } from '../providers/ludo.js';
import type { MotionPreset } from '../providers/provider.js';
import { largestSource, perspectiveFor } from './proxy.js';
import { directionsToGenerate, fromProviderDirection, generatedDirections, toProviderDirection, yawOf } from './directions.js';
import {
  DEFAULT_STAND_ANIMATION,
  applyMirror,
  buildPrompt,
  mergeResults,
  runOp,
  saveSource,
  submitEach,
  workingSize,
  type OpResult,
} from './pipeline.js';
import { generateCharacterFromImage } from './generate.js';
import { frontReference, readFrameRef, readStyleReferences } from './references.js';
import { styleCharacter } from './styleFrom.js';
import { applyAssetEffects } from './effects.js';
import { PixelLabClient, PixelLabError, characterEndpoint, extractCharacterId, isBusy, whileBusy } from '../providers/pixellab.js';
import { normaliseFrames, type NormaliseReport } from '../image/normalise.js';
import { decode, encode, imageSize } from '../image/raw.js';
import { findStrays, removeComponents } from '../image/strays.js';
import { contactSheet, sliceGrid, type ContactRow } from '../image/sheet.js';
import { extractPalette, offPaletteRatio, paletteStrip, quantise, readPaletteFile, writePaletteFile, hex, type RGB } from '../image/palette.js';
import { animatedGif } from '../image/gif.js';

export { applyMirror, buildPrompt, collectPending, DEFAULT_STAND_ANIMATION, type OpResult } from './pipeline.js';
export { readFrameRef } from './references.js';

// -----------------------------------------------------------------------------
// Characters
// -----------------------------------------------------------------------------

function readPaletteImage(project: Project): string | undefined {
  const file = project.styleGuide().providerStyle.pixellab.colorImage;
  if (!file) return undefined;
  const p = path.resolve(project.styleDir, file);
  if (!fs.existsSync(p)) throw new Error(`Palette image not found: ${project.rel(p)}`);
  return fs.readFileSync(p).toString('base64');
}

/** PixelLab accepts character sizes from 16 to 128 */
const PIXELLAB_CHARACTER_SIZE = { min: 16, max: 128 };

/**
 * The image_size to ask PixelLab for. It is the character's size, not the
 * canvas: standard mode draws a character about that tall (a 64 request gave
 * 65-69 px figures on 92 px canvases), so asking for the full canvas always
 * overflows it. Ask for characterFill (default 0.85) of the height above the
 * baseline, scaled to the working resolution.
 */
export function pixellabCharacterSize(project: Project, asset: AssetRecord): { size: { width: number; height: number }; warning?: string } {
  const style = project.styleGuide();
  const fill = style.providerStyle.pixellab.characterFill ?? 0.85;
  const scale = style.resolution.workingScale;
  const room = Math.min(asset.baselineY + 1, asset.canvas.height) * scale;
  const wanted = Math.round(room * fill);
  const n = Math.max(PIXELLAB_CHARACTER_SIZE.min, Math.min(PIXELLAB_CHARACTER_SIZE.max, wanted));
  const warning =
    wanted > PIXELLAB_CHARACTER_SIZE.max
      ? `PixelLab characters are at most ${PIXELLAB_CHARACTER_SIZE.max}px; asked for ${n} (wanted ${wanted}). Lower resolution.workingScale or expect a small character.`
      : undefined;
  return { size: { width: n, height: n }, warning };
}

/**
 * A character in every direction the asset needs. PixelLab creates a
 * persistent character (and can animate it later by id). Other providers draw
 * the first direction as an image, then rotate it (generate_image + generate_rotation).
 */
export async function generateCharacter(
  project: Project,
  providers: Providers,
  opts: {
    assetId: string;
    extraPrompt?: string;
    seed?: number;
    animation?: string;
    timeoutSec?: number;
    templateId?: string;
    /** PixelLab body proportions (default: the style guide's) */
    proportions?: PixelLabProportions;
    provider?: ProviderName;
    /** the character to build on (a concept or a south-facing sprite): frame references, ref: specs or project-relative paths (default: the asset's references) */
    references?: string[];
    /** style references for this call instead of the style guide's ([] for none) */
    styleReferences?: string[];
    /** Phase 21: another character to draw this one in the style of (its asset id): PixelLab's style_character_id, always pro */
    styleFrom?: string;
  }
): Promise<OpResult> {
  const asset = project.asset(opts.assetId);
  const style = project.styleGuide();
  if (opts.styleFrom && opts.provider && opts.provider !== 'pixellab') {
    throw new Error(`styleFrom draws a character in another's style through PixelLab's style character. For ${opts.provider}, pass styleReferences with that character's stills instead (e.g. its raw/stand/s still).`);
  }
  const chosen = opts.provider ?? (opts.styleFrom ? 'pixellab' : ROUTES[style.render].find(n => providers.has(n)));
  if (!chosen) throw new Error('No provider key is configured for characters. Add PIXELLAB_API_KEY, LUDO_API_KEY or OPENAI_API_KEY to .env.');
  if (chosen !== 'pixellab') {
    return generateCharacterFromImage(project, providers, { ...opts, provider: chosen });
  }

  const client = providers.pixellab(project);
  const wanted = generatedDirections(asset.directions, asset.mirror);
  const providerDirs = wanted.map(d => {
    const p = toProviderDirection(d);
    if (!p) throw new Error(`Direction "${d}" has no PixelLab equivalent; use compass names (s, sw, w …) or left/right/up/down.`);
    return p;
  });
  const needs8 = providerDirs.some(d => d.includes('-'));
  const pl = style.providerStyle.pixellab;
  const sized = pixellabCharacterSize(project, asset);
  const front = frontReference(project, asset, opts.references);
  const styleImages = readStyleReferences(project, asset, opts.styleReferences);
  const styled = opts.styleFrom ? await styleCharacter(project, opts.styleFrom) : undefined;
  const pro = pl.characterMode === 'pro' || !!styled;
  const warnings = [sized.warning, ...(styled?.warnings ?? [])].filter((w): w is string => !!w);
  let imageSize = sized.size;
  if (styled?.content) {
    // the style character's figure must fit in the new one's frame (seen live: 64 px against a 34×68 figure failed)
    // with a little room: PixelLab measures every view, and ours may have missed a flipped one (it saw 34×68 where the stills gave 30×68)
    const need = { width: Math.ceil(styled.content.width * 1.1), height: Math.ceil(styled.content.height * 1.05) };
    const grown = { width: Math.max(imageSize.width, need.width), height: Math.max(imageSize.height, need.height) };
    if (grown.width > 168 || grown.height > 168) throw new Error(`styleFrom: "${opts.styleFrom}"'s figure is ${styled.content.width}×${styled.content.height} px, and PixelLab's pro characters are at most 168 px, so it can't be the style character.`);
    if (grown.width !== imageSize.width || grown.height !== imageSize.height) {
      warnings.push(`Asked PixelLab for ${grown.width}×${grown.height} px (not ${imageSize.width}×${imageSize.height}) so ${opts.styleFrom}'s ${styled.content.width}×${styled.content.height} px figure fits, as its style character needs.`);
    }
    imageSize = grown;
  }
  if (front && front.of > 1) warnings.push(`PixelLab characters take one reference; used ${front.name} of ${front.of}.`);
  if (styled && styleImages.length && opts.styleReferences === undefined) {
    // the style character carries the style; the guide's references would fight it
  } else if (styleImages.length && !front && !pro) {
    warnings.push(
      "PixelLab's standard characters take no style image, so the style references weren't used. Set providerStyle.pixellab.characterMode to 'pro' (10-25 generations) to use them."
    );
  }
  const request = {
    description: buildPrompt(project, asset, opts.extraPrompt),
    imageSize,
    directions: (needs8 || styled ? 8 : 4) as 4 | 8,
    mode: styled ? ('pro' as const) : pl.characterMode,
    seed: opts.seed,
    templateId: opts.templateId,
    proportions: opts.proportions ?? pl.proportions,
    outline: pl.outline,
    shading: pl.shading,
    detail: pl.detail,
    view: pl.view,
    colorImage: readPaletteImage(project),
    forceColors: pl.forceColors,
    reference: front?.png,
    styleImage: pro && !(styled && opts.styleReferences === undefined) ? styleImages[0] : undefined,
    styleCharacterId: styled?.characterId,
  };
  const result = await runOp(project, providers, {
    asset,
    provider: client,
    op: 'generate_character',
    kind: 'character',
    timeoutSec: opts.timeoutSec ?? (request.mode === 'pro' ? 300 : 120),
    submit: () => client.createCharacter(request),
    onSubmitted: sub => {
      const characterId = extractCharacterId(sub.response);
      if (characterId) project.updateAsset(asset.id, { provider: { pixellab: { characterId } } });
    },
    extra: sub => ({ characterId: extractCharacterId(sub.response), animation: opts.animation ?? DEFAULT_STAND_ANIMATION }),
    note: `pixellab character (${characterEndpoint(request)}), ${imageSize.width}${imageSize.height !== imageSize.width ? `×${imageSize.height}` : ''}px${front ? ` from ${front.name}` : ''}${styled ? ` in ${opts.styleFrom}'s style` : ''}`,
  });
  return warnings.length ? { ...result, warnings: [...warnings, ...result.warnings] } : result;
}

// -----------------------------------------------------------------------------
// Animation
// -----------------------------------------------------------------------------

export type AnimateOptions = {
  assetId: string;
  animation: string;
  action?: string;
  template?: string;
  frames?: number;
  fps?: number;
  mode?: AnimationSpec['mode'];
  directions?: string[];
  seed?: number;
  keepFirstFrame?: boolean;
  timeoutSec?: number;
  provider?: ProviderName;
  /** image-based providers: the pose each direction starts from (default 'stand') */
  fromAnimation?: string;
};

/**
 * Animate an asset. PixelLab animates its stored character by id; Ludo
 * animates each direction's still pose (raw/<fromAnimation>/<dir>) into a
 * sprite sheet. Without an explicit provider, the render route decides,
 * skipping PixelLab when the asset has no PixelLab character.
 */
export async function animateFromPrompt(project: Project, providers: Providers, opts: AnimateOptions): Promise<OpResult> {
  const asset = project.asset(opts.assetId);
  const characterId = asset.provider.pixellab?.characterId;
  const style = project.styleGuide();
  const chosen =
    opts.provider ??
    ROUTES[style.render].find(n => providers.has(n) && ((n === 'pixellab' && !!characterId) || n === 'ludo'));
  if (!chosen) {
    throw new Error(
      characterId || providers.has('ludo')
        ? 'No configured provider can animate this asset.'
        : `Asset "${asset.id}" has no PixelLab character and no LUDO_API_KEY is set. Run generate_character with PixelLab first, or add a Ludo key.`
    );
  }
  if (!opts.action && !opts.template) throw new Error('Give either an action description or a template id.');
  if (chosen === 'pixellab') return animatePixelLab(project, providers, asset, opts);
  if (chosen === 'ludo') return animateWithImageProvider(project, providers, asset, opts);
  throw new Error(`${chosen} can't animate. Use pixellab (characters) or ludo (any still).`);
}

export type TransferMotionOptions = {
  assetId: string;
  animation: string;
  /** a preset id from motion_presets */
  preset?: string;
  /** or the URL of a clip to copy */
  video?: string;
  /** or a 3D motion (Phase 8): the character's rigged model plays it if it has one, else a mannequin with the character's body, at each direction's view, as that direction's video */
  motion?: string;
  /** the guide video's format: mp4 (needs ffmpeg) or gif; default mp4 when ffmpeg is installed */
  videoFormat?: 'mp4' | 'gif';
  /** Phase 9: a direction's video frames from elsewhere (the character's own rigged model), and the action to record */
  framesFor?: (direction: string, opts?: { seconds?: number }) => Promise<{ frames: Buffer[]; fps: number; seconds?: number }>;
  /** one cycle of the guide, seconds, when it loops: to check that the frames hold a whole number of cycles */
  cycleSeconds?: number;
  /** the guide's own length, seconds, when it's known without rendering it (framesFor at its natural speed) */
  guideSeconds?: number;
  label?: string;
  directions?: string[];
  frames?: number;
  /** seconds; default the preset's own length, or the guide video's, so its timing is kept */
  duration?: number;
  /** the still pose to start from (default 'stand') */
  fromAnimation?: string;
  fps?: number;
  mode?: AnimationSpec['mode'];
  prompt?: string;
  model?: string;
  perspective?: LudoViewPerspective;
  timeoutSec?: number;
  /** a mannequin with a typical (adult) body for a character drawn otherwise: refused unless confirmed */
  confirmTypicalBody?: boolean;
  /** a 3D loop whose seam jumps more than 1.5 steps is refused unless this is set */
  acceptSeam?: boolean;
  /** a guide whose length the model doesn't take is played slowed to the nearest length it does (in memory, never saved as a motion) */
  fitDuration?: boolean;
  /** after import, compare each direction's figure with its still, and redraw the ones whose head came back small (within the budget) */
  qa?: { minHeadRatio?: number; maxSeam?: number; retries?: number };
};

/** A guide video's length at its own speed: as many whole frames at 12 fps as the motion's seconds, at most 4 s (performanceFrames, mannequinFrames) */
const guideLength = (seconds: number, fps = 12) => Math.max(2, Math.round(Math.min(4, seconds) * fps)) / fps;

/** The lengths a provider takes when it doesn't say: Ludo's ignis, half seconds from 1 to 5 */
const HALF_SECONDS = Array.from({ length: 9 }, (_, i) => 1 + i / 2);

const round2 = (v: number) => Math.round(v * 100) / 100;

function describeDurations(durations = HALF_SECONDS): string {
  const steps = durations.every((d, i) => !i || Math.abs(d - durations[i - 1] - 0.5) < 1e-9);
  return steps && durations.length > 2 ? `${durations[0]}–${durations.at(-1)} s in half seconds` : `${durations.join(', ')} s`;
}

/**
 * The length to ask a transfer for (QA 7.1): the one given, a preset's own,
 * or the guide video's, each checked against the model's valid lengths
 * before anything is sent. With `fit`, a guide that doesn't fit is played
 * at the nearest valid length at or above its own (`retime`), slowed rather
 * than cut; without it, it's refused, naming both fixes.
 */
export function transferDuration(o: { given?: number; preset?: number; guide?: number; limits?: { model: string; durations: number[] }; fit?: boolean; what: string }): { duration?: number; retime?: number } {
  const valid = o.limits?.durations ?? HALF_SECONDS;
  const model = o.limits?.model ? `Ludo's ${o.limits.model}` : 'Ludo';
  const isValid = (d: number) => valid.some(v => Math.abs(v - d) < 0.01);
  const close = (a: number, b: number) => Math.abs(a - b) < 0.05;
  if (o.given !== undefined) {
    if (!isValid(o.given)) throw new Error(`${model} draws ${describeDurations(valid)}, not ${o.given} s: pass one of those as duration.`);
    return { duration: o.given, retime: o.fit && o.guide !== undefined && !close(o.guide, o.given) ? o.given : undefined };
  }
  if (o.preset !== undefined) return { duration: nearestDuration(valid, o.preset) };
  if (o.guide === undefined) return {};
  const rounded = Math.round(o.guide * 2) / 2;
  const above = valid.find(v => v >= o.guide! - 0.05) ?? valid[valid.length - 1];
  if (o.fit) return close(o.guide, above) ? { duration: above } : { duration: above, retime: above };
  if (isValid(rounded)) return { duration: rounded };
  throw new Error(
    `${model} draws ${describeDurations(valid)}, and the guide is ${round2(o.guide)} s, so it would be refused (nothing was sent). Either stretch the motion to a length it takes, ${o.what.replace('<s>', String(above))}, or pass fitDuration: true to play the guide slowed to ${above} s for this call only.`
  );
}

/** The named motions, narrowed by words that must all appear. Free. */
export async function findMotionPresets(project: Project, providers: Providers, search?: string): Promise<MotionPreset[]> {
  const presets = await providers.choose(project, 'transfer-motion').motionPresets!();
  const words = (search ?? '').toLowerCase().split(/\s+/).filter(Boolean);
  return presets.filter(p => words.every(w => `${p.id} ${p.name} ${p.category} ${p.description ?? ''}`.toLowerCase().includes(w)));
}

/**
 * The painted route for shared motions: one named motion on any character, per
 * direction, from that direction's still. The image isn't the sheet's first
 * frame, unlike animate_from_prompt, so frames come back larger than the canvas,
 * and are fitted as a set to the size of the still.
 */
export async function animateTransferMotion(project: Project, providers: Providers, opts: TransferMotionOptions): Promise<OpResult> {
  const asset = project.asset(opts.assetId);
  const provider = providers.choose(project, 'transfer-motion');
  if ([opts.preset, opts.video, opts.motion, opts.framesFor].filter(Boolean).length !== 1) throw new Error('Give one of: a preset (see motion_presets), a video URL, or a 3D motion.');
  const presets = opts.preset ? await provider.motionPresets!() : [];
  const preset = presets.find(p => p.id === opts.preset);
  if (opts.preset && !preset) {
    const close = presets.filter(p => p.id.includes(opts.preset!.split('_')[0])).slice(0, 8).map(p => p.id);
    throw new Error(`No preset "${opts.preset}".${close.length ? ` Close: ${close.join(', ')}.` : ''} motion_presets lists them.`);
  }
  const warnings: string[] = [];
  let framesFor = opts.framesFor;
  let cycleSeconds = opts.cycleSeconds;
  let guideSeconds = opts.guideSeconds;
  let label = opts.label;
  let motion3d: Motion | undefined;
  if (opts.motion) {
    motion3d = useMotion(project, opts.motion);
    // before anything is paid for: a loop that jumps at its seam
    const seam = checkSeam(motion3d, { paid: true, accept: opts.acceptSeam });
    if (seam) warnings.push(seam);
    if (asset.model?.rig?.humanoid) {
      // the character's own rigged model is a far better guide than a mannequin (QA: a typical body made a chibi walk tall and thin)
      const { performanceOf, performanceFrames } = await import('./rigmodel.js');
      const perf = performanceOf(project, asset, { motion: opts.motion });
      framesFor = (direction, o) => performanceFrames(project, asset, perf, direction, { seconds: o?.seconds });
      guideSeconds = guideLength(perf.seconds);
      cycleSeconds = perf.loop ? perf.seconds : undefined;
      label ??= `model:motion:${perf.id}`;
      warnings.push(`Guided by ${asset.id}'s own rigged model playing ${opts.motion} (as animate_from_model { output: 'video' } does), not a mannequin.`);
    } else if (motion3d.loop) cycleSeconds = motionSeconds(motion3d);
  }
  const from = opts.fromAnimation ?? DEFAULT_STAND_ANIMATION;
  const dirs = directionsToGenerate(asset, opts.directions);
  const sources: { dir: string; providerDir: string; view: string; image: Buffer }[] = [];
  for (const d of dirs) {
    const file = project.listFrameFiles(asset.id, 'raw', from, d)[0];
    if (!file) throw new Error(`No raw/${from}/${d} pose to start from. Generate the still poses first (generate_character, or generate_image + generate_rotation).`);
    const providerDir = toProviderDirection(d) ?? d;
    // a motion can only be as sharp as its picture, and the frames are scaled down again
    const image = await largestSource(project, asset, fs.readFileSync(file), warnings, 'Import a larger picture of the character as this still.');
    sources.push({ dir: d, providerDir, view: LUDO_VIEW[providerDir], image });
  }
  const style = project.styleGuide();
  // a 3D motion: a guide video per direction, of the character's own model or of a mannequin with its body
  let guideFor: ((direction: string, seconds?: number) => Promise<{ frames: Buffer[]; fps: number }>) | undefined;
  if (framesFor) guideFor = (direction, seconds) => framesFor!(direction, { seconds });
  else if (motion3d) {
    let body: Body | undefined;
    try {
      body = bodyOf(project, asset, cameraPitch(project, asset));
    } catch {
      // QA: a chibi walked with an adult's limbs, and this used to be a warning in a long result
      const still = project.listFrameFiles(asset.id, 'raw', from, dirs.includes('s') ? 's' : dirs[0])[0];
      const { measureFigure } = await import('./qa.js');
      const m = still ? measureFigure(await decode(still)) : undefined;
      const crown = m ? m.crown / m.height : 0;
      if (crown > TYPICAL_CROWN_SHARE && !opts.confirmTypicalBody) {
        const reason = `${asset.id} has no rest poses or body, so the mannequin would have a typical adult's, and its head is far bigger than one's (the top of its head is ${Math.round(crown * 100)}% of its height across; an adult's is about 8%): Ludo would draw it with adult proportions, tall and thin.`;
        throw new NeedsConfirmation(
          reason,
          'confirmTypicalBody',
          `${reason}\n\nSend it to Ludo with a typical adult mannequin anyway?`,
          "Give it a rigged model (generate_model, rig_model, then animate_from_model { output: 'video' }), or rest poses (skeleton_estimate, or body_estimate), or pass confirmTypicalBody: true. For a big head, motion_edit { neutralise: { neck: 0, head: 0.5 } } also takes out the walk's constant nod."
        );
      }
      warnings.push('No rest poses, so the mannequin has a typical body. skeleton_estimate (or body_estimate) first fits it to the character.');
    }
    const motion = motion3d;
    guideFor = (direction, seconds) => mannequinFrames(motion, body, direction, { pitch: cameraPitch(project, asset), seconds });
    guideSeconds = guideLength(motionSeconds(motion));
  }
  const mode = opts.mode ?? asset.animations[opts.animation]?.mode ?? (motion3d ? (motion3d.loop ? 'repeat' : 'play-once-and-stop') : 'repeat');
  const frames = opts.frames ?? 16;
  // Ludo draws its own default (about 2 s) unless told, looping a shorter guide: one 1 s cycle came back as two (QA round).
  // Each of its models takes only some lengths (hydra 3-5 s), checked here before anything is sent (QA 7.1).
  const limits = provider.transferDurations?.({ model: opts.model, pixel: style.render === 'pixel', video: guideFor || opts.video ? 'video' : undefined, preset: opts.preset });
  // the guide's length, from the motion where it's known, else from rendering the first direction
  const first = guideFor && guideSeconds === undefined ? await guideFor(sources[0].dir) : undefined;
  if (first) guideSeconds = first.frames.length / first.fps;
  const chosen = transferDuration({ given: opts.duration, preset: preset?.duration, guide: guideSeconds, limits, fit: opts.fitDuration, what: opts.motion ? `motion_edit { id: '${opts.motion}', duration: <s>, saveAs }` : 'motion_edit { duration } on the motion' });
  const duration = chosen.duration;
  if (chosen.retime) warnings.push(`fitDuration: the ${round2(guideSeconds!)} s guide is played ${chosen.retime > guideSeconds! ? 'slowed' : 'sped up'} to ${chosen.retime} s (${limits?.model ?? 'the model'} takes ${describeDurations(limits?.durations)}); the motion itself is unchanged.`);
  const videos = new Map<string, { url: string; data: Buffer; ext: string; seconds: number }>();
  if (guideFor) {
    for (const [i, s] of sources.entries()) {
      const { frames: shots, fps } = i === 0 && first && !chosen.retime ? first : await guideFor(s.dir, chosen.retime);
      const video = await encodeVideo(shots, fps, { format: opts.videoFormat });
      videos.set(s.dir, { url: `data:${video.mime};base64,${video.data.toString('base64')}`, data: video.data, ext: video.ext, seconds: shots.length / fps });
    }
  }
  // the loop's length as Ludo sees it: a retimed guide stretches its cycle too
  const cycle = cycleSeconds && chosen.retime && guideSeconds ? cycleSeconds * (chosen.retime / guideSeconds) : cycleSeconds;
  if (cycle && duration) {
    const cycles = duration / cycle;
    const whole = Math.max(1, Math.round(cycles));
    const valid = limits?.durations ?? HALF_SECONDS;
    if (Math.abs(cycles - whole) > 0.12) {
      const fits = nearestDuration(valid, cycle * whole);
      warnings.push(`Ludo draws ${duration} s (${limits?.model ? `${limits.model} takes ` : 'its lengths: '}${describeDurations(valid)}), which is ${round2(cycles)} cycles of a ${round2(cycle)} s loop, so the ${frames} frames won't loop cleanly. motion_edit { duration: ${round2(fits / whole)} } makes ${whole === 1 ? 'one cycle' : `${whole} cycles`} fit, or pass fitDuration: true${opts.duration === undefined ? '' : ' without duration'}.`);
    } else if (whole > 1) warnings.push(`${duration} s holds ${whole} cycles of the loop, so the ${frames} frames hold ${whole} cycles too. For one cycle per sprite loop, motion_edit { duration: ${duration} } stretches one cycle to fill it (or fitDuration: true with duration: ${duration}).`);
  }
  project.updateAsset(asset.id, {
    animations: {
      [opts.animation]: {
        frames: asset.animations[opts.animation]?.frames ?? frames,
        fps: opts.fps ?? asset.animations[opts.animation]?.fps ?? 12,
        mode,
        action: label ?? (opts.preset ? `preset:${opts.preset}` : opts.motion ? `motion:${opts.motion}` : `video:${opts.video}`),
      },
    },
  });
  const r = await runOp(project, providers, {
    asset,
    provider,
    op: 'animate_transfer_motion',
    kind: 'animation',
    timeoutSec: opts.timeoutSec ?? 300,
    note: `${opts.animation}: ${label ?? opts.preset ?? (opts.motion ? `motion ${opts.motion}` : opts.video)} (${dirs.join(', ')})${duration ? `, ${duration} s` : ''}`,
    onSubmitted: (_sub, genId) => {
      for (const [dir, v] of videos) saveSource(project, asset.id, genId, `video-${dir}.${v.ext}`, v.data);
    },
    target: { stage: 'raw', animation: opts.animation, sheet: true },
    extra: { animation: opts.animation, fromAnimation: from, fpsFromResult: opts.fps === undefined },
    submit: () =>
      submitEach(
        sources,
        async s => {
          const sub = await provider.transferMotion!({
            image: s.image,
            preset: opts.preset,
            direction: opts.preset ? s.view : undefined,
            perspective: opts.preset ? (opts.perspective ?? perspectiveFor(project)) : undefined,
            video: videos.get(s.dir)?.url ?? opts.video,
            frames,
            duration,
            loop: mode === 'repeat',
            pixel: style.render === 'pixel',
            prompt: opts.prompt,
            model: opts.model,
          });
          sub.jobs = sub.jobs.map(j => ({ ...j, direction: s.providerDir }));
          return sub;
        },
        s => s.dir
      ),
  });
  const result = { ...r, warnings: [...warnings, ...r.warnings] };
  if (!opts.qa || !r.done.length || r.pending.length) return result;
  return redrawFailedDirections(project, providers, { ...opts, framesFor, cycleSeconds, guideSeconds, label, motion: framesFor ? undefined : opts.motion }, dirs, from, result);
}

/** Above this, the top 12% of a figure is far wider than an adult's (about 8% of its height): a big-headed build */
const TYPICAL_CROWN_SHARE = 0.16;

/** Added to a retry's prompt for a direction whose head came back small (QA 7.2: by hand it gave nw 0.77 → 0.89, n 0.77 → 0.87) */
export const PROPORTION_CLAUSE = 'keep exactly the same head size and body proportions as the still, the whole time';
/** Added for a direction facing away (yaw beyond ±112.5°), where Ludo turned figures round */
export const FACING_AWAY_CLAUSE = 'keep the same facing, seen from behind';
/** Added for a direction whose loop jumped at its seam */
export const SEAM_CLAUSE = 'one seamless loop: the last frame leads straight back into the first';

const facesAway = (direction: string) => {
  const yaw = yawOf(direction);
  return yaw !== undefined && Math.abs(yaw) > 112.5;
};

/** What a retry adds to the prompt for one direction, by what failed */
export function retryClauses(direction: string, failed: { head: boolean; seam: boolean }): string[] {
  return [...(failed.head ? [PROPORTION_CLAUSE] : []), ...(failed.head && facesAway(direction) ? [FACING_AWAY_CLAUSE] : []), ...(failed.seam ? [SEAM_CLAUSE] : [])];
}

/**
 * animate_* { qa }: measure each direction's raw frames against its still
 * (head width) and against itself (the loop's seam, as qa_walk_cycle does),
 * and send the ones that failed again with a prompt that says what to keep,
 * keeping whichever of the two drawings is closer. Directions that need the
 * same words go in one request. Paid redraws go through the budget like any
 * other.
 */
async function redrawFailedDirections(project: Project, providers: Providers, opts: TransferMotionOptions, dirs: string[], from: string, result: OpResult): Promise<OpResult> {
  const { qaProportions, qaSeams, headThreshold, SEAM_MAX } = await import('./qa.js');
  const min = opts.qa?.minHeadRatio;
  const maxSeam = opts.qa?.maxSeam ?? SEAM_MAX;
  const retries = opts.qa?.retries ?? 1;
  const looping = (project.asset(opts.assetId).animations[opts.animation]?.mode ?? 'repeat') === 'repeat';
  const measure = async (directions: string[]) => {
    const asset = project.asset(opts.assetId);
    const heads = new Map((await qaProportions(project, asset, opts.animation, { stage: 'raw', against: from, directions, minHeadRatio: min })).map(p => [p.direction, p.head]));
    const seams = looping ? await qaSeams(project, asset, opts.animation, { stage: 'raw', directions, maxSeam }) : new Map<string, { ratio: number; jumps: boolean }>();
    return new Map(directions.map(d => {
      const head = heads.get(d);
      const seam = seams.get(d);
      const failed = { head: head !== undefined && head < headThreshold(d, min), seam: !!seam?.jumps };
      // how far it is from passing, so a retry is kept only when it's no worse
      const shortfall = (head !== undefined ? Math.max(0, (headThreshold(d, min) - head) / headThreshold(d, min)) : 0) + (seam ? Math.max(0, (seam.ratio - maxSeam) / maxSeam) : 0);
      return [d, { head, seam: seam?.ratio, failed, shortfall }];
    }));
  };
  const before = await measure(dirs);
  const failing = dirs.filter(d => before.get(d)!.failed.head || before.get(d)!.failed.seam);
  const warnings = [...result.warnings];
  const heads = [...before].filter(([, m]) => m.head !== undefined);
  const seams = [...before].filter(([, m]) => m.seam !== undefined);
  const small = failing.filter(d => before.get(d)!.failed.head);
  const jumps = failing.filter(d => before.get(d)!.failed.seam);
  if (heads.length) warnings.push(`Head width against the still: ${heads.map(([d, m]) => `${d} ${m.head}`).join(', ')}${small.length ? ` (small: ${small.join(', ')})` : ''}.`);
  if (seams.length) warnings.push(`Loop seam in typical steps (at most ${maxSeam}): ${seams.map(([d, m]) => `${d} ${m.seam}`).join(', ')}${jumps.length ? ` (jumps: ${jumps.join(', ')})` : ''}.`);
  if (!failing.length || retries <= 0) {
    if (failing.length) warnings.push(`${failing.join(', ')} failed QA and no retries are left: redraw ${failing.length > 1 ? 'them' : 'it'} (directions: [${failing.map(d => `"${d}"`).join(', ')}]).`);
    return { ...result, warnings };
  }
  const kept = new Map(failing.map(d => [d, project.listFrameFiles(opts.assetId, 'raw', opts.animation, d).map(f => fs.readFileSync(f))]));
  // directions that need the same words share a request
  const groups = new Map<string, { clauses: string[]; directions: string[] }>();
  for (const d of failing) {
    const clauses = retryClauses(d, before.get(d)!.failed);
    const key = clauses.join('|');
    if (!groups.has(key)) groups.set(key, { clauses, directions: [] });
    groups.get(key)!.directions.push(d);
  }
  const results: OpResult[] = [{ ...result, warnings }];
  const sent: string[] = [];
  for (const g of groups.values()) {
    const prompt = [opts.prompt, ...g.clauses].filter(Boolean).join('; ');
    try {
      results.push(await animateTransferMotion(project, providers, { ...opts, directions: g.directions, prompt, qa: undefined }));
      sent.push(...g.directions);
      warnings.push(`Retried ${g.directions.join(', ')} with the prompt "${prompt}" (the transfer takes no seed, so the words are what changed).`);
    } catch (e) {
      warnings.push(`Redrawing ${g.directions.join(', ')} failed: ${e instanceof Error ? e.message : e}`);
    }
  }
  if (results.slice(1).some(r => r.pending.length)) {
    warnings.push(`The redraw of ${sent.join(', ')} is still running: job_wait collects it, then qa_report checks the heads and seams again.`);
    return mergeResults(result.assetId, results);
  }
  if (!sent.length) return { ...result, warnings };
  const after = await measure(sent);
  const restored: string[] = [];
  for (const d of sent) {
    if (after.get(d)!.shortfall <= before.get(d)!.shortfall) continue;
    project.writeFrames(opts.assetId, 'raw', opts.animation, d, kept.get(d)!);
    restored.push(d);
  }
  if (restored.length) await applyMirror(project, project.asset(opts.assetId), 'raw', opts.animation);
  const now = (d: string) => [after.get(d)!.head !== undefined ? `head ${after.get(d)!.head}` : '', after.get(d)!.seam !== undefined ? `seam ${after.get(d)!.seam}` : ''].filter(Boolean).join(', ');
  warnings.push(`Redrew ${sent.map(d => `${d} (${now(d)})`).join('; ')}${restored.length ? `; kept the first drawing of ${restored.join(', ')}, which was closer` : ''}.`);
  const next = mergeResults(result.assetId, results);
  const still = sent.filter(d => {
    const best = restored.includes(d) ? before.get(d)! : after.get(d)!;
    return best.failed.head || best.failed.seam;
  });
  if (still.length && retries > 1) return redrawFailedDirections(project, providers, { ...opts, qa: { ...opts.qa, retries: retries - 1 } }, still, from, next);
  return next;
}

async function animatePixelLab(project: Project, providers: Providers, asset: AssetRecord, opts: AnimateOptions): Promise<OpResult> {
  const client = providers.pixellab(project);
  const characterId = asset.provider.pixellab?.characterId;
  if (!characterId) throw new Error(`Asset "${asset.id}" has no PixelLab character yet. Run generate_character first.`);
  const frames = opts.frames ?? 8;
  if (!opts.template && (frames < 4 || frames > 16 || frames % 2)) {
    throw new Error('PixelLab v3 animations take an even frame count from 4 to 16.');
  }
  const providerDirs = directionsToGenerate(asset, opts.directions).map(d => toProviderDirection(d)!).filter(Boolean);
  const existingGroup = asset.provider.pixellab?.animationGroups?.[opts.animation];

  project.updateAsset(asset.id, {
    animations: {
      [opts.animation]: {
        frames,
        fps: opts.fps ?? asset.animations[opts.animation]?.fps ?? 10,
        mode: opts.mode ?? asset.animations[opts.animation]?.mode ?? 'repeat',
        action: opts.action ?? `template:${opts.template}`,
      },
    },
  });

  const groupOf = (response: unknown) => {
    const g = (response as Record<string, unknown>)?.animation_group_id;
    return typeof g === 'string' ? g : undefined;
  };
  const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
  const labelOf = (dirs: string[]) => dirs.map(d => fromProviderDirection(d, asset.directions) ?? d).join(', ');
  const timeoutSec = opts.timeoutSec ?? 180;
  const deadline = Date.now() + timeoutSec * 1000;

  const send = (dirs: string[], animationGroupId?: string) =>
    whileBusy(
      () =>
        client.animateCharacter({
          characterId,
          mode: opts.template ? 'template' : 'v3',
          // the character already carries the style, so the prompt describes only the motion
          actionDescription: opts.action,
          templateAnimationId: opts.template,
          frameCount: frames,
          directions: dirs,
          animationName: `${asset.id}-${opts.animation}`,
          animationGroupId,
          keepFirstFrame: opts.keepFirstFrame,
          seed: opts.seed,
        }),
      { deadline, interval: client.pollInterval, label: labelOf(dirs) }
    );

  // Redoing directions joins the animation's existing group (PixelLab then lists
  // them as one animation); if PixelLab refuses, the direction starts a new one.
  let group: string | undefined = existingGroup;
  // Each request is its own op, recorded before it is waited on, so nothing paid for is lost
  const animateOnce = (dirs: string[], animationGroupId?: string) =>
    runOp(project, providers, {
      asset,
      provider: client,
      op: 'animate_from_prompt',
      kind: 'animation',
      timeoutSec: Math.max(0, (deadline - Date.now()) / 1000),
      note: `${opts.animation} (${labelOf(dirs)}): ${opts.action ?? opts.template}`,
      submit: async () => {
        const sub = await send(dirs, animationGroupId);
        // If the API returned jobs without directions, assume request order
        sub.jobs = sub.jobs.map((j, i) => ({ ...j, direction: j.direction ?? dirs[i] }));
        return sub;
      },
      onSubmitted: sub => {
        group ??= groupOf(sub.response);
        if (group) project.updateAsset(asset.id, { provider: { pixellab: { animationGroups: { [opts.animation]: group } } } });
      },
      extra: sub => ({
        animation: opts.animation,
        characterId,
        animationGroupId: groupOf(sub.response) ?? animationGroupId,
        frameCount: opts.template ? undefined : frames,
        keepFirstFrame: opts.keepFirstFrame,
      }),
    });

  // PixelLab only starts as many directions of a request as the account may run
  // at once (one on the free tier) and refuses new jobs while one runs, so v3
  // directions go one at a time: each is sent once the previous one has finished,
  // joining the first request's animation group.
  const batches = opts.template ? [providerDirs] : providerDirs.map(d => [d]);
  const warnings: string[] = [];
  const results: OpResult[] = [];
  let unsent: string[][] = [];
  let firstError: unknown;
  for (const [i, dirs] of batches.entries()) {
    // the previous direction is still running at the deadline: sending more would only be refused
    if (results.at(-1)?.pending.length) {
      unsent = batches.slice(i);
      break;
    }
    let result: OpResult | undefined;
    try {
      result = await animateOnce(dirs, group);
    } catch (e) {
      firstError ??= e;
      if (isBusy(e)) {
        warnings.push(`${labelOf(dirs)}: PixelLab was still busy at the timeout (${message(e)})`);
        unsent = batches.slice(i);
        break;
      }
      // Only a real refusal (4xx) means "this group can't take it": a network error
      // may have started the job already, and resending would pay for it twice.
      const refused = e instanceof PixelLabError && e.status >= 400 && e.status < 500;
      if (group && refused) {
        // joining the group was refused: animate this direction on its own instead (its group becomes the new one)
        warnings.push(`${labelOf(dirs)}: adding to animation group ${group} failed (${message(e)}); sent on its own.`);
        const refusedGroup = group;
        group = undefined;
        try {
          result = await animateOnce(dirs);
        } catch (e2) {
          group = refusedGroup;
          warnings.push(`${labelOf(dirs)}: animate request failed: ${message(e2)}`);
        }
      } else {
        warnings.push(`${labelOf(dirs)}: animate request failed: ${message(e)}`);
      }
    }
    if (result) results.push(result);
  }
  // nothing was submitted (or paid for): fail outright
  if (!results.length && firstError) throw firstError;
  if (unsent.length) {
    const names = unsent.flat().map(d => fromProviderDirection(d, asset.directions) ?? d);
    warnings.push(
      `Not sent within the ${timeoutSec}s timeout: ${names.join(', ')}. Once the pending job is collected (job_wait), ` +
        `call animate_from_prompt again with directions: [${names.map(n => `"${n}"`).join(', ')}].`
    );
  }
  for (const w of warnings) log(w);
  const merged = mergeResults(asset.id, results);
  return { ...merged, warnings: [...warnings, ...merged.warnings] };
}

async function animateWithImageProvider(project: Project, providers: Providers, asset: AssetRecord, opts: AnimateOptions): Promise<OpResult> {
  const provider = providers.choose(project, 'animate-image', opts.provider ?? 'ludo');
  if (!provider.animateImage) throw new Error(`${provider.name} can't animate images`);
  if (opts.template) throw new Error('Templates are PixelLab-only; give an action for image-based animation.');
  const from = opts.fromAnimation ?? DEFAULT_STAND_ANIMATION;
  const dirs = directionsToGenerate(asset, opts.directions);
  const sources = dirs.map(d => {
    const file = project.listFrameFiles(asset.id, 'raw', from, d)[0];
    if (!file) throw new Error(`No raw/${from}/${d} pose to animate from. Generate the still poses first (generate_character, or generate_image + generate_rotation).`);
    return { dir: d, providerDir: toProviderDirection(d) ?? d, image: fs.readFileSync(file) };
  });
  const size = workingSize(project, asset);
  const pixel = project.styleGuide().render === 'pixel';

  project.updateAsset(asset.id, {
    animations: {
      [opts.animation]: {
        frames: opts.frames ?? asset.animations[opts.animation]?.frames ?? 16,
        fps: opts.fps ?? asset.animations[opts.animation]?.fps ?? 12,
        mode: opts.mode ?? asset.animations[opts.animation]?.mode ?? 'repeat',
        action: opts.action,
      },
    },
  });
  const loop = (opts.mode ?? asset.animations[opts.animation]?.mode ?? 'repeat') === 'repeat';

  return runOp(project, providers, {
    asset,
    provider,
    op: 'animate_from_prompt',
    kind: 'animation',
    timeoutSec: opts.timeoutSec ?? 300,
    note: `${opts.animation}: ${opts.action} (${dirs.join(', ')})`,
    target: { stage: 'raw', animation: opts.animation, sheet: true },
    extra: { animation: opts.animation },
    submit: () =>
      submitEach(
        sources,
        async s => {
          const sub = await provider.animateImage!({
            image: s.image,
            size,
            // Ludo animates what the image shows: describe only the motion
            prompt: opts.action,
            frames: opts.frames,
            loop,
            pixel,
          });
          sub.jobs = sub.jobs.map(j => ({ ...j, direction: s.providerDir }));
          return sub;
        },
        s => s.dir
      ),
  });
}

/** Keyframe animation (Ludo): interpolate one direction through up to three keyframes */
export async function animateFromKeyframes(
  project: Project,
  providers: Providers,
  opts: {
    assetId: string;
    animation: string;
    direction: string;
    initial?: string;
    middle?: string;
    final?: string;
    prompt?: string;
    frames?: number;
    fps?: number;
    mode?: AnimationSpec['mode'];
    provider?: ProviderName;
    timeoutSec?: number;
  }
): Promise<OpResult> {
  const asset = project.asset(opts.assetId);
  if (!asset.directions.includes(opts.direction)) throw new Error(`"${opts.direction}" is not one of this asset's directions`);
  const [initial, middle, final] = [opts.initial, opts.middle, opts.final].map(r => (r ? readFrameRef(project, asset, r) : undefined));
  // Ludo stays the default; PixelLab's interpolation (Phase 18) when asked for, or when it's the only one and there are two keyframes
  const provider = providers.choose(project, 'animate-keyframes', opts.provider, n => n !== 'pixellab' || (!providers.has('ludo') && !!final && !!(initial ?? middle)));
  if (!initial && !middle) throw new Error('Give at least an initial or a middle keyframe.');
  const mode = opts.mode ?? asset.animations[opts.animation]?.mode ?? 'repeat';
  project.updateAsset(asset.id, {
    animations: {
      [opts.animation]: {
        frames: opts.frames ?? asset.animations[opts.animation]?.frames ?? 16,
        fps: opts.fps ?? asset.animations[opts.animation]?.fps ?? 12,
        mode,
        action: opts.prompt ? `keyframes: ${opts.prompt}` : 'keyframes',
      },
    },
  });
  const providerDir = toProviderDirection(opts.direction) ?? opts.direction;
  if (provider instanceof PixelLabClient) {
    // /interpolation-v2 (Phase 18): one job a pair of keyframes, the keyframes put back around its in-betweens
    const keys = [initial, middle, final].filter((k): k is Buffer => !!k);
    if (keys.length < 2 || !final || (!initial && !middle)) throw new Error('PixelLab interpolates between keyframes: give initial and final (and middle, for two halves).');
    const size = await imageSize(keys[0]);
    if ((await Promise.all(keys.map(imageSize))).some(k => k.width !== size.width || k.height !== size.height)) throw new Error('The keyframes must be the same size (frames of one animation are).');
    if (Math.max(size.width, size.height) > 128) throw new Error(`PixelLab interpolates frames up to 128 px; these keyframes are ${size.width}×${size.height}.`);
    const warnings: string[] = [];
    if (opts.frames) warnings.push(`PixelLab picks the count itself (${Math.max(size.width, size.height) <= 64 ? 14 : 2} in-betweens for ${size.width}×${size.height}): frames was ignored.`);
    if (Math.max(size.width, size.height) > 64) warnings.push(`Keyframes over 64 px get only 2 in-betweens from PixelLab; up to 64 px get 14.`);
    const dropLast = !!opts.final && opts.final === (opts.initial ?? opts.middle) && mode === 'repeat';
    const pairs = keys.slice(0, -1).map((k, i) => [k, keys[i + 1]] as const);
    const r = await runOp(project, providers, {
      asset,
      provider,
      op: 'animate_from_keyframes',
      kind: 'animation',
      timeoutSec: opts.timeoutSec ?? 300,
      estimate: { amount: 10 * pairs.length, unit: 'generations' },
      note: `${opts.animation}/${opts.direction}: ${[opts.initial, opts.middle, opts.final].filter(Boolean).join(' → ')} (PixelLab interpolation)`,
      target: { stage: 'raw', animation: opts.animation, direction: opts.direction },
      extra: { animation: opts.animation, interpolation: { keyframes: keys.length, ...(dropLast ? { dropLast } : {}) } },
      onSubmitted: (_sub, genId) => keys.forEach((k, i) => void saveSource(project, asset.id, genId, `keyframe-${i + 1}.png`, k)),
      submit: () =>
        submitEach(
          pairs.map(([a, b], i) => ({ a, b, i })),
          async ({ a, b }) => {
            // the style guide's palette is enforced by normalise_frames, as for every provider
            const sub = await provider.interpolate({ start: a, end: b, action: opts.prompt ?? 'smooth motion between the two poses' });
            return { ...sub, jobs: sub.jobs.map(j => ({ ...j, direction: providerDir })) };
          },
          ({ i }) => `keyframes ${i + 1}–${i + 2}`
        ),
    });
    return { ...r, warnings: [...warnings, ...r.warnings] };
  }
  return runOp(project, providers, {
    asset,
    provider,
    op: 'animate_from_keyframes',
    kind: 'animation',
    timeoutSec: opts.timeoutSec ?? 300,
    note: `${opts.animation}/${opts.direction}: ${[opts.initial, opts.middle, opts.final].filter(Boolean).join(' → ')}`,
    target: { stage: 'raw', animation: opts.animation, direction: opts.direction, sheet: true },
    extra: { animation: opts.animation },
    submit: async () => {
      const sub = await provider.animateImage!({
        image: (initial ?? middle)!,
        middleImage: initial ? middle : undefined,
        finalImage: final,
        size: workingSize(project, asset),
        prompt: opts.prompt,
        frames: opts.frames,
        loop: mode === 'repeat',
        pixel: project.styleGuide().render === 'pixel',
      });
      sub.jobs = sub.jobs.map(j => ({ ...j, direction: providerDir }));
      return sub;
    },
  });
}


// -----------------------------------------------------------------------------
// Local frames
// -----------------------------------------------------------------------------

export async function importFrames(
  project: Project,
  opts: {
    assetId: string;
    animation: string;
    direction: string;
    files?: string[];
    sheet?: { file: string; columns?: number; rows?: number; cellWidth?: number; cellHeight?: number; count?: number };
    fps?: number;
    mode?: AnimationSpec['mode'];
  }
): Promise<{ written: number }> {
  const asset = project.asset(opts.assetId);
  if (!asset.directions.includes(opts.direction)) {
    throw new Error(`"${opts.direction}" is not one of this asset's directions (${asset.directions.join(', ')})`);
  }
  const resolve = (f: string) => path.resolve(project.root, f);
  let frames: Buffer[] = [];
  if (opts.sheet) {
    frames = await sliceGrid(resolve(opts.sheet.file), opts.sheet, { skipEmpty: true, count: opts.sheet.count });
  } else if (opts.files?.length) {
    frames = opts.files.map(f => fs.readFileSync(resolve(f)));
  } else {
    throw new Error('Give files or a sheet');
  }
  if (!frames.length) throw new Error('No frames found');
  project.writeFrames(asset.id, 'raw', opts.animation, opts.direction, frames);
  const existing = asset.animations[opts.animation];
  project.updateAsset(asset.id, {
    animations: {
      [opts.animation]: {
        frames: Math.max(frames.length, existing?.frames ?? 0),
        fps: opts.fps ?? existing?.fps ?? 10,
        mode: opts.mode ?? existing?.mode ?? 'repeat',
      },
    },
  });
  project.record({
    assetId: asset.id,
    op: 'import_frames',
    note: `${opts.animation}/${opts.direction}: ${frames.length} frame(s) from ${opts.sheet?.file ?? opts.files?.join(', ')}`,
  });
  await applyMirror(project, project.asset(asset.id), 'raw', opts.animation);
  return { written: frames.length };
}

export type NormaliseResult = {
  animation: string;
  direction: string;
  frames: number;
  mirroredFrom?: string;
  report?: NormaliseReport;
  /** palette enforcement: pixels changed (quantise) or worst off-palette share (warn) */
  palette?: { changed?: number; worstOffPalette?: number };
  /** made from another animation by one of the asset's variants */
  derived?: { from: string; variant: string };
  /** problems from the asset's effects (e.g. clipped at the canvas edge) */
  effects?: string[];
};

/** A warning for frames that changed under a paid depth recipe */
export const depthWarning = (missing: number) =>
  `${missing} frame(s) have no depth, so their normals use the bevel for now. normal_map pays for those frames and keeps the rest.`;

export async function normaliseAsset(
  project: Project,
  opts: { assetId: string; animation?: string; align?: 'set' | 'frame'; tolerance?: number; directions?: string[] }
): Promise<NormaliseResult[]> {
  const asset = project.asset(opts.assetId);
  if (asset.kind === 'kit') {
    // a kit's frames are its parts, cut at the head's size: cutting them again is its normalise
    const { cutKitParts } = await import('./kit.js');
    const r = await cutKitParts(project, asset.id, opts.animation ? [opts.animation] : undefined);
    return r.cut.flatMap(part =>
      project
        .asset(asset.id)
        .directions.filter(d => project.listFrameFiles(asset.id, 'frames', part, d).length)
        .map(d => ({ animation: part, direction: d, frames: 1, effects: r.notes.filter(n => n.startsWith(`${part}/${d}`)) }))
    );
  }
  const style = project.styleGuide();
  const raw = project.framesOnDisk(asset.id, 'raw');
  const animations = opts.animation ? [opts.animation] : Object.keys(raw);
  const results: NormaliseResult[] = [];
  const enforce = style.palette.enforce;
  const palette = enforce !== 'off' ? stylePalette(project) : undefined;
  const pixelColours = asset.pixelate ? await pixelatePalette(project, asset, stylePalette(project)) : undefined;

  for (const anim of animations) {
    const dirs = raw[anim];
    const derived = asset.animations[anim]?.derived;
    if (!dirs && derived) throw new Error(`"${anim}" is variant "${derived.variant}" of "${derived.from}": normalise "${derived.from}" instead`);
    if (!dirs) throw new Error(`No raw frames for animation "${anim}"`);
    // only these (and the directions flipped from them), when asked: the rest keep their normalised frames
    const only = opts.directions ? new Set(opts.directions.map(d => asset.mirror[d] ?? d)) : undefined;
    for (const dir of asset.directions) {
      const files = dirs[dir];
      const mirrorSource = asset.mirror[dir];
      if (mirrorSource && dirs[mirrorSource]) continue; // produced by mirroring below
      if (only && !only.has(dir)) continue;
      if (!files) continue;
      const { frames, report } = await normaliseFrames(
        files.map(f => fs.readFileSync(f)),
        {
          canvas: asset.canvas,
          pivot: asset.pivot,
          baselineY: asset.baselineY,
          // tiles are only scaled: their edges have to stay where the provider drew them; so are model
          // renders, placed by the render with one scale and the model's ground point on the pivot
          align: asset.kind === 'tileset' || asset.animations[anim]?.rendered?.directions.includes(dir) ? 'none' : opts.align ?? 'set',
          tolerance: opts.tolerance,
          contacts: asset.animations[anim]?.contacts,
          workingScale: style.resolution.workingScale,
          kernel: style.resolution.downscaleKernel,
        }
      );
      let out = asset.pixelate ? await pixelateFrames(frames, asset, asset.pixelate, pixelColours!) : frames;
      let paletteResult: NormaliseResult['palette'];
      if (palette && enforce === 'quantise') {
        const q = await quantiseBuffers(out, palette, project.isPixelArt(asset));
        out = q.frames;
        paletteResult = { changed: q.changed };
      } else if (palette && enforce === 'warn') {
        let worst = 0;
        for (const f of out) worst = Math.max(worst, offPaletteRatio(await decode(f), palette));
        paletteResult = { worstOffPalette: Math.round(worst * 1000) / 1000 };
        if (worst > 0.01) report.flags.push(`${Math.round(worst * 100)}% of pixels in the worst frame are off-palette`);
      }
      project.writeFrames(asset.id, 'frames', anim, dir, out);
      results.push({ animation: anim, direction: dir, frames: frames.length, report, palette: paletteResult });
    }
    for (const target of await applyMirror(project, asset, 'frames', anim)) {
      if (only && !only.has(asset.mirror[target])) continue;
      results.push({
        animation: anim,
        direction: target,
        frames: project.listFrameFiles(asset.id, 'frames', anim, target).length,
        mirroredFrom: asset.mirror[target],
      });
    }
  }
  // a kit's body (Phase 13): the bare head put back at each frame's anchor, before effects
  const { lockHeads } = await import('./kit.js');
  const locks = await lockHeads(project, asset.id, animations);
  const fx = await applyAssetEffects(project, asset.id, animations);
  for (const r of results) r.effects = fx.warnings[`${r.animation}/${r.direction}`];
  if (locks.length && results[0]) (results[0].effects ??= []).push(...locks);
  for (const d of fx.derived) {
    results.push({ animation: d.animation, direction: d.direction, frames: d.frames, derived: { from: d.from, variant: d.variant }, effects: fx.warnings[`${d.animation}/${d.direction}`] });
  }
  const normals = await refreshNormals(project, asset.id, animations);
  if (normals.missing && results[0]) (results[0].effects ??= []).push(depthWarning(normals.missing));
  project.record({ assetId: asset.id, op: 'normalise_frames', note: animations.join(', ') });
  return results;
}

/**
 * Remove stray fragments (small islands detached from the figure) from raw
 * frames, then re-normalise the animations that already had normalised frames.
 * Mirror targets are rebuilt from their cleaned source.
 */
export async function cleanStrays(
  project: Project,
  opts: { assetId: string; animation?: string; direction?: string; maxShare?: number; dryRun?: boolean }
): Promise<{ sets: { animation: string; direction: string; frames: number[]; pixels: number }[]; renormalised: string[] }> {
  const asset = project.asset(opts.assetId);
  const sets: { animation: string; direction: string; frames: number[]; pixels: number }[] = [];
  for (const set of stageSets(project, asset.id, 'raw', opts.animation)) {
    if (opts.direction && set.direction !== opts.direction) continue;
    if (set.direction in asset.mirror) continue;
    const out: Buffer[] = [];
    const touched: number[] = [];
    let pixels = 0;
    for (const [i, f] of set.files.entries()) {
      const img = await decode(f);
      const strays = findStrays(img, { maxShare: opts.maxShare });
      if (!strays.length) {
        out.push(fs.readFileSync(f));
        continue;
      }
      touched.push(i);
      pixels += strays.reduce((t, c) => t + c.area, 0);
      out.push(await encode(removeComponents(img, strays)));
    }
    if (!touched.length) continue;
    sets.push({ animation: set.animation, direction: set.direction, frames: touched, pixels });
    if (!opts.dryRun) project.writeFrames(asset.id, 'raw', set.animation, set.direction, out);
  }
  const renormalised: string[] = [];
  if (!opts.dryRun && sets.length) {
    const animations = [...new Set(sets.map(s => s.animation))];
    for (const anim of animations) await applyMirror(project, asset, 'raw', anim);
    project.record({
      assetId: asset.id,
      op: 'clean_strays',
      note: sets.map(s => `${s.animation}/${s.direction}: ${s.pixels} px in frame(s) ${s.frames.map(i => i + 1).join(', ')}`).join('; '),
    });
    const normalised = project.framesOnDisk(asset.id, 'frames');
    for (const anim of animations) {
      if (!normalised[anim]) continue;
      await normaliseAsset(project, { assetId: asset.id, animation: anim });
      renormalised.push(anim);
    }
  }
  return { sets, renormalised };
}

export async function assetContactSheet(
  project: Project,
  opts: { assetId: string; stage?: FrameStage; animation?: string; maxWidth?: number; directions?: string[] }
): Promise<Buffer> {
  const asset = project.asset(opts.assetId);
  const stage = opts.stage ?? 'frames';
  const onDisk = project.framesOnDisk(asset.id, stage);
  const rows: ContactRow[] = [];
  if (asset.kind === 'tileset') {
    // tiles eight to a row, each captioned with its name (and later frames of animated tiles after it)
    const tiles = Object.keys(onDisk).filter(a => !opts.animation || a === opts.animation).flatMap(name =>
      (Object.values(onDisk[name])[0] ?? []).map((f, i, all) => ({ caption: all.length > 1 ? `${name} ${i + 1}` : name, file: f }))
    );
    for (let i = 0; i < tiles.length; i += 8) {
      const slice = tiles.slice(i, i + 8);
      rows.push({ label: `tiles ${i + 1}–${i + slice.length}`, note: `${tiles.length} in all`, frames: slice.map(t => fs.readFileSync(t.file)), captions: slice.map(t => t.caption) });
    }
  }
  for (const anim of asset.kind === 'tileset' ? [] : Object.keys(onDisk)) {
    if (opts.animation && anim !== opts.animation) continue;
    const dirs = asset.directions.filter(d => onDisk[anim][d] && (!opts.directions || opts.directions.includes(d)));
    if (!dirs.length) continue;
    if (dirs.every(d => onDisk[anim][d].length === 1)) {
      // single-frame poses: all directions on one row
      rows.push({
        label: anim,
        note: `1 frame × ${dirs.length} direction(s)`,
        frames: dirs.map(d => fs.readFileSync(onDisk[anim][d][0])),
        captions: dirs.map(d => (asset.mirror[d] ? `${d} ⇋${asset.mirror[d]}` : d)),
      });
      continue;
    }
    for (const dir of dirs) {
      const files = onDisk[anim][dir];
      rows.push({
        label: `${anim} / ${dir}`,
        note: `${files.length} frame(s)${asset.mirror[dir] ? `, mirror of ${asset.mirror[dir]}` : ''}`,
        frames: files.map(f => fs.readFileSync(f)),
      });
    }
  }
  if (!rows.length) throw new Error(`No ${stage} frames for "${asset.id}"${opts.animation ? ` / ${opts.animation}` : ''}`);
  return contactSheet(rows, {
    title: `${asset.id} — ${stage}`,
    pivot: stage === 'frames' && asset.kind !== 'tileset' ? asset.pivot : undefined,
    baselineY: stage === 'frames' && asset.kind !== 'tileset' ? asset.baselineY : undefined,
    maxWidth: opts.maxWidth,
    smooth: !project.isPixelArt(asset),
  });
}

// -----------------------------------------------------------------------------
// Palette
// -----------------------------------------------------------------------------

/** The style guide's palette file, if set and present */
export function stylePalette(project: Project): RGB[] | undefined {
  const file = project.styleGuide().palette.file;
  if (!file) return undefined;
  const p = path.resolve(project.styleDir, file);
  if (!fs.existsSync(p)) throw new Error(`Palette file not found: ${project.rel(p)}`);
  return readPaletteFile(p);
}

async function quantiseBuffers(frames: Buffer[], palette: RGB[], binaryAlpha: boolean) {
  let changed = 0;
  const out: Buffer[] = [];
  for (const f of frames) {
    const q = quantise(await decode(f), palette, { binaryAlpha });
    changed += q.changed;
    out.push(await encode(q.image));
  }
  return { frames: out, changed };
}

/** Frame files of an asset at a stage, optionally one animation, grouped by animation/direction */
function stageSets(project: Project, assetId: string, stage: FrameStage, animation?: string) {
  const onDisk = project.framesOnDisk(assetId, stage);
  const sets: { animation: string; direction: string; files: string[] }[] = [];
  for (const [anim, dirs] of Object.entries(onDisk)) {
    if (animation && anim !== animation) continue;
    for (const [direction, files] of Object.entries(dirs)) sets.push({ animation: anim, direction, files });
  }
  if (!sets.length) throw new Error(`No ${stage} frames for "${assetId}"${animation ? ` / ${animation}` : ''}`);
  return sets;
}

/**
 * Snap frames to a palette (in place, at one stage). The palette is, in order:
 * an explicit file (relative to art/style/), the style guide's palette, or a
 * shared median-cut palette of maxColors extracted from the frames themselves.
 */
export async function quantiseAsset(
  project: Project,
  opts: { assetId: string; stage?: FrameStage; animation?: string; palette?: string; maxColors?: number; binaryAlpha?: boolean }
): Promise<{ palette: string[]; frames: number; changed: number; source: string }> {
  const asset = project.asset(opts.assetId);
  const stage = opts.stage ?? 'frames';
  const sets = stageSets(project, asset.id, stage, opts.animation);
  let colours: RGB[] | undefined;
  let source: string;
  if (opts.palette) {
    colours = readPaletteFile(path.resolve(project.styleDir, opts.palette));
    source = opts.palette;
  } else if (!opts.maxColors && (colours = stylePalette(project))) {
    source = `style guide (${project.styleGuide().palette.file})`;
  } else {
    if (!opts.maxColors) throw new Error('No palette: set style palette.file, pass palette, or pass maxColors to extract one.');
    const images = await Promise.all(sets.flatMap(s => s.files).map(f => decode(f)));
    colours = extractPalette(images, opts.maxColors);
    source = `extracted (${colours.length} colours)`;
  }
  if (!colours.length) throw new Error('The palette is empty');
  const binaryAlpha = opts.binaryAlpha ?? project.isPixelArt(asset);
  let frames = 0,
    changed = 0;
  for (const set of sets) {
    const q = await quantiseBuffers(set.files.map(f => fs.readFileSync(f)), colours, binaryAlpha);
    project.writeFrames(asset.id, stage, set.animation, set.direction, q.frames);
    frames += q.frames.length;
    changed += q.changed;
  }
  project.record({ assetId: asset.id, op: 'quantise_palette', note: `${stage}${opts.animation ? `/${opts.animation}` : ''}: ${source}, ${changed} px changed` });
  return { palette: colours.map(hex), frames, changed, source };
}

/**
 * Extract a shared palette from an asset's frames or from image files, and
 * write it to art/style/<name>.hex plus a 1px strip <name>.png. With apply,
 * the style guide's palette.file and PixelLab colorImage point at them.
 */
export async function extractPaletteTo(
  project: Project,
  opts: { assetId?: string; files?: string[]; stage?: FrameStage; maxColors: number; name?: string; apply?: boolean }
): Promise<{ colours: string[]; hexFile: string; pngFile: string }> {
  const files = opts.assetId
    ? stageSets(project, opts.assetId, opts.stage ?? 'frames').flatMap(s => s.files)
    : (opts.files ?? []).map(f => path.resolve(project.root, f));
  if (!files.length) throw new Error('Give an assetId or files');
  const images = await Promise.all(files.map(f => decode(f)));
  const colours = extractPalette(images, opts.maxColors);
  const name = opts.name ?? 'palette';
  const hexFile = path.join(project.styleDir, `${name}.hex`);
  const pngFile = path.join(project.styleDir, `${name}.png`);
  writePaletteFile(hexFile, colours);
  fs.writeFileSync(pngFile, await paletteStrip(colours));
  if (opts.apply) {
    project.updateStyleGuide({ palette: { file: `${name}.hex` }, providerStyle: { pixellab: { colorImage: `${name}.png` } } });
  }
  project.record({ assetId: opts.assetId, op: 'palette_extract', note: `${colours.length} colours → ${project.rel(hexFile)}${opts.apply ? ' (applied)' : ''}`, affectsExport: false });
  return { colours: colours.map(hex), hexFile, pngFile };
}

// -----------------------------------------------------------------------------
// Preview GIF, retime
// -----------------------------------------------------------------------------

export async function previewGif(
  project: Project,
  opts: { assetId: string; animation: string; direction?: string; stage?: FrameStage; scale?: number }
): Promise<{ file: string; gif: Buffer }> {
  const asset = project.asset(opts.assetId);
  const stage = opts.stage ?? 'frames';
  const dirs = project.framesOnDisk(asset.id, stage)[opts.animation];
  if (!dirs) throw new Error(`No ${stage} frames for "${opts.animation}"`);
  const direction = opts.direction ?? (asset.defaultDirection && dirs[asset.defaultDirection] ? asset.defaultDirection : asset.directions.find(d => dirs[d]))!;
  const files = dirs[direction];
  if (!files) throw new Error(`No ${stage} frames for ${opts.animation}/${direction}`);
  const spec = asset.animations[opts.animation];
  const gif = await animatedGif(
    files.map(f => fs.readFileSync(f)),
    {
      fps: spec?.fps ?? 10,
      scale: opts.scale ?? Math.max(1, Math.floor(256 / asset.canvas.width)),
      loop: (spec?.mode ?? 'repeat') === 'repeat',
      smooth: !project.isPixelArt(asset),
    }
  );
  const dir = path.join(project.exportDir(), asset.id);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${asset.id}_${opts.animation}_${direction}.gif`);
  fs.writeFileSync(file, gif);
  return { file, gif };
}

/**
 * Change an animation's timing without regenerating: fps and mode on the
 * record, and optionally resample to a new frame count (nearest frame, both
 * raw and normalised stages).
 */
export async function retimeAnimation(
  project: Project,
  opts: { assetId: string; animation: string; fps?: number; mode?: AnimationSpec['mode']; frames?: number }
): Promise<AnimationSpec> {
  const asset = project.asset(opts.assetId);
  if (!asset.animations[opts.animation]) throw new Error(`No animation "${opts.animation}"`);
  if (opts.frames) {
    for (const stage of ['raw', 'frames'] as const) {
      for (const [dir, files] of Object.entries(project.framesOnDisk(asset.id, stage)[opts.animation] ?? {})) {
        const src = files.map(f => fs.readFileSync(f));
        const out = Array.from({ length: opts.frames }, (_, i) => src[Math.min(src.length - 1, Math.floor((i * src.length) / opts.frames!))]);
        project.writeFrames(asset.id, stage, opts.animation, dir, out);
      }
    }
  }
  const next = project.updateAsset(asset.id, {
    animations: { [opts.animation]: { fps: opts.fps, mode: opts.mode, frames: opts.frames, contacts: opts.frames ? null : undefined } },
  });
  project.record({ assetId: asset.id, op: 'animate_retime', note: `${opts.animation}: ${JSON.stringify({ fps: opts.fps, mode: opts.mode, frames: opts.frames })}` });
  return next.animations[opts.animation];
}

// -----------------------------------------------------------------------------
// generate_pose: a still in a named pose (Ludo /assets/sprite/pose, Phase 18)
// -----------------------------------------------------------------------------

export type PoseOptions = {
  assetId: string;
  /** one of Ludo's named poses (LUDO_POSES), or 'Other' with a description */
  pose: LudoPose;
  description?: string;
  /** the still's animation name (default from the pose: attack-ready) */
  animation?: string;
  directions?: string[];
  /** the still each direction starts from (default stand) */
  fromAnimation?: string;
  /** 2–4: that many candidates for one direction, to pick from */
  variations?: number;
  timeoutSec?: number;
};

/**
 * Each direction's still redrawn in a named pose, the character kept, as a
 * one-frame animation: a start for animate_transfer_motion or
 * animate_from_prompt { fromAnimation }. Ludo's suggested motion prompt for
 * it is kept as the animation's action. Paid: 0.5 credits a result.
 */
export async function generatePose(project: Project, providers: Providers, opts: PoseOptions): Promise<OpResult & { animation: string }> {
  const asset = project.asset(opts.assetId);
  const ludo = providers.get('ludo');
  if (!(ludo instanceof LudoClient)) throw new Error('Re-posing by name is Ludo\'s: set LUDO_API_KEY.');
  providers.configure(project, ludo);
  if (opts.pose === 'Other' && !opts.description?.trim()) throw new Error("pose 'Other' needs a description of the pose.");
  const name = opts.animation ?? ((opts.pose === 'Other' ? opts.description! : opts.pose).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'pose');
  const from = opts.fromAnimation ?? DEFAULT_STAND_ANIMATION;
  const directions = directionsToGenerate(asset, opts.directions);
  if (!directions.length) throw new Error(`None of those directions belong to "${asset.id}" (${asset.directions.join(', ')}).`);
  const n = opts.variations ?? 1;
  if (n > 1 && directions.length > 1) throw new Error('variations are for one direction at a time (they become candidates to pick from): pass one direction.');
  const results: OpResult[] = [];
  for (const direction of directions) {
    const image = readFrameRef(project, asset, `raw:${from}/${direction}`);
    results.push(
      await runOp(project, providers, {
        asset,
        provider: ludo,
        op: 'generate_pose',
        kind: 'image',
        estimate: { amount: LUDO_POSE_CREDITS * n, unit: 'credits' },
        timeoutSec: opts.timeoutSec ?? 300,
        note: `${name}/${direction}: ${opts.pose}${opts.description ? ` (${opts.description})` : ''}, from ${from}`,
        target: n > 1 ? { stage: 'candidates', animation: name, direction } : { stage: 'raw', animation: name, direction },
        extra: { pose: { name: opts.pose } },
        submit: () => ludo.pose({ image, pose: opts.pose, description: opts.description, n: n > 1 ? n : undefined }, toProviderDirection(direction) ?? direction),
      })
    );
  }
  return { ...mergeResults(asset.id, results), animation: name };
}
