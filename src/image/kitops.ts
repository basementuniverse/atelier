// Image work for character kits (Phase 13): binary masks and their morphology, HSV bands, drawing
// an image moved, scaled and turned onto another, and finding a head in a frame by matching. Plain
// RGBA loops, as the rest of src/image/ does where exactness matters.
import { blank, type Rgba } from './raw.js';

/** One byte per pixel, 1 = in */
export type Mask = { width: number; height: number; data: Uint8Array };

export const maskOf = (img: Rgba, threshold = 127): Mask => {
  const data = new Uint8Array(img.width * img.height);
  for (let i = 0; i < data.length; i++) data[i] = img.data[i * 4 + 3] > threshold ? 1 : 0;
  return { width: img.width, height: img.height, data };
};

export const emptyMask = (width: number, height: number): Mask => ({ width, height, data: new Uint8Array(width * height) });

export const countMask = (m: Mask) => m.data.reduce((n, v) => n + v, 0);

/** Grow (or with `erode`, shrink) by `n` steps of the four neighbours, as scipy's binary_dilation with its default cross */
export function dilate(m: Mask, n: number, erode = false): Mask {
  let cur = m.data;
  const { width: w, height: h } = m;
  for (let k = 0; k < n; k++) {
    const next = new Uint8Array(cur);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        if (erode ? !cur[i] : cur[i]) continue;
        const near = (x > 0 && cur[i - 1]) || (x < w - 1 && cur[i + 1]) || (y > 0 && cur[i - w]) || (y < h - 1 && cur[i + w]);
        // erosion: a pixel in the mask goes when any neighbour is out (or it's on the edge)
        if (erode) {
          const out = x === 0 || x === w - 1 || y === 0 || y === h - 1 || !cur[i - 1] || !cur[i + 1] || !cur[i - w] || !cur[i + w];
          if (out) next[i] = 0;
        } else if (near) next[i] = 1;
      }
    }
    cur = next;
  }
  return { width: w, height: h, data: cur };
}

export const erode = (m: Mask, n: number) => dilate(m, n, true);
export const opening = (m: Mask, n: number) => dilate(erode(m, n), n);
export const closing = (m: Mask, n: number) => erode(dilate(m, n), n);

export function and(a: Mask, b: Mask): Mask {
  const data = new Uint8Array(a.data.length);
  for (let i = 0; i < data.length; i++) data[i] = a.data[i] & b.data[i];
  return { ...a, data };
}
export function or(a: Mask, b: Mask): Mask {
  const data = new Uint8Array(a.data.length);
  for (let i = 0; i < data.length; i++) data[i] = a.data[i] | b.data[i];
  return { ...a, data };
}
export function not(a: Mask): Mask {
  const data = new Uint8Array(a.data.length);
  for (let i = 0; i < data.length; i++) data[i] = a.data[i] ? 0 : 1;
  return { ...a, data };
}

/** Holes (out pixels the border can't reach) filled in */
export function fillHoles(m: Mask): Mask {
  const { width: w, height: h } = m;
  const outside = new Uint8Array(w * h);
  const stack: number[] = [];
  const push = (i: number) => {
    if (!m.data[i] && !outside[i]) {
      outside[i] = 1;
      stack.push(i);
    }
  };
  for (let x = 0; x < w; x++) push(x), push((h - 1) * w + x);
  for (let y = 0; y < h; y++) push(y * w), push(y * w + w - 1);
  while (stack.length) {
    const i = stack.pop()!;
    const x = i % w, y = (i - x) / w;
    if (x > 0) push(i - 1);
    if (x < w - 1) push(i + 1);
    if (y > 0) push(i - w);
    if (y < h - 1) push(i + w);
  }
  const data = new Uint8Array(w * h);
  for (let i = 0; i < data.length; i++) data[i] = outside[i] ? 0 : 1;
  return { width: w, height: h, data };
}

/** Only the connected pieces (four neighbours) of at least `min` pixels */
export function keepLarge(m: Mask, min: number): Mask {
  const { width: w, height: h } = m;
  const seen = new Uint8Array(w * h);
  const data = new Uint8Array(w * h);
  for (let start = 0; start < w * h; start++) {
    if (!m.data[start] || seen[start]) continue;
    const piece: number[] = [start];
    seen[start] = 1;
    for (let k = 0; k < piece.length; k++) {
      const i = piece[k];
      const x = i % w, y = (i - x) / w;
      for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < h - 1 ? i + w : -1]) {
        if (j >= 0 && m.data[j] && !seen[j]) {
          seen[j] = 1;
          piece.push(j);
        }
      }
    }
    if (piece.length >= min) for (const i of piece) data[i] = 1;
  }
  return { width: w, height: h, data };
}

