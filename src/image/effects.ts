import type { Effect } from '../core/schema.js';
import { blank, type Rgba } from './raw.js';
import { parseHex, type RGB } from './palette.js';

/** Colours on effects are validated as #rrggbb by the schema */
const rgb = (hex: string): RGB => parseHex(hex) ?? [0, 0, 0];

/**
 * Deterministic frame effects. Every function returns a new image the same
 * size as its input. Pixel art (`pixel: true`) stays hard-edged: outlines use
 * thresholded alpha, and partial opacity is drawn as a checkerboard of opaque
 * pixels instead of semi-transparent ones (QA flags soft alpha). A finer
 * ordered dither would leave gaps that split a shadow into separate islands,
 * which QA reports as strays; a checkerboard stays 8-connected.
 */

export type EffectContext = {
  pixel: boolean;
  pivot: { x: number; y: number };
  baselineY: number;
  /** drop_shadow { shape: 'model' }: the model's shadow for this frame, at the canvas size (its alpha is the shadow) */
  shadow?: Rgba;
};

export type EffectOutput = {
  img: Rgba;
  /** visible pixels the effect wanted to draw outside the canvas */
  clipped: number;
};

/** Alpha for a pixel drawn at `opacity`. Pixel art: solid from 0.75, a checkerboard from 0.25, nothing below */
function coverAlpha(opacity: number, x: number, y: number, pixel: boolean): number {
  if (!pixel) return Math.round(opacity * 255);
  if (opacity >= 0.75) return 255;
  return opacity >= 0.25 && ((x + y) & 1) === 0 ? 255 : 0;
}

/** `top` over `bottom` (both straight alpha) */
export function over(top: Rgba, bottom: Rgba): Rgba {
  const out = blank(top.width, top.height);
  for (let i = 0; i < top.data.length; i += 4) {
    const a = top.data[i + 3] / 255;
    const b = bottom.data[i + 3] / 255;
    const oa = a + b * (1 - a);
    if (oa === 0) continue;
    for (let c = 0; c < 3; c++) out.data[i + c] = Math.round((top.data[i + c] * a + bottom.data[i + c] * b * (1 - a)) / oa);
    out.data[i + 3] = Math.round(oa * 255);
  }
  return out;
}

// -----------------------------------------------------------------------------
// Outline
// -----------------------------------------------------------------------------

export function outline(img: Rgba, e: Extract<Effect, { type: 'outline' }>, ctx: EffectContext): EffectOutput {
  const { width: w, height: h, data } = img;
  const [r, g, b] = rgb(e.colour);
  const threshold = ctx.pixel ? 127 : 0;
  const solid = (x: number, y: number) => x >= 0 && y >= 0 && x < w && y < h && data[(y * w + x) * 4 + 3] > threshold;
  const offsets: [number, number][] = [];
  for (let dy = -e.width; dy <= e.width; dy++) {
    for (let dx = -e.width; dx <= e.width; dx++) {
      if (!dx && !dy) continue;
      // corners: a square brush; without: a diamond (no diagonal-only pixels at width 1)
      if (e.corners ? Math.max(Math.abs(dx), Math.abs(dy)) <= e.width : Math.abs(dx) + Math.abs(dy) <= e.width) offsets.push([dx, dy]);
    }
  }
  const out = blank(w, h);
  img.data.copy(out.data);
  let clipped = 0;

  if (e.inner) {
    // edge pixels of the sprite (a neighbour within `width` is empty) take the colour
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (!solid(x, y)) continue;
        if (!offsets.some(([dx, dy]) => !solid(x + dx, y + dy))) continue;
        const i = (y * w + x) * 4;
        out.data[i] = r;
        out.data[i + 1] = g;
        out.data[i + 2] = b;
      }
    }
    return { img: out, clipped: 0 };
  }

  // outer: the dilated alpha, drawn under the sprite
  const ring = blank(w, h);
  for (let y = -e.width; y < h + e.width; y++) {
    for (let x = -e.width; x < w + e.width; x++) {
      if (solid(x, y)) continue;
      let a = 0;
      for (const [dx, dy] of offsets) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        a = Math.max(a, data[(ny * w + nx) * 4 + 3]);
      }
      if (ctx.pixel ? a <= 127 : a === 0) continue;
      if (x < 0 || y < 0 || x >= w || y >= h) {
        clipped++;
        continue;
      }
      const i = (y * w + x) * 4;
      ring.data[i] = r;
      ring.data[i + 1] = g;
      ring.data[i + 2] = b;
      ring.data[i + 3] = ctx.pixel ? 255 : a;
    }
  }
  return { img: over(out, ring), clipped };
}

