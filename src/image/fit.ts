import { alphaBBox, blank, blit, decode, encode, resize, type Rgba } from './raw.js';

export type FitOptions = {
  kernel: 'nearest' | 'lanczos3' | 'mitchell';
  /** Largest share of the canvas the content may fill (default 0.9) */
  fill?: number;
  /** Where the content's centre-x goes (default: canvas centre) */
  pivotX?: number;
  /** Row the content's lowest pixel lands on (default: canvas height - 1 - 5%) */
  baselineY?: number;
};

/**
 * Bring a provider image of any size onto a canvas of the size we asked for:
 * trim to the opaque content, scale it to fit (down, or up by whole steps for
 * nearest-neighbour), and stand it bottom-centre. Images already at the right
 * size are returned untouched, so pixel-exact provider output stays exact.
 */
export async function fitToCanvas(png: Buffer, size: { width: number; height: number }, opts: FitOptions): Promise<Buffer> {
  const img = await decode(png);
  if (img.width === size.width && img.height === size.height) return png;

  const box = alphaBBox(img);
  let content: Rgba = img;
  if (box) {
    const w = box.right - box.left + 1;
    const h = box.bottom - box.top + 1;
    content = blank(w, h);
    blit(img, content, -box.left, -box.top, 255);
  }

  const fill = opts.fill ?? 0.9;
  let scale = Math.min((size.width * fill) / content.width, (size.height * fill) / content.height);
  if (scale > 1 && opts.kernel === 'nearest') scale = Math.max(1, Math.floor(scale));
  const w = Math.max(1, Math.round(content.width * scale));
  const h = Math.max(1, Math.round(content.height * scale));
  const scaled = w === content.width && h === content.height ? content : await resize(content, w, h, opts.kernel);

  const out = blank(size.width, size.height);
  const pivotX = opts.pivotX ?? size.width / 2;
  const baselineY = opts.baselineY ?? size.height - 1 - Math.round(size.height * 0.05);
  blit(scaled, out, Math.round(pivotX - w / 2), baselineY + 1 - h, 0);
  return encode(out);
}