/** A separable Gaussian blur of a 0–1 field */
export function blur(field: Float32Array, w: number, h: number, sigma: number): Float32Array {
  const r = Math.max(1, Math.ceil(sigma * 3));
  const k = Array.from({ length: 2 * r + 1 }, (_, i) => Math.exp(-((i - r) ** 2) / (2 * sigma * sigma)));
  const sum = k.reduce((a, b) => a + b, 0);
  const kn = k.map(v => v / sum);
  const tmp = new Float32Array(w * h);
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let v = 0;
    for (let i = -r; i <= r; i++) v += field[y * w + Math.min(w - 1, Math.max(0, x + i))] * kn[i + r];
    tmp[y * w + x] = v;
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let v = 0;
    for (let i = -r; i <= r; i++) v += tmp[Math.min(h - 1, Math.max(0, y + i)) * w + x] * kn[i + r];
    out[y * w + x] = v;
  }
  return out;
}

/** Hue (degrees), saturation and value (0–1) of one pixel */
export function hsvAt(img: Rgba, i: number): [number, number, number] {
  const r = img.data[i * 4] / 255, g = img.data[i * 4 + 1] / 255, b = img.data[i * 4 + 2] / 255;
  const high = Math.max(r, g, b), low = Math.min(r, g, b);
  const delta = Math.max(high - low, 1e-6);
  const hue = high === r ? (g - b) / delta : high === g ? (b - r) / delta + 2 : (r - g) / delta + 4;
  return [(((hue * 60) % 360) + 360) % 360, (high - low) / Math.max(high, 1e-6), high];
}

export type Band = { hue: [number, number]; saturation: [number, number]; value: [number, number] };

/** Pixels whose colour is in the band (and visible) */
export function bandMask(img: Rgba, band: Band, alpha = 127): Mask {
  const m = emptyMask(img.width, img.height);
  for (let i = 0; i < m.data.length; i++) {
    if (img.data[i * 4 + 3] <= alpha) continue;
    const [h, s, v] = hsvAt(img, i);
    // a hue band may wrap round 0 (e.g. [340, 20])
    const inHue = band.hue[0] <= band.hue[1] ? h >= band.hue[0] && h <= band.hue[1] : h >= band.hue[0] || h <= band.hue[1];
    if (inHue && s >= band.saturation[0] && s <= band.saturation[1] + 1e-6 && v >= band.value[0] && v <= band.value[1] + 1e-6) m.data[i] = 1;
  }
  return m;
}

/** A move from an image's pivot to a point on another, scaled and turned (degrees, clockwise on screen) */
export type Placement = { from: { x: number; y: number }; to: { x: number; y: number }; scale: number; rotation: number; flip?: boolean };

/** Where a point of the source lands */
export function placePoint(p: Placement, x: number, y: number): { x: number; y: number } {
  const c = Math.cos((p.rotation * Math.PI) / 180), s = Math.sin((p.rotation * Math.PI) / 180);
  const dx = (p.flip ? -(x - p.from.x) : x - p.from.x) * p.scale, dy = (y - p.from.y) * p.scale;
  return { x: p.to.x + dx * c - dy * s, y: p.to.y + dx * s + dy * c };
}

/**
 * Draw `src` onto `dst` (source-over, bilinear, straight alpha) at a placement. `keep`
 * (source px) limits what's drawn; returns how many target pixels got anything.
 */
export function drawPlaced(dst: Rgba, src: Rgba, p: Placement, keep?: (x: number, y: number) => number): number {
  const c = Math.cos((p.rotation * Math.PI) / 180), s = Math.sin((p.rotation * Math.PI) / 180);
  const corners = [[0, 0], [src.width, 0], [0, src.height], [src.width, src.height]].map(([x, y]) => placePoint(p, x, y));
  const x0 = Math.max(0, Math.floor(Math.min(...corners.map(q => q.x)))), x1 = Math.min(dst.width, Math.ceil(Math.max(...corners.map(q => q.x))));
  const y0 = Math.max(0, Math.floor(Math.min(...corners.map(q => q.y)))), y1 = Math.min(dst.height, Math.ceil(Math.max(...corners.map(q => q.y))));
  let drawn = 0;
  for (let ty = y0; ty < y1; ty++) {
    for (let tx = x0; tx < x1; tx++) {
      // back into the source
      const dx = tx + 0.5 - p.to.x, dy = ty + 0.5 - p.to.y;
      let sx = (dx * c + dy * s) / p.scale;
      const sy = (-dx * s + dy * c) / p.scale + p.from.y - 0.5;
      sx = (p.flip ? -sx : sx) + p.from.x - 0.5;
      const px = sample(src, sx, sy);
      if (!px) continue;
      let a = px[3] / 255;
      if (keep) a *= keep(Math.round(sx), Math.round(sy));
      if (a <= 0.002) continue;
      const i = (ty * dst.width + tx) * 4;
      const b = (dst.data[i + 3] / 255) * (1 - a);
      const out = a + b;
      for (let k = 0; k < 3; k++) dst.data[i + k] = Math.round((px[k] * a + dst.data[i + k] * b) / out);
      dst.data[i + 3] = Math.round(out * 255);
      drawn++;
    }
  }
  return drawn;
}

