import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Body, Motion } from './schema.js';
import { getSetting } from './env.js';
import { yawOf } from './directions.js';
import { motionSeconds, plantedAt, poseAtFrame } from './motions.js';
import { passPng } from './render.js';
import { animatedGif } from '../image/gif.js';
import { defaultBody, fk, mannequinMeshes, STAND, type Body as RenderBody } from '../../web/render/humanoid.js';
import { render } from '../../web/render/raster.js';
import { viewCamera } from '../../web/render/camera.js';
import { writeGlb } from '../../web/render/gltf.js';

/**
 * A mannequin with a character's body (SPEC §12 Phase 8 step 8): rendered
 * through a 3D motion at a direction's view as a short video, the guide
 * Ludo's transfer motion takes for a painted character; and as a T-pose GLB,
 * for Meshy to rig once so its animation library can be imported.
 */

export type MannequinVideoOptions = {
  /** frame size, px */
  size?: number;
  fps?: number;
  /** Ludo takes clips of about 4 s */
  maxSeconds?: number;
  pitch: number;
  /** play the motion over this many seconds instead of its own length: an in-memory retime (fitDuration) */
  seconds?: number;
};

/** The mannequin's frames, on white, standing on the same spot every frame */
export async function mannequinFrames(motion: Motion, body: Body | undefined, direction: string, opts: MannequinVideoOptions): Promise<{ frames: Buffer[]; fps: number }> {
  const size = opts.size ?? 384;
  const fps = opts.fps ?? 12;
  const seconds = Math.min(opts.maxSeconds ?? 4, motionSeconds(motion));
  // a retime shows the same stretch of the motion over more (or fewer) frames
  const count = Math.max(2, Math.round((opts.seconds ?? seconds) * fps));
  // in hip heights, so the framing is the same for any body
  const b: RenderBody = body ? scaleBody(body, 1 / body.hipHeight) : defaultBody(1);
  const yaw = yawOf(direction) ?? 0;
  const origin = { x: size / 2, y: size * 0.88 };
  const scale = (size * 0.78) / 1.9;
  const camera = viewCamera({ pitch: opts.pitch, yaw, width: size, height: size, scale, origin, radius: 3 });
  const standFeet = fk(b, STAND);
  const frames: Buffer[] = [];
  for (let i = 0; i < count; i++) {
    const f = (i / count) * motion.fps * seconds;
    const pose = poseAtFrame(motion, f);
    const t = pose.translation;
    // the lowest planted foot (or the lower foot) on the ground
    let at = fk(b, pose.rotations, [t[0], t[1], t[2]]);
    const feet = plantedAt(motion, f);
    const ground = Math.min(...(feet.length ? feet : (['leftFoot', 'rightFoot'] as const)).map(foot => at.pos[foot][1] - standFeet.pos[foot][1]));
    at = fk(b, pose.rotations, [t[0], t[1] - ground, t[2]]);
    const meshes = mannequinMeshes(b, at).map(m => ({ ...m, node: 0 }));
    const lit = render({ meshes }, camera, { passes: ['lit'], supersample: 2, light: { direction: [-0.4, 0.7, 0.6] } }).lit!;
    frames.push(await passPng(lit));
  }
  return { frames, fps };
}

function scaleBody(body: Body, k: number): RenderBody {
  const s = (v: number[]) => v.map(x => x * k);
  return {
    offsets: Object.fromEntries(Object.entries(body.offsets).map(([b, v]) => [b, s(v)])),
    tips: { ...defaultBody(1).tips, ...Object.fromEntries(Object.entries(body.tips).map(([b, v]) => [b, s(v)])) },
  };
}

/** ffmpeg, if there is one: $ATELIER_FFMPEG or on the PATH */
export function ffmpegPath(): string | undefined {
  const candidate = getSetting('ATELIER_FFMPEG') ?? 'ffmpeg';
  try {
    const r = spawnSync(candidate, ['-version'], { stdio: 'ignore', timeout: 5000 });
    return r.status === 0 ? candidate : undefined;
  } catch {
    return undefined;
  }
}

export type Video = { data: Buffer; mime: string; ext: string };

/** H.264 MP4 through ffmpeg when it's installed, else an animated GIF (on white, so its 1-bit alpha doesn't matter) */
export async function encodeVideo(frames: Buffer[], fps: number, opts: { format?: 'mp4' | 'gif' } = {}): Promise<Video> {
  const ffmpeg = opts.format === 'gif' ? undefined : ffmpegPath();
  if (ffmpeg) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atelier-video-'));
    try {
      frames.forEach((f, i) => fs.writeFileSync(path.join(dir, `${String(i).padStart(4, '0')}.png`), f));
      const out = path.join(dir, 'out.mp4');
      const r = spawnSync(
        ffmpeg,
        ['-y', '-loglevel', 'error', '-framerate', String(fps), '-i', path.join(dir, '%04d.png'), '-vf', 'format=yuv420p', '-c:v', 'libx264', '-movflags', '+faststart', out],
        { stdio: ['ignore', 'ignore', 'pipe'], timeout: 60000 }
      );
      if (r.status === 0 && fs.existsSync(out)) return { data: fs.readFileSync(out), mime: 'video/mp4', ext: 'mp4' };
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
  if (opts.format === 'mp4') throw new Error('Making an MP4 needs ffmpeg (on the PATH, or ATELIER_FFMPEG).');
  return { data: await animatedGif(frames, { fps, smooth: true, background: { r: 255, g: 255, b: 255 } }), mime: 'image/gif', ext: 'gif' };
}

/** The mannequin standing in a T-pose, about 1.7 m tall, as a GLB: what Meshy rigs */
export function mannequinGlb(heightMetres = 1.7): Uint8Array {
  const body = defaultBody(heightMetres / 1.81);
  const meshes = mannequinMeshes(body, fk(body, {}));
  return writeGlb({ meshes, generator: 'Atelier mannequin' });
}

/** The mannequin through a motion from several directions: a row per direction, `count` frames across the clip */
export async function motionSheet(motion: Motion, opts: { body?: Body; pitch: number; directions?: string[]; count?: number; size?: number; title?: string }): Promise<Buffer> {
  const { contactSheet } = await import('../image/sheet.js');
  const directions = opts.directions ?? ['s', 'w', 'n', 'e'];
  const count = opts.count ?? 8;
  const seconds = motionSeconds(motion);
  const rows = [];
  for (const direction of directions) {
    const { frames } = await mannequinFrames(motion, opts.body, direction, { pitch: opts.pitch, size: opts.size ?? 128, fps: count / Math.max(seconds, 1e-6), maxSeconds: seconds });
    rows.push({ label: direction, frames: frames.slice(0, count), captions: frames.slice(0, count).map((_, i) => `${Math.round(((i * seconds) / count) * motion.fps)}`) });
  }
  return contactSheet(rows, { smooth: true, title: opts.title ?? `${motion.id}: ${seconds.toFixed(2)} s, ${motion.frames} frames at ${Math.round(motion.fps * 100) / 100} fps${motion.loop ? ', loops' : ''}` });
}