// -----------------------------------------------------------------------------
// Drop shadow
// -----------------------------------------------------------------------------

export function dropShadow(img: Rgba, e: Extract<Effect, { type: 'drop_shadow' }>, ctx: EffectContext): EffectOutput {
  const { width: w, height: h } = img;
  const [r, g, b] = rgb(e.colour);
  const shadow = blank(w, h);
  let clipped = 0;
  const put = (x: number, y: number, cover: number) => {
    const a = coverAlpha(e.opacity * cover, x, y, ctx.pixel);
    if (!a) return;
    if (x < 0 || y < 0 || x >= w || y >= h) {
      clipped++;
      return;
    }
    const i = (y * w + x) * 4;
    shadow.data[i] = r;
    shadow.data[i + 1] = g;
    shadow.data[i + 2] = b;
    shadow.data[i + 3] = Math.max(shadow.data[i + 3], a);
  };

  if (e.shape === 'model') {
    // the shadow rendered with the frame, where it falls (nothing when the frame has none)
    const s = ctx.shadow;
    if (s) {
      for (let y = 0; y < Math.min(h, s.height); y++) {
        for (let x = 0; x < Math.min(w, s.width); x++) {
          const a = s.data[(y * s.width + x) * 4 + 3];
          if (a) put(x + Math.round(e.offset.x), y + Math.round(e.offset.y), a / 255);
        }
      }
    }
  } else if (e.shape === 'offset') {
    const { x: ox, y: oy } = e.offset;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const a = img.data[(y * w + x) * 4 + 3];
        if (a > (ctx.pixel ? 127 : 0)) put(x + Math.round(ox), y + Math.round(oy), ctx.pixel ? 1 : a / 255);
      }
    }
  } else {
    const ew = e.width ?? Math.max(2, Math.round(w / 2));
    const eh = e.height ?? Math.max(1, Math.round(ew / 3));
    // centred on the pivot column, its middle row on the baseline
    const cx = ctx.pivot.x + 0.5 + e.offset.x;
    const cy = ctx.baselineY + 0.5 + e.offset.y;
    const rx = ew / 2;
    const ry = eh / 2;
    const ss = ctx.pixel ? 1 : 4;
    for (let y = Math.floor(cy - ry) - 1; y <= Math.ceil(cy + ry); y++) {
      for (let x = Math.floor(cx - rx) - 1; x <= Math.ceil(cx + rx); x++) {
        let inside = 0;
        for (let sy = 0; sy < ss; sy++) {
          for (let sx = 0; sx < ss; sx++) {
            const px = x + (sx + 0.5) / ss;
            const py = y + (sy + 0.5) / ss;
            if (((px - cx) / rx) ** 2 + ((py - cy) / ry) ** 2 <= 1) inside++;
          }
        }
        if (inside) put(x, y, inside / (ss * ss));
      }
    }
  }
  return { img: over(img, shadow), clipped };
}

// -----------------------------------------------------------------------------
// Flash, silhouette
// -----------------------------------------------------------------------------

export function hitFlash(img: Rgba, e: Extract<Effect, { type: 'hit_flash' }>): EffectOutput {
  const c = rgb(e.colour);
  const out = blank(img.width, img.height);
  img.data.copy(out.data);
  for (let i = 0; i < out.data.length; i += 4) {
    if (!out.data[i + 3]) continue;
    for (let k = 0; k < 3; k++) out.data[i + k] = Math.round(out.data[i + k] + (c[k] - out.data[i + k]) * e.strength);
  }
  return { img: out, clipped: 0 };
}

export function silhouette(img: Rgba, e: Extract<Effect, { type: 'silhouette' }>, ctx: EffectContext): EffectOutput {
  const c = rgb(e.colour);
  const out = blank(img.width, img.height);
  for (let y = 0; y < img.height; y++) {
    for (let x = 0; x < img.width; x++) {
      const i = (y * img.width + x) * 4;
      const a = img.data[i + 3];
      if (!a) continue;
      out.data[i] = c[0];
      out.data[i + 1] = c[1];
      out.data[i + 2] = c[2];
      out.data[i + 3] = ctx.pixel ? (a > 127 ? coverAlpha(e.opacity, x, y, true) : 0) : Math.round(a * e.opacity);
    }
  }
  return { img: out, clipped: 0 };
}