/** Bilinear, premultiplied, at a continuous pixel position (pixel centres at integers); undefined outside */
function sample(img: Rgba, x: number, y: number): [number, number, number, number] | undefined {
  if (x < -0.5 || y < -0.5 || x > img.width - 0.5 || y > img.height - 0.5) return undefined;
  const xa = Math.max(0, Math.min(img.width - 1, Math.floor(x))), ya = Math.max(0, Math.min(img.height - 1, Math.floor(y)));
  const xb = Math.min(img.width - 1, xa + 1), yb = Math.min(img.height - 1, ya + 1);
  const fx = Math.max(0, Math.min(1, x - xa)), fy = Math.max(0, Math.min(1, y - ya));
  let r = 0, g = 0, b = 0, a = 0;
  for (const [xx, yy, wgt] of [[xa, ya, (1 - fx) * (1 - fy)], [xb, ya, fx * (1 - fy)], [xa, yb, (1 - fx) * fy], [xb, yb, fx * fy]] as const) {
    const i = (yy * img.width + xx) * 4;
    const al = (img.data[i + 3] / 255) * wgt;
    r += img.data[i] * al;
    g += img.data[i + 1] * al;
    b += img.data[i + 2] * al;
    a += al;
  }
  if (a < 1e-4) return undefined;
  return [r / a, g / a, b / a, a * 255];
}

/** A mask moved like an image: where its in pixels land (nearest) */
export function placeMask(m: Mask, p: Placement, width: number, height: number): Mask {
  const src = blank(m.width, m.height);
  for (let i = 0; i < m.data.length; i++) if (m.data[i]) src.data[i * 4 + 3] = 255;
  const dst = blank(width, height);
  drawPlaced(dst, src, p);
  return maskOf(dst);
}

// -----------------------------------------------------------------------------
// The head: where it is in a still, and finding it again in a frame
// -----------------------------------------------------------------------------

/**
 * A still's head: everything above the narrowest row of the neck, which is
 * looked for between a quarter and half of the way down the figure (people.py's
 * head_mask). The neck point is that row's middle.
 */
export function headOf(img: Rgba): { mask: Mask; neckY: number; neckX: number } | undefined {
  const solid = maskOf(img, 127);
  const { width: w, height: h } = solid;
  const widths = new Array(h).fill(0);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) widths[y] += solid.data[y * w + x];
  const rows = widths.map((n, y) => (n ? y : -1)).filter(y => y >= 0);
  if (!rows.length) return undefined;
  const top = rows[0], bottom = rows.at(-1)!;
  const span = bottom - top;
  const low = top + Math.floor(span * 0.25), high = top + Math.floor(span * 0.5);
  let neck = low;
  for (let y = low; y < high; y++) if (widths[y] < widths[neck]) neck = y;
  const mask = emptyMask(w, h);
  for (let i = 0; i < neck * w; i++) mask.data[i] = solid.data[i];
  // the neck's middle, on the row just above it
  let x0 = -1, x1 = -1;
  for (let x = 0; x < w; x++) if (solid.data[(neck - 1) * w + x]) (x0 < 0 && (x0 = x), (x1 = x));
  return { mask, neckY: neck, neckX: x0 < 0 ? w / 2 : (x0 + x1 + 1) / 2 };
}

/** Colour over mid grey, for matching: the same in any frame whatever its background */
function flat(img: Rgba): Float32Array {
  const out = new Float32Array(img.width * img.height * 3);
  for (let i = 0; i < img.width * img.height; i++) {
    const a = img.data[i * 4 + 3] / 255;
    for (let k = 0; k < 3; k++) out[i * 3 + k] = (img.data[i * 4 + k] / 255) * a + 0.5 * (1 - a);
  }
  return out;
}

export type HeadTemplate = { width: number; height: number; rgb: Float32Array; weight: Float32Array; neck: { x: number; y: number } };

