import { blank, type Rgba } from './raw.js';

/**
 * Normal maps from a sprite. The height of each pixel is a rounded bevel in from
 * the outline, which gives the form, plus its brightness, which gives the surface
 * detail. The normal is that height's slope. A depth image, where there is one,
 * measures the form instead of suggesting it: the part nearest the camera stands
 * `relief` px proud, and the bevel eases it back down to nothing at the outline,
 * or the edge of the sprite would read as a cliff.
 */

export type NormalOptions = {
  /** how steep the slopes read: higher is more pronounced */
  strength: number;
  /** how far in from the outline, in px, the form keeps rounding */
  bevel: number;
  /** how much brightness adds to the height, 0 to 1 */
  detail: number;
  /** with a depth image: how far the nearest point stands out, in px */
  relief?: number;
  /** green up (OpenGL, the default) or down (DirectX) */
  flipY: boolean;
};

export const NORMAL_DEFAULTS: NormalOptions = { strength: 2, bevel: 6, detail: 0.5, flipY: false };

/** Defaults with a depth image, by the sprite's longer side: depth carries the form, so brightness can do less */
export const depthDefaults = (size: number): Pick<NormalOptions, 'bevel' | 'detail' | 'relief'> => ({ bevel: Math.max(2, Math.round(size / 8)), detail: 0.25, relief: size / 2 });

/** Distance in px from each pixel to the nearest transparent one, by two chamfer passes */
function edgeDistance(img: Rgba): Float32Array {
  const { width, height } = img;
  const far = width + height;
  const d = new Float32Array(width * height);
  for (let i = 0; i < d.length; i++) d[i] = img.data[i * 4 + 3] > 8 ? far : 0;
  const at = (x: number, y: number) => (x < 0 || y < 0 || x >= width || y >= height ? 0 : d[y * width + x]);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      if (d[i]) d[i] = Math.min(d[i], at(x - 1, y) + 1, at(x, y - 1) + 1, at(x - 1, y - 1) + Math.SQRT2, at(x + 1, y - 1) + Math.SQRT2);
    }
  }
  for (let y = height - 1; y >= 0; y--) {
    for (let x = width - 1; x >= 0; x--) {
      const i = y * width + x;
      if (d[i]) d[i] = Math.min(d[i], at(x + 1, y) + 1, at(x, y + 1) + 1, at(x + 1, y + 1) + Math.SQRT2, at(x - 1, y + 1) + Math.SQRT2);
    }
  }
  return d;
}

/** The nearest and furthest depth under the sprite: a model's depth is only relative, within one image */
function depthRange(distance: Float32Array, depth: Rgba): { low: number; span: number } {
  let low = 255;
  let high = 0;
  for (let i = 0; i < distance.length; i++) {
    if (!distance[i]) continue;
    low = Math.min(low, depth.data[i * 4]);
    high = Math.max(high, depth.data[i * 4]);
  }
  return { low, span: Math.max(1, high - low) };
}

/** Each pixel's height: a quarter-circle profile up from the outline, in px, plus brightness */
export function heightField(img: Rgba, opts: Pick<NormalOptions, 'bevel' | 'detail' | 'relief'>, depth?: Rgba): Float32Array {
  const distance = edgeDistance(img);
  const out = new Float32Array(img.width * img.height);
  const range = depth && depthRange(distance, depth);
  for (let i = 0; i < out.length; i++) {
    if (!distance[i]) continue;
    const t = Math.min(1, distance[i] / Math.max(1, opts.bevel));
    const [r, g, b] = [img.data[i * 4], img.data[i * 4 + 1], img.data[i * 4 + 2]];
    const near = depth && range ? (depth.data[i * 4] - range.low) / range.span : 0;
    out[i] = Math.sqrt(1 - (1 - t) ** 2) * (opts.bevel + near * (opts.relief ?? 0)) + (opts.detail * (0.299 * r + 0.587 * g + 0.114 * b) * opts.bevel) / 255;
  }
  return out;
}

/** The normal map of a frame: transparent where the frame is, flat (128, 128, 255) under it. `depth` is the frame's size, light = near. */
export function normalMap(img: Rgba, opts: NormalOptions = NORMAL_DEFAULTS, depth?: Rgba): Rgba {
  const { width, height, data } = img;
  const h = heightField(img, opts, depth);
  const out = blank(width, height);
  // past the edge is the height of the pixel itself, or the outline would read as a cliff of its own
  const at = (x: number, y: number, own: number) => {
    if (x < 0 || y < 0 || x >= width || y >= height) return own;
    return data[(y * width + x) * 4 + 3] > 8 ? h[y * width + x] : 0;
  };
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const o = i * 4;
      if (data[o + 3] <= 8) {
        out.data.set([128, 128, 255, 0], o);
        continue;
      }
      const c = h[i];
      // Sobel, in height per px
      const [tl, t, tr, l, r, bl, b, br] = [[-1, -1], [0, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1]].map(([dx, dy]) => at(x + dx, y + dy, c));
      const dx = (tr + 2 * r + br - tl - 2 * l - bl) / 8;
      const dy = (bl + 2 * b + br - tl - 2 * t - tr) / 8;
      const [nx, ny, nz] = [-dx * opts.strength, (opts.flipY ? -dy : dy) * opts.strength, 1];
      const size = Math.hypot(nx, ny, nz);
      out.data.set([Math.round(((nx / size + 1) / 2) * 255), Math.round(((ny / size + 1) / 2) * 255), Math.round(((nz / size + 1) / 2) * 255), data[o + 3]], o);
    }
  }
  return out;
}

/** A frame under one light, for judging a normal map: `light` points at the light, x right, y up, z out of the screen */
export function litFrame(img: Rgba, normals: Rgba, light: { x: number; y: number; z: number }, flipY = false, ambient = 0.35): Rgba {
  const size = Math.hypot(light.x, light.y, light.z);
  const out = blank(img.width, img.height);
  for (let o = 0; o < img.data.length; o += 4) {
    if (!img.data[o + 3]) continue;
    const n = [0, 1, 2].map(c => (normals.data[o + c] / 255) * 2 - 1);
    if (flipY) n[1] = -n[1];
    const diffuse = Math.max(0, (n[0] * light.x + n[1] * light.y + n[2] * light.z) / size);
    const shade = Math.min(1.4, ambient + (1 - ambient) * diffuse * 1.25);
    for (let c = 0; c < 3; c++) out.data[o + c] = Math.min(255, Math.round(img.data[o + c] * shade));
    out.data[o + 3] = img.data[o + 3];
  }
  return out;
}
