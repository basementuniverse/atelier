import { softAlphaRatio } from './palette.js';
import type { Rgba } from './raw.js';

/**
 * What can be measured about a reference image's look, as opposed to read from
 * it. The size of its art's pixels comes from where colours change: in pixel art
 * scaled up by n, every change falls on a grid n px apart, and in painted art
 * they fall everywhere.
 */

export type ImageMeasure = {
  width: number;
  height: number;
  /** exact colours among visible pixels */
  colours: number;
  /** image pixels per pixel of art: 1 when no grid shows */
  pixelSize: number;
  /** share of visible pixels that are semi-transparent */
  softAlpha: number;
  /** drawn as pixels, at pixelSize; otherwise smooth */
  pixelArt: boolean;
};

/** A change smaller than this in every channel doesn't count, so JPEG noise doesn't hide a grid */
const EDGE = 24;
/** Share of a frame's colour changes that must sit on the grid */
const ON_GRID = 0.92;
/** Fewer positions than this with changes can't show a grid: one rectangle has two */
const MIN_POSITIONS = 8;
/** With no grid, this few colours means art drawn pixel by pixel at this size */
const MAX_NATIVE_COLOURS = 128;

/** How much colour changes at each column (axis x) or row (axis y), over the whole image */
function changes(img: Rgba, axis: 'x' | 'y'): number[] {
  const { width, height, data } = img;
  const [along, across] = axis === 'x' ? [width, height] : [height, width];
  const out = new Array<number>(along).fill(0);
  const at = (a: number, c: number) => (axis === 'x' ? c * width + a : a * width + c) * 4;
  for (let c = 0; c < across; c++) {
    for (let a = 1; a < along; a++) {
      const p = at(a, c);
      const q = at(a - 1, c);
      // fully transparent pixels hold no colour of their own
      if (!data[p + 3] && !data[q + 3]) continue;
      const change = Math.max(Math.abs(data[p] - data[q]), Math.abs(data[p + 1] - data[q + 1]), Math.abs(data[p + 2] - data[q + 2]), Math.abs(data[p + 3] - data[q + 3]));
      // squared, so a real edge outweighs the ringing JPEG leaves beside it
      if (change > EDGE) out[a] += change * change;
    }
  }
  return out;
}

/** The widest grid that nearly all changes fall on, or 1 */
function gridSize(counts: number[]): number {
  const total = counts.reduce((a, b) => a + b, 0);
  if (counts.filter(Boolean).length < MIN_POSITIONS) return 1;
  for (let n = Math.floor(counts.length / MIN_POSITIONS); n >= 2; n--) {
    const byPhase = new Array<number>(n).fill(0);
    counts.forEach((c, i) => (byPhase[i % n] += c));
    if (Math.max(...byPhase) / total >= ON_GRID) return n;
  }
  return 1;
}

const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a);

export function measureImage(img: Rgba): ImageMeasure {
  const seen = new Set<number>();
  for (let i = 0; i < img.data.length; i += 4) {
    if (img.data[i + 3]) seen.add((img.data[i] << 16) | (img.data[i + 1] << 8) | img.data[i + 2]);
  }
  const pixelSize = gcd(gridSize(changes(img, 'x')), gridSize(changes(img, 'y')));
  const softAlpha = softAlphaRatio(img);
  return {
    width: img.width,
    height: img.height,
    colours: seen.size,
    pixelSize,
    softAlpha: Math.round(softAlpha * 1000) / 1000,
    pixelArt: pixelSize > 1 || (seen.size <= MAX_NATIVE_COLOURS && softAlpha <= 0.02),
  };
}
