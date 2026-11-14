import sharp from 'sharp';
import { blank, decode, encode, type Rgba } from './raw.js';
import type { Annotation } from '../core/schema.js';

/**
 * Pictures of what the user marked on a frame, for task_get: Claude sees the
 * annotations numbered to match their notes, the mask over its frame, and
 * the paint-over beside and over it. Small frames are enlarged so a 2 px pin
 * on a 32 px sprite is still visible.
 */

const DEFAULT_COLOUR = '#ff3b30';
const MASK_TINT: [number, number, number] = [255, 45, 111];

function escapeXml(s: string) {
  return s.replace(/[<>&'"]/g, ch => `&#${ch.charCodeAt(0)};`);
}

/** Scale that brings the longer side to about `target` px (integer, so pixels stay square) */
function scaleFor(w: number, h: number, target = 512): number {
  return Math.max(1, Math.min(16, Math.floor(target / Math.max(w, h))));
}

/** The frame scaled by k over a checkerboard, as PNG */
async function onChecker(img: Rgba, k: number, smooth: boolean): Promise<{ png: Buffer; width: number; height: number }> {
  const width = img.width * k;
  const height = img.height * k;
  const bg = blank(width, height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const v = (Math.floor(x / 8) + Math.floor(y / 8)) % 2 ? 205 : 235;
      const i = (y * width + x) * 4;
      bg.data[i] = bg.data[i + 1] = bg.data[i + 2] = v;
      bg.data[i + 3] = 255;
    }
  }
  const scaled = await sharp(img.data, { raw: { width: img.width, height: img.height, channels: 4 } })
    .resize(width, height, { kernel: smooth ? 'lanczos3' : 'nearest' })
    .png()
    .toBuffer();
  const png = await sharp(await encode(bg)).composite([{ input: scaled }]).png().toBuffer();
  return { png, width, height };
}

/** A numbered badge: white-edged circle with the annotation's number */
function badge(x: number, y: number, n: number, colour: string): string {
  return (
    `<circle cx="${x}" cy="${y}" r="10" fill="${colour}" stroke="#fff" stroke-width="2"/>` +
    `<text x="${x}" y="${y + 4}" text-anchor="middle" font-family="sans-serif" font-size="12" font-weight="bold" fill="#fff">${n}</text>`
  );
}

/**
 * One frame with its annotations drawn on: boxes, pins and strokes (with an
 * arrowhead when asked), each with its number. Positions are in the frame's pixels.
 */
export async function drawAnnotations(png: Buffer, annotations: Annotation[], opts: { smooth?: boolean; title?: string } = {}): Promise<Buffer> {
  const img = await decode(png);
  const k = scaleFor(img.width, img.height);
  const base = await onChecker(img, k, !!opts.smooth);
  const at = (v: number) => (v + 0.5) * k;
  let body = '';
  for (const a of annotations) {
    const c = a.colour ?? DEFAULT_COLOUR;
    if (a.type === 'box') {
      body += `<rect x="${a.rect.x * k}" y="${a.rect.y * k}" width="${a.rect.width * k}" height="${a.rect.height * k}" fill="none" stroke="${c}" stroke-width="3"/>`;
      body += badge(a.rect.x * k, a.rect.y * k, a.id, c);
    } else if (a.type === 'pin') {
      body += `<circle cx="${at(a.x)}" cy="${at(a.y)}" r="${Math.max(4, k)}" fill="none" stroke="${c}" stroke-width="3"/>`;
      body += `<circle cx="${at(a.x)}" cy="${at(a.y)}" r="2" fill="${c}"/>`;
      body += badge(at(a.x) + 14, at(a.y) - 14, a.id, c);
    } else {
      const pts = a.points.map(([x, y]) => `${at(x)},${at(y)}`).join(' ');
      body += `<polyline points="${pts}" fill="none" stroke="${c}" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>`;
      if (a.arrow) {
        const [x1, y1] = a.points[a.points.length - 2];
        const [x2, y2] = a.points[a.points.length - 1];
        const ang = Math.atan2(y2 - y1, x2 - x1);
        const tip = [at(x2), at(y2)];
        const wing = (d: number) => `${tip[0] - 14 * Math.cos(ang + d)},${tip[1] - 14 * Math.sin(ang + d)}`;
        body += `<polygon points="${tip.join(',')} ${wing(0.45)} ${wing(-0.45)}" fill="${c}"/>`;
      }
      body += badge(at(a.points[0][0]), at(a.points[0][1]), a.id, c);
    }
  }
  const titleH = opts.title ? 24 : 0;
  const width = Math.max(base.width, 200);
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${base.height + titleH}">` +
    (opts.title ? `<text x="4" y="17" font-family="sans-serif" font-size="14" fill="#222">${escapeXml(opts.title)}</text>` : '') +
    `<g transform="translate(0 ${titleH})">${body}</g></svg>`;
  return sharp({ create: { width, height: base.height + titleH, channels: 4, background: { r: 255, g: 255, b: 255, alpha: 1 } } })
    .composite([{ input: base.png, left: 0, top: titleH }, { input: Buffer.from(svg), left: 0, top: 0 }])
    .png()
    .toBuffer();
}

/** Bring an image to the frame's size, so marks made on it line up */
async function toSize(img: Rgba, w: number, h: number): Promise<Rgba> {
  if (img.width === w && img.height === h) return img;
  return decode(await sharp(await encode(img)).resize(w, h, { kernel: 'nearest', fit: 'fill' }).png().toBuffer());
}

/** The mask (white = may change) tinted over its frame */
export async function maskOverFrame(frame: Buffer, mask: Buffer, opts: { smooth?: boolean } = {}): Promise<Buffer> {
  const f = await decode(frame);
  const m = await toSize(await decode(mask), f.width, f.height);
  const k = scaleFor(f.width, f.height);
  const base = await decode((await onChecker(f, k, !!opts.smooth)).png);
  for (let y = 0; y < base.height; y++) {
    for (let x = 0; x < base.width; x++) {
      const mi = (Math.floor(y / k) * m.width + Math.floor(x / k)) * 4;
      const on = m.data[mi + 3] > 127 && (m.data[mi] + m.data[mi + 1] + m.data[mi + 2]) / 3 > 127;
      if (!on) continue;
      const i = (y * base.width + x) * 4;
      for (let c = 0; c < 3; c++) base.data[i + c] = Math.round(base.data[i + c] * 0.45 + MASK_TINT[c] * 0.55);
    }
  }
  return encode(base);
}

/** The paint-over on its own and composited over its frame, side by side */
export async function paintoverSheet(frame: Buffer, paint: Buffer, opts: { smooth?: boolean } = {}): Promise<Buffer> {
  const f = await decode(frame);
  const p = await toSize(await decode(paint), f.width, f.height);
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
  const k = scaleFor(f.width * 2, f.height);
  const left = await onChecker(p, k, !!opts.smooth);
  const right = await onChecker(over, k, !!opts.smooth);
  const gap = 12;
  return sharp({ create: { width: left.width * 2 + gap, height: left.height, channels: 4, background: { r: 255, g: 255, b: 255, alpha: 1 } } })
    .composite([{ input: left.png, left: 0, top: 0 }, { input: right.png, left: left.width + gap, top: 0 }])
    .png()
    .toBuffer();
}
