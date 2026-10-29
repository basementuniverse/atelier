import { alphaBBox, flipHorizontal, type Rgba } from './raw.js';

/**
 * Silhouette comparisons for the mirror check. Only shape is compared, not
 * colour: lighting from one side makes every sprite's colours asymmetric, but
 * something held in one hand changes the outline.
 */

const SOLID = 64;

/**
 * 1 − IoU of two silhouettes after standing them on the same spot (bounding
 * box bottom-centre), so different canvas sizes or offsets don't count.
 * 0 = identical outline, 1 = no overlap.
 */
export function silhouetteMismatch(a: Rgba, b: Rgba): number {
  const ba = alphaBBox(a, SOLID);
  const bb = alphaBBox(b, SOLID);
  if (!ba || !bb) return ba === bb ? 0 : 1;
  const dx = Math.round((ba.left + ba.right) / 2 - (bb.left + bb.right) / 2);
  const dy = ba.bottom - bb.bottom;
  const left = Math.min(ba.left, bb.left + dx);
  const right = Math.max(ba.right, bb.right + dx);
  const top = Math.min(ba.top, bb.top + dy);
  const bottom = Math.max(ba.bottom, bb.bottom + dy);
  const solid = (img: Rgba, x: number, y: number) =>
    x >= 0 && y >= 0 && x < img.width && y < img.height && img.data[(y * img.width + x) * 4 + 3] > SOLID;
  let inter = 0,
    union = 0;
  for (let y = top; y <= bottom; y++) {
    for (let x = left; x <= right; x++) {
      const p = solid(a, x, y);
      const q = solid(b, x - dx, y - dy);
      if (p && q) inter++;
      if (p || q) union++;
    }
  }
  return union ? 1 - inter / union : 0;
}

/** How far a view is from its own mirror image (a front view holding something in one hand scores high) */
export function selfAsymmetry(img: Rgba): number {
  return silhouetteMismatch(img, flipHorizontal(img));
}

/** How far a provider's real view of a direction is from the flipped source we would use instead */
export function mirrorMismatch(real: Rgba, source: Rgba): number {
  return silhouetteMismatch(real, flipHorizontal(source));
}