// -----------------------------------------------------------------------------
// Palette swap
// -----------------------------------------------------------------------------

function rgbToHsl([r, g, b]: RGB): [number, number, number] {
  r /= 255;
  g /= 255;
  b /= 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, s, l];
}

function hslToRgb([h, s, l]: [number, number, number]): RGB {
  const k = (n: number) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1));
  return [Math.round(f(0) * 255), Math.round(f(8) * 255), Math.round(f(4) * 255)];
}

/** "redmean" weighted RGB distance, as palette.ts quantises with (0 … ~765) */
function distance(a: RGB, b: RGB): number {
  const rm = (a[0] + b[0]) / 2;
  const dr = a[0] - b[0];
  const dg = a[1] - b[1];
  const db = a[2] - b[2];
  return Math.sqrt((2 + rm / 256) * dr * dr + 4 * dg * dg + (2 + (255 - rm) / 256) * db * db) / 3;
}

export function paletteSwap(img: Rgba, e: Extract<Effect, { type: 'palette_swap' }>): EffectOutput & { changed: number } {
  const pairs = Object.entries(e.map).map(([from, to]) => [rgb(from), rgb(to)] as [RGB, RGB]);
  const shiftHsl = e.hue !== undefined || e.saturation !== undefined || e.lightness !== undefined;
  const out = blank(img.width, img.height);
  img.data.copy(out.data);
  const cache = new Map<number, RGB>();
  let changed = 0;
  for (let i = 0; i < out.data.length; i += 4) {
    if (!out.data[i + 3]) continue;
    const key = (out.data[i] << 16) | (out.data[i + 1] << 8) | out.data[i + 2];
    let next = cache.get(key);
    if (!next) {
      const px: RGB = [out.data[i], out.data[i + 1], out.data[i + 2]];
      next = px;
      let best = Infinity;
      for (const [from, to] of pairs) {
        const d = distance(px, from);
        if (d <= e.tolerance && d < best) {
          best = d;
          // keep the pixel's offset from the matched colour, so shading survives a tolerant match
          next = [0, 1, 2].map(k => Math.max(0, Math.min(255, to[k] + px[k] - from[k]))) as RGB;
        }
      }
      if (shiftHsl) {
        const [h, s, l] = rgbToHsl(next);
        next = hslToRgb([
          (((h + (e.hue ?? 0)) % 360) + 360) % 360,
          Math.max(0, Math.min(1, s * (e.saturation ?? 1))),
          Math.max(0, Math.min(1, l + (e.lightness ?? 0))),
        ]);
      }
      cache.set(key, next);
    }
    if (next[0] !== out.data[i] || next[1] !== out.data[i + 1] || next[2] !== out.data[i + 2]) changed++;
    out.data[i] = next[0];
    out.data[i + 1] = next[1];
    out.data[i + 2] = next[2];
  }
  return { img: out, clipped: 0, changed };
}

// -----------------------------------------------------------------------------
// Pipelines
// -----------------------------------------------------------------------------

/** Order effects run in, whatever order they were added: recolour, outline, flash/silhouette, shadow */
export const EFFECT_ORDER: Record<Effect['type'], number> = { palette_swap: 0, outline: 1, hit_flash: 2, silhouette: 2, drop_shadow: 3 };

export function applyEffect(img: Rgba, e: Effect, ctx: EffectContext): EffectOutput {
  switch (e.type) {
    case 'outline':
      return outline(img, e, ctx);
    case 'drop_shadow':
      return dropShadow(img, e, ctx);
    case 'hit_flash':
      return hitFlash(img, e);
    case 'silhouette':
      return silhouette(img, e, ctx);
    case 'palette_swap':
      return paletteSwap(img, e);
  }
}

/** Several effects in EFFECT_ORDER (stable for equal ranks) */
export function applyEffects(img: Rgba, effects: Effect[], ctx: EffectContext): EffectOutput {
  let cur = img;
  let clipped = 0;
  for (const e of [...effects].sort((a, b) => EFFECT_ORDER[a.type] - EFFECT_ORDER[b.type])) {
    const r = applyEffect(cur, e, ctx);
    cur = r.img;
    clipped += r.clipped;
  }
  return { img: cur, clipped };
}
