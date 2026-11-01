import { blank, type Rgba } from './raw.js';

/**
 * Painted art to pixel art: every pixelSize × pixelSize cell of a frame becomes
 * one flat, opaque colour or nothing, so edges come out hard. The grid is laid
 * from an origin, so a sprite's feet can end exactly on a cell's last row.
 *
 * A cell is kept when the frame covers at least half of it. Its colour is the
 * mean of the pixels nearest its most common shade: a plain mean turns a dark
 * outline running through a cell into mud, and the outline is what makes a
 * sprite read at this size.
 */

export type PixelateOptions = {
  pixelSize: number;
  /** a column and a row that cell edges fall on (default 0, 0) */
  originX?: number;
  originY?: number;
  /** share of a cell the frame has to cover for it to be kept (default 0.5) */
  coverage?: number;
};

/** Shades within this RGB distance of a cell's most common one count towards its colour */
const SAME_SHADE = 48;

/** The colour of one cell, from the visible pixels at these indexes */
function cellColour(img: Rgba, pixels: number[]): [number, number, number] {
  const d = img.data;
  const near = (a: number, b: number) => Math.abs(d[a] - d[b]) + Math.abs(d[a + 1] - d[b + 1]) + Math.abs(d[a + 2] - d[b + 2]) <= SAME_SHADE;
  let best = pixels[0];
  let bestWeight = -1;
  for (const p of pixels) {
    let weight = 0;
    for (const q of pixels) if (near(p, q)) weight += d[q + 3];
    if (weight > bestWeight) {
      bestWeight = weight;
      best = p;
    }
  }
  let r = 0,
    g = 0,
    b = 0,
    total = 0;
  for (const q of pixels) {
    if (!near(best, q)) continue;
    const a = d[q + 3];
    r += d[q] * a;
    g += d[q + 1] * a;
    b += d[q + 2] * a;
    total += a;
  }
  return [Math.round(r / total), Math.round(g / total), Math.round(b / total)];
}

export function pixelateImage(img: Rgba, opts: PixelateOptions): Rgba {
  const size = opts.pixelSize;
  const coverage = opts.coverage ?? 0.5;
  const out = blank(img.width, img.height);
  // the first cell may be cut off by the image's edge
  const startX = (((opts.originX ?? 0) % size) + size) % size;
  const startY = (((opts.originY ?? 0) % size) + size) % size;
  for (let top = startY ? startY - size : 0; top < img.height; top += size) {
    for (let left = startX ? startX - size : 0; left < img.width; left += size) {
      const x0 = Math.max(0, left);
      const y0 = Math.max(0, top);
      const x1 = Math.min(img.width, left + size);
      const y1 = Math.min(img.height, top + size);
      const pixels: number[] = [];
      let alpha = 0;
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const i = (y * img.width + x) * 4;
          if (!img.data[i + 3]) continue;
          alpha += img.data[i + 3];
          pixels.push(i);
        }
      }
      if (alpha / 255 < coverage * (x1 - x0) * (y1 - y0)) continue;
      const [r, g, b] = cellColour(img, pixels);
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const i = (y * img.width + x) * 4;
          out.data[i] = r;
          out.data[i + 1] = g;
          out.data[i + 2] = b;
          out.data[i + 3] = 255;
        }
      }
    }
  }
  return out;
}