/**
 * A still's head to look for: its pixels and a ring of what's round it above the
 * neck (so a smaller head can't hide inside a bigger one), cropped.
 */
export function headTemplate(still: Rgba, head: NonNullable<ReturnType<typeof headOf>>, ring = 6): HeadTemplate {
  const grown = dilate(head.mask, ring);
  for (let i = head.neckY * still.width; i < grown.data.length; i++) grown.data[i] = 0;
  let x0 = still.width, y0 = still.height, x1 = -1, y1 = -1;
  for (let y = 0; y < still.height; y++) for (let x = 0; x < still.width; x++) {
    if (!grown.data[y * still.width + x]) continue;
    x0 = Math.min(x0, x), y0 = Math.min(y0, y), x1 = Math.max(x1, x), y1 = Math.max(y1, y);
  }
  const w = x1 - x0 + 1, h = y1 - y0 + 1;
  const all = flat(still);
  const rgb = new Float32Array(w * h * 3), weight = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const j = (y + y0) * still.width + x + x0;
    weight[y * w + x] = grown.data[j];
    for (let k = 0; k < 3; k++) rgb[(y * w + x) * 3 + k] = all[j * 3 + k];
  }
  return { width: w, height: h, rgb, weight, neck: { x: head.neckX - x0, y: head.neckY - y0 } };
}

/** The template at another size (bilinear) */
function scaled(t: HeadTemplate, s: number): HeadTemplate {
  const w = Math.max(2, Math.round(t.width * s)), h = Math.max(2, Math.round(t.height * s));
  const rgb = new Float32Array(w * h * 3), weight = new Float32Array(w * h);
  const sx = t.width / w, sy = t.height / h;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const fx = Math.min(t.width - 1, Math.max(0, (x + 0.5) * sx - 0.5)), fy = Math.min(t.height - 1, Math.max(0, (y + 0.5) * sy - 0.5));
    const xa = Math.floor(fx), ya = Math.floor(fy), xb = Math.min(t.width - 1, xa + 1), yb = Math.min(t.height - 1, ya + 1);
    const ax = fx - xa, ay = fy - ya;
    const at = (xx: number, yy: number, wgt: number) => {
      const i = yy * t.width + xx;
      weight[y * w + x] += t.weight[i] * wgt;
      for (let k = 0; k < 3; k++) rgb[(y * w + x) * 3 + k] += t.rgb[i * 3 + k] * wgt;
    };
    at(xa, ya, (1 - ax) * (1 - ay));
    at(xb, ya, ax * (1 - ay));
    at(xa, yb, (1 - ax) * ay);
    at(xb, yb, ax * ay);
  }
  return { width: w, height: h, rgb, weight, neck: { x: t.neck.x * (w / t.width), y: t.neck.y * (h / t.height) } };
}

/** The template turned about its neck (degrees, clockwise on screen), bilinear, on a canvas big enough to hold it */
function rotated(t: HeadTemplate, deg: number): HeadTemplate {
  if (!deg) return t;
  const r = (deg * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r);
  const pad = Math.ceil(Math.hypot(t.width, t.height) / 2);
  const w = t.width + 2 * pad, h = t.height + 2 * pad;
  const rgb = new Float32Array(w * h * 3), weight = new Float32Array(w * h);
  const neck = { x: t.neck.x + pad, y: t.neck.y + pad };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    // back into the unturned template
    const dx = x + 0.5 - neck.x, dy = y + 0.5 - neck.y;
    const fx = dx * c + dy * s + t.neck.x - 0.5, fy = -dx * s + dy * c + t.neck.y - 0.5;
    if (fx < 0 || fy < 0 || fx > t.width - 1 || fy > t.height - 1) continue;
    const xa = Math.floor(fx), ya = Math.floor(fy), xb = Math.min(t.width - 1, xa + 1), yb = Math.min(t.height - 1, ya + 1);
    const ax = fx - xa, ay = fy - ya;
    for (const [xx, yy, wgt] of [[xa, ya, (1 - ax) * (1 - ay)], [xb, ya, ax * (1 - ay)], [xa, yb, (1 - ax) * ay], [xb, yb, ax * ay]] as const) {
      const i = yy * t.width + xx;
      weight[y * w + x] += t.weight[i] * wgt;
      for (let k = 0; k < 3; k++) rgb[(y * w + x) * 3 + k] += t.rgb[i * 3 + k] * wgt;
    }
  }
  return { width: w, height: h, rgb, weight, neck };
}

