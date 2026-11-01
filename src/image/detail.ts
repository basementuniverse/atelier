import { resize, type Rgba } from './raw.js';

/**
 * Fine detail for a layer the provider returned smaller than its source.
 * qwen-image-layered works at about 640², so a 1536×1024 mockup comes back at
 * 768×512, and scaled up it is visibly soft. Where a layer shows what the
 * source shows, the source's own fine detail (the source minus a copy put
 * through the same round trip) can be added back. Where it doesn't, the model
 * painted something the source hasn't got (the part of a table behind a
 * stool), and the layer is left as it is. The difference fades between `near`
 * and `far` so no seam shows, and only fully opaque source pixels are used.
 */

export type RestoreOptions = { near?: number; far?: number };

export type Restored = {
  image: Rgba;
  /** share of the layer's solid pixels (alpha ≥ 200) that took the source's detail in full */
  restored: number;
};

/**
 * `layer` is already at the source's size, scaled up with `kernel` from
 * lowWidth × lowHeight.
 */
export async function restoreDetail(
  layer: Rgba,
  source: Rgba,
  lowWidth: number,
  lowHeight: number,
  kernel: 'nearest' | 'lanczos3',
  opts: RestoreOptions = {}
): Promise<Restored> {
  const near = opts.near ?? 16;
  const far = opts.far ?? 40;
  const soft = await resize(await resize(source, lowWidth, lowHeight, kernel), source.width, source.height, kernel);
  const out = Buffer.from(layer.data);
  let solid = 0;
  let full = 0;
  for (let i = 0; i < out.length; i += 4) {
    if (!out[i + 3]) continue;
    const counted = out[i + 3] >= 200;
    if (counted) solid++;
    if (source.data[i + 3] !== 255) continue;
    const d = Math.max(Math.abs(layer.data[i] - soft.data[i]), Math.abs(layer.data[i + 1] - soft.data[i + 1]), Math.abs(layer.data[i + 2] - soft.data[i + 2]));
    if (d >= far) continue;
    const w = d <= near ? 1 : (far - d) / (far - near);
    if (w === 1 && counted) full++;
    for (let c = 0; c < 3; c++) out[i + c] = Math.max(0, Math.min(255, Math.round(layer.data[i + c] + w * (source.data[i + c] - soft.data[i + c]))));
  }
  return { image: { width: layer.width, height: layer.height, data: out }, restored: solid ? full / solid : 0 };
}
