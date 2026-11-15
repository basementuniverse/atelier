import { blank, decode, encode, type Rgba } from './raw.js';

/**
 * Masks and paint-overs, the two pictures a person paints on a raw frame for
 * edit_image: a mask is an opaque black/white PNG (white = may change), a
 * paint-over is rough RGBA paint the size of the frame, to be redrawn cleanly.
 */

const isOn = (d: Buffer, i: number) => d[i + 3] > 127 && (d[i] + d[i + 1] + d[i + 2]) / 3 > 40;

/** A painted mask as an opaque black/white PNG (white = change), with the share of the frame it covers */
export async function normaliseMask(png: Buffer, size: { width: number; height: number }): Promise<{ png: Buffer; coverage: number }> {
  const img = await decode(png);
  if (img.width !== size.width || img.height !== size.height) {
    throw new Error(`The mask is ${img.width}×${img.height}; the frame is ${size.width}×${size.height}`);
  }
  const out = blank(img.width, img.height);
  let painted = 0;
  for (let i = 0; i < img.data.length; i += 4) {
    const on = isOn(img.data, i);
    if (on) painted++;
    out.data.fill(on ? 255 : 0, i, i + 3);
    out.data[i + 3] = 255;
  }
  return { png: await encode(out), coverage: painted / (img.width * img.height) };
}

/** A paint-over checked against its frame's size, with the share of the frame it covers */
export async function checkPaintover(png: Buffer, size: { width: number; height: number }): Promise<{ png: Buffer; coverage: number }> {
  const img = await decode(png);
  if (img.width !== size.width || img.height !== size.height) {
    throw new Error(`The paint-over is ${img.width}×${img.height}; the frame is ${size.width}×${size.height}`);
  }
  let painted = 0;
  for (let i = 3; i < img.data.length; i += 4) if (img.data[i] > 0) painted++;
  return { png: await encode(img), coverage: painted / (img.width * img.height) };
}

/** Which pixels are on: a mask's white ones, or a paint-over's painted ones */
function bits(img: Rgba, kind: 'mask' | 'paint'): Uint8Array {
  const out = new Uint8Array(img.width * img.height);
  for (let p = 0, i = 0; p < out.length; p++, i += 4) out[p] = kind === 'mask' ? Number(isOn(img.data, i)) : Number(img.data[i + 3] > 8);
  return out;
}

/** Grow the on pixels by `px` (a round brush), so a redraw can blend into what's around it */
function dilate(on: Uint8Array, width: number, height: number, px: number): Uint8Array {
  if (px <= 0) return on;
  const out = new Uint8Array(on.length);
  const r2 = px * px;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!on[y * width + x]) continue;
      for (let dy = -px; dy <= px; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= height) continue;
        for (let dx = -px; dx <= px; dx++) {
          const nx = x + dx;
          if (nx < 0 || nx >= width || dx * dx + dy * dy > r2) continue;
          out[ny * width + nx] = 1;
        }
      }
    }
  }
  return out;
}

/** A default for how far a paint-over's mask grows: about 3% of the frame's longer side, at least 2 px */
export function defaultGrow(size: { width: number; height: number }): number {
  return Math.max(2, Math.round(Math.max(size.width, size.height) * 0.03));
}

/**
 * What edit_image sends for a paint-over: the frame with the paint laid over
 * it, and a mask of the painted area grown by `grow` px (joined with the
 * given mask, if any), so the provider redraws the paint and its edges only.
 */
export async function paintoverEdit(
  frame: Buffer,
  paint: Buffer,
  opts: { grow?: number; mask?: Buffer } = {}
): Promise<{ image: Buffer; mask: Buffer; coverage: number; grow: number }> {
  const f = await decode(frame);
  const p = await decode(paint);
  if (p.width !== f.width || p.height !== f.height) throw new Error(`The paint-over is ${p.width}×${p.height}; the frame is ${f.width}×${f.height}`);
  const over = blank(f.width, f.height);
  f.data.copy(over.data);
  for (let i = 0; i < p.data.length; i += 4) {
    const a = p.data[i + 3] / 255;
    if (!a) continue;
    const ba = over.data[i + 3] / 255;
    const oa = a + ba * (1 - a);
    for (let c = 0; c < 3; c++) over.data[i + c] = Math.round((p.data[i + c] * a + over.data[i + c] * ba * (1 - a)) / oa);
    over.data[i + 3] = Math.round(oa * 255);
  }
  const grow = opts.grow ?? defaultGrow(f);
  let on = dilate(bits(p, 'paint'), f.width, f.height, grow);
  if (opts.mask) {
    const m = await decode(opts.mask);
    if (m.width !== f.width || m.height !== f.height) throw new Error(`The mask is ${m.width}×${m.height}; the frame is ${f.width}×${f.height}`);
    const given = bits(m, 'mask');
    on = on.map((v, i) => v | given[i]);
  }
  if (!on.some(Boolean)) throw new Error('The paint-over is empty: nothing is painted on it');
  const mask = blank(f.width, f.height);
  let count = 0;
  for (let p = 0; p < on.length; p++) {
    if (on[p]) count++;
    mask.data.fill(on[p] ? 255 : 0, p * 4, p * 4 + 3);
    mask.data[p * 4 + 3] = 255;
  }
  return { image: await encode(over), mask: await encode(mask), coverage: count / on.length, grow };
}
