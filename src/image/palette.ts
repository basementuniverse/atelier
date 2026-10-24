import fs from 'node:fs';
import { blank, encode, type Rgba } from './raw.js';

export type RGB = [number, number, number];

export function hex(c: RGB): string {
  return '#' + c.map(v => v.toString(16).padStart(2, '0')).join('');
}

export function parseHex(s: string): RGB | undefined {
  const m = s.trim().match(/^#?([0-9a-f]{6})\b/i);
  if (!m) return undefined;
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** One #rrggbb per line; blank lines and lines starting with ; or // are ignored. */
export function readPaletteFile(file: string): RGB[] {
  return fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .map(l => l.trim())
    .filter(l => l && !l.startsWith(';') && !l.startsWith('//'))
    .map(parseHex)
    .filter((c): c is RGB => !!c);
}

export function writePaletteFile(file: string, colours: RGB[]): void {
  fs.writeFileSync(file, colours.map(hex).join('\n') + '\n');
}

/** A 1px-tall strip of the palette (PixelLab's color_image, previews) */
export async function paletteStrip(colours: RGB[]): Promise<Buffer> {
  const img = blank(Math.max(1, colours.length), 1);
  colours.forEach((c, i) => {
    img.data[i * 4] = c[0];
    img.data[i * 4 + 1] = c[1];
    img.data[i * 4 + 2] = c[2];
    img.data[i * 4 + 3] = 255;
  });
  return encode(img);
}

type Bucket = { r: number; g: number; b: number; n: number }[];

/** Opaque colours with counts, across all images */
function histogram(images: Rgba[], alphaThreshold: number): Map<number, number> {
  const counts = new Map<number, number>();
  for (const img of images) {
    for (let i = 0; i < img.data.length; i += 4) {
      if (img.data[i + 3] < alphaThreshold) continue;
      const key = (img.data[i] << 16) | (img.data[i + 1] << 8) | img.data[i + 2];
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }
  return counts;
}

/**
 * Median-cut palette shared by all images, most frequent colour first.
 * When there are no more distinct colours than maxColors, they are returned as-is.
 */
export function extractPalette(images: Rgba[], maxColors: number, alphaThreshold = 128): RGB[] {
  const counts = histogram(images, alphaThreshold);
  const all: Bucket = [...counts].map(([k, n]) => ({ r: (k >> 16) & 255, g: (k >> 8) & 255, b: k & 255, n }));
  if (!all.length) return [];
  if (all.length <= maxColors) return all.sort((a, b) => b.n - a.n).map(c => [c.r, c.g, c.b]);

  const boxes: Bucket[] = [all];
  const range = (box: Bucket, ch: 'r' | 'g' | 'b') => {
    let lo = 255,
      hi = 0;
    for (const c of box) {
      if (c[ch] < lo) lo = c[ch];
      if (c[ch] > hi) hi = c[ch];
    }
    return hi - lo;
  };
  while (boxes.length < maxColors) {
    // split the box with the widest channel range (weighted by population)
    let best = -1,
      bestScore = 0;
    boxes.forEach((box, i) => {
      if (box.length < 2) return;
      const pop = box.reduce((t, c) => t + c.n, 0);
      const score = Math.max(range(box, 'r'), range(box, 'g'), range(box, 'b')) * Math.sqrt(pop);
      if (score > bestScore) {
        bestScore = score;
        best = i;
      }
    });
    if (best < 0) break;
    const box = boxes[best];
    const ch = (['r', 'g', 'b'] as const).reduce((a, b) => (range(box, b) > range(box, a) ? b : a));
    box.sort((a, b) => a[ch] - b[ch]);
    const total = box.reduce((t, c) => t + c.n, 0);
    let acc = 0,
      cut = 1;
    for (let i = 0; i < box.length - 1; i++) {
      acc += box[i].n;
      if (acc >= total / 2) {
        cut = i + 1;
        break;
      }
    }
    boxes.splice(best, 1, box.slice(0, cut), box.slice(cut));
  }
  return boxes
    .map(box => {
      const n = box.reduce((t, c) => t + c.n, 0);
      const avg = (ch: 'r' | 'g' | 'b') => Math.round(box.reduce((t, c) => t + c[ch] * c.n, 0) / n);
      return { c: [avg('r'), avg('g'), avg('b')] as RGB, n };
    })
    .sort((a, b) => b.n - a.n)
    .map(x => x.c);
}

/** "Redmean" weighted RGB distance: cheap and much closer to perception than plain RGB */
function distance(r1: number, g1: number, b1: number, c: RGB): number {
  const rm = (r1 + c[0]) / 2;
  const dr = r1 - c[0],
    dg = g1 - c[1],
    db = b1 - c[2];
  return (2 + rm / 256) * dr * dr + 4 * dg * dg + (2 + (255 - rm) / 256) * db * db;
}

export type QuantiseOptions = {
  /** Alpha below this becomes fully transparent; at or above, fully opaque (when binaryAlpha) */
  alphaThreshold?: number;
  /** Pixel art wants hard edges: snap alpha to 0/255 (default true) */
  binaryAlpha?: boolean;
};

/** Map every opaque pixel to its nearest palette colour. Returns a new image and how many pixels changed. */
export function quantise(img: Rgba, palette: RGB[], opts: QuantiseOptions = {}): { image: Rgba; changed: number } {
  if (!palette.length) throw new Error('Empty palette');
  const threshold = opts.alphaThreshold ?? 128;
  const binary = opts.binaryAlpha ?? true;
  const out: Rgba = { width: img.width, height: img.height, data: Buffer.from(img.data) };
  const cache = new Map<number, RGB>();
  let changed = 0;
  for (let i = 0; i < out.data.length; i += 4) {
    const a = out.data[i + 3];
    if (a === 0) continue;
    if (binary && a < threshold) {
      out.data.fill(0, i, i + 4);
      changed++;
      continue;
    }
    const r = out.data[i],
      g = out.data[i + 1],
      b = out.data[i + 2];
    const key = (r << 16) | (g << 8) | b;
    let best = cache.get(key);
    if (!best) {
      best = palette[0];
      let bestD = Infinity;
      for (const c of palette) {
        const d = distance(r, g, b, c);
        if (d < bestD) {
          bestD = d;
          best = c;
        }
      }
      cache.set(key, best);
    }
    if (best[0] !== r || best[1] !== g || best[2] !== b || (binary && a !== 255)) changed++;
    out.data[i] = best[0];
    out.data[i + 1] = best[1];
    out.data[i + 2] = best[2];
    if (binary) out.data[i + 3] = 255;
  }
  return { image: out, changed };
}

/** Share of opaque pixels (alpha ≥ threshold) whose colour is not exactly in the palette */
export function offPaletteRatio(img: Rgba, palette: RGB[], alphaThreshold = 128): number {
  const set = new Set(palette.map(c => (c[0] << 16) | (c[1] << 8) | c[2]));
  let opaque = 0,
    off = 0;
  for (let i = 0; i < img.data.length; i += 4) {
    if (img.data[i + 3] < alphaThreshold) continue;
    opaque++;
    if (!set.has((img.data[i] << 16) | (img.data[i + 1] << 8) | img.data[i + 2])) off++;
  }
  return opaque ? off / opaque : 0;
}

/** Share of non-transparent pixels that are semi-transparent (soft edges in pixel art) */
export function softAlphaRatio(img: Rgba): number {
  let visible = 0,
    soft = 0;
  for (let i = 3; i < img.data.length; i += 4) {
    const a = img.data[i];
    if (a === 0) continue;
    visible++;
    if (a < 247) soft++;
  }
  return visible ? soft / visible : 0;
}
