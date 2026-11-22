import sharp from 'sharp';
import { alphaBBox, type Rgba } from './raw.js';

/**
 * Edits put back on the frame they were made from (QA round, 22 Nov 2026).
 * gpt-image redraws the whole image and treats a mask as a hint, so a masked
 * edit came back as a taller, thinner figure with a smaller head; Ludo kept
 * the head but once returned a close-up. A masked edit keeps the original
 * outside the mask and takes the provider's pixels only inside it, after a
 * check that the provider didn't move or rescale the figure (which would
 * half-paste a different drawing).
 */

/** The provider's image at the frame's size: stretched when the shapes agree (within 3%), else fitted inside and centred */
export async function toFrameSize(edited: Rgba, width: number, height: number): Promise<Rgba> {
  if (edited.width === width && edited.height === height) return edited;
  const same = Math.abs(edited.width / edited.height - width / height) <= 0.03 * (width / height);
  const { data, info } = await sharp(edited.data, { raw: { width: edited.width, height: edited.height, channels: 4 } })
    .resize(width, height, { fit: same ? 'fill' : 'contain', kernel: 'lanczos3', background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { width: info.width, height: info.height, data };
}

/** White (luminance above half) = may change, as a 0/1 map */
function maskMap(mask: Rgba): Uint8Array {
  const out = new Uint8Array(mask.width * mask.height);
  for (let i = 0; i < out.length; i++) out[i] = (mask.data[i * 4] + mask.data[i * 4 + 1] + mask.data[i * 4 + 2]) / 3 > 127 && mask.data[i * 4 + 3] > 127 ? 1 : 0;
  return out;
}

/** A box blur of a 0..1 map, radius r, as floats (two passes, separable) */
function blur(map: Float32Array, w: number, h: number, r: number): Float32Array {
  if (r <= 0) return map;
  const tmp = new Float32Array(w * h);
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let s = 0, n = 0;
      for (let k = -r; k <= r; k++) {
        const xx = x + k;
        if (xx < 0 || xx >= w) continue;
        s += map[y * w + xx];
        n++;
      }
      tmp[y * w + x] = s / n;
    }
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let s = 0, n = 0;
      for (let k = -r; k <= r; k++) {
        const yy = y + k;
        if (yy < 0 || yy >= h) continue;
        s += tmp[yy * w + x];
        n++;
      }
      out[y * w + x] = s / n;
    }
  }
  return out;
}

/** Grow a 0/1 map by r px (square) */
function grow(map: Uint8Array, w: number, h: number, r: number): Float32Array {
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (!map[y * w + x]) continue;
    for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
      const xx = x + dx, yy = y + dy;
      if (xx >= 0 && yy >= 0 && xx < w && yy < h) out[yy * w + xx] = 1;
    }
  }
  return out;
}

export type EditCheck = {
  /** silhouette overlap (alpha above 64) between the original and the edit outside the mask, 0–1 (1 where both are empty) */
  outsideIoU: number;
  /** the edit's figure against the original's: height and width ratios, and how far its centre moved (share of the original's height) */
  figure?: { height: number; width: number; shift: number; cropped: boolean };
  /** the edit moved, rescaled or cropped the figure */
  moved: boolean;
};

/** Below this overlap outside the mask, the provider redrew the figure rather than editing it */
export const OUTSIDE_IOU_MIN = 0.9;

/** How the edit's figure compares with the original's, where nothing was meant to change (all of it, without a mask) */
export function checkEdit(original: Rgba, edited: Rgba, mask?: Rgba): EditCheck {
  const w = original.width;
  const h = original.height;
  const m = mask ? maskMap(mask) : undefined;
  let both = 0, either = 0;
  for (let i = 0; i < w * h; i++) {
    if (m?.[i]) continue;
    const a = original.data[i * 4 + 3] > 64 ? 1 : 0;
    const b = edited.data[i * 4 + 3] > 64 ? 1 : 0;
    both += a & b;
    either += a | b;
  }
  const outsideIoU = either ? both / either : 1;
  const ob = alphaBBox(original, 64);
  const eb = alphaBBox(edited, 64);
  let figure: EditCheck['figure'];
  if (ob && eb) {
    const oh = ob.bottom - ob.top + 1, ow = ob.right - ob.left + 1;
    const eh = eb.bottom - eb.top + 1, ew = eb.right - eb.left + 1;
    const shift = Math.hypot((eb.left + eb.right - ob.left - ob.right) / 2, (eb.top + eb.bottom - ob.top - ob.bottom) / 2) / oh;
    const touches = (b: typeof ob) => b.left === 0 || b.top === 0 || b.right === w - 1 || b.bottom === h - 1;
    figure = { height: round(eh / oh), width: round(ew / ow), shift: round(shift), cropped: touches(eb) && !touches(ob) };
  }
  // without a mask, the whole figure may change on purpose: only its size, place and crop count
  const resized = !!figure && (Math.abs(figure.height - 1) > 0.12 || figure.shift > 0.1 || figure.cropped);
  const moved = (m ? outsideIoU < OUTSIDE_IOU_MIN : false) || resized || (!figure && !!ob);
  return { outsideIoU: round(outsideIoU), figure, moved };
}

const round = (v: number) => Math.round(v * 1000) / 1000;

/**
 * The original outside the mask and the edit inside it, the mask grown and
 * feathered by `feather` px so the join doesn't show. Colours are mixed
 * premultiplied, so a transparent side doesn't darken the edge.
 */
export function compositeEdit(original: Rgba, edited: Rgba, mask: Rgba, feather = 3): Rgba {
  const w = original.width;
  const h = original.height;
  const weights = blur(grow(maskMap(mask), w, h, feather), w, h, feather);
  const out = Buffer.alloc(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const k = Math.min(1, weights[i]);
    const ao = (original.data[i * 4 + 3] / 255) * (1 - k);
    const ae = (edited.data[i * 4 + 3] / 255) * k;
    const a = ao + ae;
    if (a <= 0) continue;
    for (let c = 0; c < 3; c++) out[i * 4 + c] = Math.round((original.data[i * 4 + c] * ao + edited.data[i * 4 + c] * ae) / a);
    out[i * 4 + 3] = Math.round(a * 255);
  }
  return { width: w, height: h, data: out };
}
