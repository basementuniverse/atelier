import { alphaBBox, blank, blit, decode, encode, resize, type BBox, type Rgba } from './raw.js';

export type NormaliseOptions = {
  canvas: { width: number; height: number };
  pivot: { x: number; y: number };
  baselineY: number;
  /**
   * 'set'   — one shared offset for the whole animation/direction, so the
   *           motion the provider drew is preserved (default; right for cycles)
   * 'frame' — every frame individually centred on the pivot and stood on the
   *           baseline (right for loose frames that weren't drawn as a set)
   * 'none'  — only scaled: placed at the top-left, no pivot or baseline
   *           (tiles, whose edges must stay where they are)
   */
  align?: 'set' | 'frame' | 'none';
  workingScale?: number;
  kernel?: 'nearest' | 'lanczos3' | 'mitchell';
  /** Pixels of drift before a frame is flagged */
  tolerance?: number;
  /** 'set': frames where a foot is planted (0-based); they stand on the baseline */
  contacts?: number[];
  alphaThreshold?: number;
};

export type FrameReport = {
  index: number;
  empty: boolean;
  offset: { x: number; y: number };
  /** content centre x minus pivot.x, after alignment */
  driftX: number;
  /** lowest opaque row minus baselineY, after alignment (negative = floating) */
  driftY: number;
  contentSize: { width: number; height: number };
  clippedPixels: number;
  flags: string[];
};

export type NormaliseReport = {
  frames: FrameReport[];
  flags: string[];
  /** max - min of driftX across frames (horizontal wobble) */
  wobbleX: number;
  /** max - min of driftY across frames (vertical bounce) */
  bounceY: number;
};

function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

const centreX = (b: BBox) => (b.left + b.right) / 2;

/**
 * The row a set stands on: the contact frames' lowest rows when known, else the
 * lowest row that at least a quarter of the frames reach (within tolerance).
 * A walk's planted frames are its lowest, and the rest bob above them; the
 * median would put the bob on the baseline and sink the planted feet. Needing
 * several frames keeps one outlier (a staff swung low, a stray speck) from
 * lifting the whole set.
 */
export function groundRow(boxes: (BBox | null)[], tolerance: number, contacts?: number[]): number {
  const bottoms = boxes.filter((b): b is BBox => !!b).map(b => b.bottom);
  const planted = (contacts ?? []).map(i => boxes[i]?.bottom).filter((b): b is number => b !== undefined);
  if (planted.length) return median(planted);
  const need = Math.max(1, Math.ceil(bottoms.length / 4));
  for (const b of [...new Set(bottoms)].sort((x, y) => y - x)) {
    if (bottoms.filter(v => v <= b && v >= b - tolerance).length >= need) return b;
  }
  return median(bottoms);
}

export async function normaliseFrames(
  inputs: Buffer[],
  opts: NormaliseOptions
): Promise<{ frames: Buffer[]; report: NormaliseReport }> {
  const align = opts.align ?? 'set';
  const tolerance = opts.tolerance ?? 1;
  const threshold = opts.alphaThreshold ?? 8;
  const scale = opts.workingScale ?? 1;

  let images: Rgba[] = await Promise.all(inputs.map(b => decode(b)));
  if (scale !== 1) {
    images = await Promise.all(
      images.map(img =>
        resize(
          img,
          Math.max(1, Math.round(img.width / scale)),
          Math.max(1, Math.round(img.height / scale)),
          opts.kernel ?? 'nearest'
        )
      )
    );
  }

  const boxes = images.map(img => alphaBBox(img, threshold));
  const nonEmpty = boxes.filter((b): b is BBox => !!b);
  const setFlags: string[] = [];
  if (nonEmpty.length === 0) {
    setFlags.push('all frames are empty');
  }

  let setOffset = { x: 0, y: 0 };
  if (align === 'set' && nonEmpty.length) {
    setOffset = {
      x: Math.round(opts.pivot.x - median(nonEmpty.map(centreX))),
      y: Math.round(opts.baselineY - groundRow(boxes, tolerance, opts.contacts)),
    };
  }

  const frames: Buffer[] = [];
  const reports: FrameReport[] = [];

  for (let i = 0; i < images.length; i++) {
    const img = images[i];
    const box = boxes[i];
    const flags: string[] = [];
    const out = blank(opts.canvas.width, opts.canvas.height);

    if (!box) {
      flags.push('empty frame');
      frames.push(await encode(out));
      reports.push({
        index: i,
        empty: true,
        offset: { x: 0, y: 0 },
        driftX: 0,
        driftY: 0,
        contentSize: { width: 0, height: 0 },
        clippedPixels: 0,
        flags,
      });
      continue;
    }

    const offset =
      align === 'frame'
        ? {
            x: Math.round(opts.pivot.x - centreX(box)),
            y: opts.baselineY - box.bottom,
          }
        : setOffset;

    const clipped = blit(img, out, offset.x, offset.y, threshold);
    const contentSize = {
      width: box.right - box.left + 1,
      height: box.bottom - box.top + 1,
    };
    const driftX = centreX(box) + offset.x - opts.pivot.x;
    const driftY = box.bottom + offset.y - opts.baselineY;

    if (clipped > 0) flags.push(`${clipped} opaque px clipped by the canvas`);
    if (contentSize.width > opts.canvas.width || contentSize.height > opts.canvas.height) {
      flags.push(
        `content ${contentSize.width}×${contentSize.height} is larger than the canvas ${opts.canvas.width}×${opts.canvas.height}`
      );
    }
    // In a set, frames above the ground are the motion (a walk's bob, a jump), not a fault
    if (align !== 'none' && (driftY > tolerance || (align === 'frame' && -driftY > tolerance))) {
      flags.push(driftY < 0 ? `floats ${-driftY}px above baseline` : `sinks ${driftY}px below baseline`);
    }

    frames.push(await encode(out));
    reports.push({ index: i, empty: false, offset, driftX, driftY, contentSize, clippedPixels: clipped, flags });
  }

  const live = reports.filter(r => !r.empty);
  const range = (xs: number[]) => (xs.length ? Math.max(...xs) - Math.min(...xs) : 0);
  const wobbleX = range(live.map(r => r.driftX));
  const bounceY = range(live.map(r => r.driftY));
  if (live.length !== reports.length) setFlags.push(`${reports.length - live.length} empty frame(s)`);
  if (reports.some(r => r.clippedPixels > 0)) setFlags.push('some frames clipped — canvas may be too small');

  return { frames, report: { frames: reports, flags: setFlags, wobbleX, bounceY } };
}
