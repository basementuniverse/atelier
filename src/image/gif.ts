import sharp from 'sharp';
import { decode } from './raw.js';

/**
 * An animated GIF of frames at an integer scale (nearest-neighbour unless smooth). GIF alpha
 * is 1-bit, so soft edges are cut at 50%; pass a background to flatten instead.
 */
export async function animatedGif(
  frames: Buffer[],
  opts: { fps: number; scale?: number; loop?: boolean; smooth?: boolean; background?: { r: number; g: number; b: number } }
): Promise<Buffer> {
  if (!frames.length) throw new Error('No frames');
  const scale = Math.max(1, Math.round(opts.scale ?? 1));
  const first = await decode(frames[0]);
  const scaled: Buffer[] = [];
  for (const f of frames) {
    let img = sharp(f).resize(first.width * scale, first.height * scale, { kernel: opts.smooth ? 'lanczos3' : 'nearest', fit: 'fill' });
    if (opts.background) img = img.flatten({ background: opts.background });
    scaled.push(await img.png().toBuffer());
  }
  const delay = Math.round(1000 / Math.max(0.1, opts.fps));
  return sharp(scaled, { join: { animated: true } })
    .gif({ delay: scaled.map(() => delay), loop: opts.loop === false ? 1 : 0 })
    .toBuffer();
}
