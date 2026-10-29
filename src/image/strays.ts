import type { Rgba } from './raw.js';

/**
 * Stray fragments: small islands of pixels detached from the figure, e.g. a
 * grey sliver under the feet left by a provider (seen in a painted walk), or
 * specks from background removal. Found as 8-connected components of visible
 * pixels; anything far smaller than the largest component is a stray.
 */

export type Component = { pixels: number[]; area: number; maxAlpha: number; bbox: { left: number; top: number; right: number; bottom: number } };

/** 8-connected components of pixels with alpha > threshold, largest first */
export function components(img: Rgba, threshold = 8): Component[] {
  const { width, height, data } = img;
  const seen = new Uint8Array(width * height);
  const out: Component[] = [];
  const stack: number[] = [];
  for (let start = 0; start < width * height; start++) {
    if (seen[start] || data[start * 4 + 3] <= threshold) continue;
    const pixels: number[] = [];
    let maxAlpha = 0;
    let left = width,
      top = height,
      right = -1,
      bottom = -1;
    seen[start] = 1;
    stack.push(start);
    while (stack.length) {
      const p = stack.pop()!;
      pixels.push(p);
      const x = p % width;
      const y = (p - x) / width;
      maxAlpha = Math.max(maxAlpha, data[p * 4 + 3]);
      if (x < left) left = x;
      if (x > right) right = x;
      if (y < top) top = y;
      if (y > bottom) bottom = y;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
          const q = ny * width + nx;
          if (seen[q] || data[q * 4 + 3] <= threshold) continue;
          seen[q] = 1;
          stack.push(q);
        }
      }
    }
    out.push({ pixels, area: pixels.length, maxAlpha, bbox: { left, top, right, bottom } });
  }
  return out.sort((a, b) => b.area - a.area);
}

export type StrayOptions = {
  /** a component smaller than this share of the largest one is a stray (default 0.01) */
  maxShare?: number;
  /** alpha above which a pixel counts as visible (default 8) */
  threshold?: number;
};

/**
 * Components that look like strays. Ones made only of faint pixels (alpha ≤ 64)
 * are included for cleanup but marked, since they're barely visible.
 */
export function findStrays(img: Rgba, opts: StrayOptions = {}): Component[] {
  const all = components(img, opts.threshold ?? 8);
  if (all.length < 2) return [];
  const limit = all[0].area * (opts.maxShare ?? 0.01);
  return all.slice(1).filter(c => c.area < limit);
}

/** Visible strays only (some pixel above alpha 64): what QA reports */
export function visibleStrays(img: Rgba, opts: StrayOptions = {}): Component[] {
  return findStrays(img, opts).filter(c => c.maxAlpha > 64);
}

/** A copy with the given components made transparent */
export function removeComponents(img: Rgba, list: Component[]): Rgba {
  const data = Buffer.from(img.data);
  for (const c of list) for (const p of c.pixels) data.fill(0, p * 4, p * 4 + 4);
  return { width: img.width, height: img.height, data };
}
