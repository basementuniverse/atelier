import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { blank, encode, type Rgba } from '../src/image/raw.js';

export function tempDir(prefix = 'atelier-test-'): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

export function fillRect(img: Rgba, x: number, y: number, w: number, h: number, rgb: [number, number, number]) {
  for (let yy = y; yy < y + h; yy++) {
    for (let xx = x; xx < x + w; xx++) {
      if (xx < 0 || yy < 0 || xx >= img.width || yy >= img.height) continue;
      const i = (yy * img.width + xx) * 4;
      img.data[i] = rgb[0];
      img.data[i + 1] = rgb[1];
      img.data[i + 2] = rgb[2];
      img.data[i + 3] = 255;
    }
  }
}

/**
 * A little test figure: head, body, two legs. `phase` swings the legs,
 * (ox, oy) shifts the whole figure, `facing` puts a "nose" on one side so
 * mirroring is visible.
 */
export function figure(opts: {
  size: number;
  /** canvas size if different from the figure's design size */
  canvas?: number;
  ox?: number;
  oy?: number;
  phase?: number;
  facing?: 'left' | 'right';
  colour?: [number, number, number];
}): Rgba {
  const s = opts.size;
  const cs = opts.canvas ?? s;
  const img = blank(cs, cs);
  const cx = Math.floor(cs / 2) + (opts.ox ?? 0);
  const feet = cs - 4 + (opts.oy ?? 0);
  const c = opts.colour ?? [60, 120, 200];
  const u = Math.max(1, Math.floor(s / 16));
  fillRect(img, cx - 2 * u, feet - 14 * u, 4 * u, 4 * u, [230, 190, 150]); // head
  fillRect(img, opts.facing === 'left' ? cx - 3 * u : cx + 2 * u, feet - 12 * u, u, u, [200, 60, 60]); // nose
  fillRect(img, cx - 3 * u, feet - 10 * u, 6 * u, 6 * u, c); // body
  const swing = Math.round(Math.sin(opts.phase ?? 0) * 2 * u);
  fillRect(img, cx - 2 * u + swing, feet - 4 * u, u, 4 * u + 1, [40, 40, 40]); // leg 1 (lowest row = feet)
  fillRect(img, cx + u - swing, feet - 4 * u, u, 4 * u + 1, [40, 40, 40]); // leg 2
  return img;
}

export async function figurePng(opts: Parameters<typeof figure>[0]): Promise<Buffer> {
  return encode(figure(opts));
}

export async function walkFrames(n: number, size: number, extra: Partial<Parameters<typeof figure>[0]> = {}) {
  const frames: Buffer[] = [];
  for (let i = 0; i < n; i++) frames.push(await figurePng({ size, phase: (i / n) * Math.PI * 2, ...extra }));
  return frames;
}
