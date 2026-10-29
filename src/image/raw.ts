import sharp from 'sharp';

/** A decoded RGBA image. */
export type Rgba = { width: number; height: number; data: Buffer };

export async function decode(input: Buffer | string): Promise<Rgba> {
  const { data, info } = await sharp(input)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { width: info.width, height: info.height, data };
}

export async function encode(img: Rgba): Promise<Buffer> {
  return sharp(img.data, {
    raw: { width: img.width, height: img.height, channels: 4 },
  })
    .png({ compressionLevel: 9 })
    .toBuffer();
}

export function blank(width: number, height: number): Rgba {
  return { width, height, data: Buffer.alloc(width * height * 4) };
}

export type BBox = { left: number; top: number; right: number; bottom: number };

/** Bounding box of pixels with alpha > threshold (inclusive edges), or null if empty */
export function alphaBBox(img: Rgba, threshold = 8): BBox | null {
  let left = img.width,
    top = img.height,
    right = -1,
    bottom = -1;
  for (let y = 0; y < img.height; y++) {
    for (let x = 0; x < img.width; x++) {
      if (img.data[(y * img.width + x) * 4 + 3] > threshold) {
        if (x < left) left = x;
        if (x > right) right = x;
        if (y < top) top = y;
        if (y > bottom) bottom = y;
      }
    }
  }
  return right < 0 ? null : { left, top, right, bottom };
}

/**
 * Copy src onto dst at (dx, dy), clipping at dst edges.
 * Returns the number of opaque source pixels that fell outside dst.
 */
export function blit(src: Rgba, dst: Rgba, dx: number, dy: number, threshold = 8): number {
  let clipped = 0;
  for (let y = 0; y < src.height; y++) {
    const ty = y + dy;
    for (let x = 0; x < src.width; x++) {
      const si = (y * src.width + x) * 4;
      const alpha = src.data[si + 3];
      if (alpha === 0) continue;
      const tx = x + dx;
      if (tx < 0 || ty < 0 || tx >= dst.width || ty >= dst.height) {
        if (alpha > threshold) clipped++;
        continue;
      }
      const di = (ty * dst.width + tx) * 4;
      if (alpha === 255 || dst.data[di + 3] === 0) {
        src.data.copy(dst.data, di, si, si + 4);
      } else {
        // simple "over" composite
        const a = alpha / 255;
        const b = dst.data[di + 3] / 255;
        const outA = a + b * (1 - a);
        for (let c = 0; c < 3; c++) {
          dst.data[di + c] = Math.round(
            (src.data[si + c] * a + dst.data[di + c] * b * (1 - a)) / outA
          );
        }
        dst.data[di + 3] = Math.round(outA * 255);
      }
    }
  }
  return clipped;
}

export function flipHorizontal(img: Rgba): Rgba {
  const out = blank(img.width, img.height);
  for (let y = 0; y < img.height; y++) {
    for (let x = 0; x < img.width; x++) {
      const si = (y * img.width + x) * 4;
      const di = (y * img.width + (img.width - 1 - x)) * 4;
      img.data.copy(out.data, di, si, si + 4);
    }
  }
  return out;
}

/**
 * Mirror about the vertical line through column `pivotX`, so a sprite that
 * stands on the pivot still stands on it after flipping.
 */
export function flipAroundColumn(img: Rgba, pivotX: number): Rgba {
  const out = blank(img.width, img.height);
  for (let y = 0; y < img.height; y++) {
    for (let x = 0; x < img.width; x++) {
      const tx = 2 * pivotX - x;
      if (tx < 0 || tx >= img.width) continue;
      const si = (y * img.width + x) * 4;
      const di = (y * img.width + tx) * 4;
      img.data.copy(out.data, di, si, si + 4);
    }
  }
  return out;
}

export async function flipPng(buf: Buffer): Promise<Buffer> {
  return sharp(buf).flop().png().toBuffer();
}

export async function resize(
  img: Rgba,
  width: number,
  height: number,
  kernel: 'nearest' | 'lanczos3' | 'mitchell'
): Promise<Rgba> {
  const { data, info } = await sharp(img.data, {
    raw: { width: img.width, height: img.height, channels: 4 },
  })
    .resize(width, height, { kernel, fit: 'fill' })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { width: info.width, height: info.height, data };
}

export async function imageSize(input: Buffer | string): Promise<{ width: number; height: number }> {
  const meta = await sharp(input).metadata();
  return { width: meta.width ?? 0, height: meta.height ?? 0 };
}

/**
 * A reference shrunk to fit max × max (providers cap reference sizes), as a
 * PNG. Already-small images are passed through untouched; pixel art shrinks
 * with nearest neighbour so its pixels stay hard.
 */
export async function fitWithin(png: Buffer, max: number, kernel: 'nearest' | 'lanczos3' = 'lanczos3'): Promise<Buffer> {
  const meta = await sharp(png).metadata();
  const w = meta.width ?? 0;
  const h = meta.height ?? 0;
  if (w <= max && h <= max && meta.format === 'png') return png;
  const s = Math.min(1, max / Math.max(w, h));
  return sharp(png)
    .resize(Math.max(1, Math.round(w * s)), Math.max(1, Math.round(h * s)), { kernel })
    .png()
    .toBuffer();
}