/** Mean squared colour difference under the template's weight, with its neck at (nx, ny) */
function costAt(frame: Float32Array, fw: number, fh: number, t: HeadTemplate, nx: number, ny: number): number {
  const left = Math.round(nx - t.neck.x), top = Math.round(ny - t.neck.y);
  let sum = 0, weights = 0;
  for (let y = 0; y < t.height; y++) {
    const fy = top + y;
    for (let x = 0; x < t.width; x++) {
      const wgt = t.weight[y * t.width + x];
      if (!wgt) continue;
      const fx = left + x;
      weights += wgt;
      // outside the frame counts as the grey background
      for (let k = 0; k < 3; k++) {
        const f = fx < 0 || fy < 0 || fx >= fw || fy >= fh ? 0.5 : frame[(fy * fw + fx) * 3 + k];
        const d = f - t.rgb[(y * t.width + x) * 3 + k];
        sum += wgt * d * d;
      }
    }
  }
  return weights ? sum / weights : Infinity;
}

export type HeadMatch = { x: number; y: number; scale: number; cost: number; rotation: number };

/**
 * Where the head is in a frame: its neck point and its size against the
 * template's. Around a seed (from the rig): a few px and ±8%, widened while the
 * best is at the edge of the scales. With no seed: the top half of the figure, at
 * 0.62–1.12 (people.py's HeadFinder.find), coarse then fine.
 */
export function findHead(frameImg: Rgba, t: HeadTemplate, seed?: { x: number; y: number; scale: number; rotation?: number }, opts: { radius?: number } = {}): HeadMatch | undefined {
  const fw = frameImg.width, fh = frameImg.height;
  const frame = flat(frameImg);
  const cache = new Map<number, HeadTemplate>();
  const at = (s: number) => {
    const key = Math.round(s * 1000);
    if (!cache.has(key)) cache.set(key, scaled(t, s));
    return cache.get(key)!;
  };
  let best: HeadMatch | undefined;
  const tryAt = (s: number, x: number, y: number) => {
    const c = costAt(frame, fw, fh, at(s), x, y);
    if (!best || c < best.cost) best = { x, y, scale: s, cost: c, rotation: 0 };
  };
  if (seed) {
    const r = opts.radius ?? 6;
    let lo = seed.scale * 0.92, hi = seed.scale * 1.08;
    for (let round = 0; round < 4; round++) {
      for (let s = lo; s <= hi + 1e-9; s += 0.02) for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) tryAt(s, Math.round(seed.x) + dx, Math.round(seed.y) + dy);
      // the best at an edge of the scales tried: look further that way (Ludo's heads drift 0.77–0.96)
      if (best!.scale <= lo + 0.011 && lo > 0.55) [lo, hi] = [lo * 0.92, lo - 0.02];
      else if (best!.scale >= hi - 0.011 && hi < 1.3) [lo, hi] = [hi + 0.02, hi * 1.08];
      else break;
    }
  } else {
    const solid = maskOf(frameImg, 127);
    let top = fh, bottom = -1, left = fw, right = -1;
    for (let y = 0; y < fh; y++) for (let x = 0; x < fw; x++) if (solid.data[y * fw + x]) (top = Math.min(top, y), (bottom = Math.max(bottom, y)), (left = Math.min(left, x)), (right = Math.max(right, x)));
    if (bottom < 0) return undefined;
    const yMax = top + Math.round((bottom - top) * 0.5);
    for (let s = 0.62; s <= 1.12 + 1e-9; s += 0.04) {
      const tt = at(s);
      for (let y = top + Math.round(tt.neck.y * 0.6); y <= yMax; y += 2) for (let x = left; x <= right; x += 2) tryAt(s, x, y);
    }
    if (!best) return undefined;
    const coarse: HeadMatch = best;
    for (let s = coarse.scale - 0.03; s <= coarse.scale + 0.03 + 1e-9; s += 0.01) for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) tryAt(s, coarse.x + dx, coarse.y + dy);
  }
  // the tilt: the rig's (when it gave one), half of it, or none, whichever matches best near the place found
  if (best && seed?.rotation) {
    const upright: HeadMatch = best;
    for (const deg of [seed.rotation / 2, seed.rotation]) {
      for (let s = upright.scale - 0.02; s <= upright.scale + 0.02 + 1e-9; s += 0.02) {
        const tt = rotated(at(s), deg);
        for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
          const c = costAt(frame, fw, fh, tt, upright.x + dx, upright.y + dy);
          if (c < best!.cost) best = { x: upright.x + dx, y: upright.y + dy, scale: s, cost: c, rotation: deg };
        }
      }
    }
  }
  return best && { ...best, scale: Math.round(best.scale * 1000) / 1000, cost: Math.round(best.cost * 1e5) / 1e5, rotation: Math.round(best.rotation * 10) / 10 };
}
