import { describe, expect, it } from 'vitest';
import { normaliseFrames } from '../src/image/normalise.js';
import { fitSequence } from '../src/image/fit.js';
import { alphaBBox, blank, decode, encode, flipAroundColumn } from '../src/image/raw.js';
import { figure, figurePng, fillRect, walkFrames } from './helpers.js';

const canvas = { width: 48, height: 48 };
const pivot = { x: 24, y: 44 };
const baselineY = 44;

describe('normaliseFrames', () => {
  it('moves an off-centre set onto the pivot and baseline with one shared offset', async () => {
    // provider drew the whole cycle 5px right and 3px too high, on a bigger canvas
    const inputs = await walkFrames(8, 48, { canvas: 64, ox: 5, oy: -3 });
    const { frames, report } = await normaliseFrames(inputs, { canvas, pivot, baselineY });
    expect(frames).toHaveLength(8);
    const offsets = new Set(report.frames.map(f => `${f.offset.x},${f.offset.y}`));
    expect(offsets.size).toBe(1); // one offset for the whole set
    for (const f of frames) {
      const img = await decode(f);
      expect(img.width).toBe(48);
      const box = alphaBBox(img)!;
      expect(box.bottom).toBe(baselineY);
    }
    expect(report.frames.every(f => Math.abs(f.driftY) <= 1)).toBe(true);
    expect(report.flags).toEqual([]);
  });

  it("'set' keeps a bob in the motion; 'frame' flattens it", async () => {
    const inputs = [
      await figurePng({ size: 48, oy: 0 }),
      await figurePng({ size: 48, oy: -2 }),
      await figurePng({ size: 48, oy: 0 }),
      await figurePng({ size: 48, oy: -2 }),
    ];
    const set = await normaliseFrames(inputs, { canvas, pivot, baselineY, tolerance: 0.5 });
    expect(set.report.bounceY).toBe(2);
    // the planted frames stand on the baseline and the raised ones bob above it, unflagged
    expect(set.report.frames.map(f => f.driftY)).toEqual([0, -2, 0, -2]);
    expect(set.report.frames.every(f => !f.flags.length)).toBe(true);

    const each = await normaliseFrames(inputs, { canvas, pivot, baselineY, align: 'frame' });
    expect(each.report.bounceY).toBe(0);
  });

  it('downscales by workingScale before aligning', async () => {
    const inputs = await walkFrames(4, 96); // drawn at 2×
    const { frames } = await normaliseFrames(inputs, { canvas, pivot, baselineY, workingScale: 2, kernel: 'nearest' });
    const img = await decode(frames[0]);
    expect([img.width, img.height]).toEqual([48, 48]);
    expect(alphaBBox(img)!.bottom).toBe(baselineY);
  });

  it('flags clipping and empty frames', async () => {
    const big = await figurePng({ size: 128 });
    const empty = await figurePng({ size: 8, ox: 100 }); // drawn entirely off-canvas → empty
    const { report } = await normaliseFrames([big, empty], { canvas: { width: 16, height: 16 }, pivot: { x: 8, y: 14 }, baselineY: 14 });
    expect(report.frames[0].clippedPixels).toBeGreaterThan(0);
    expect(report.frames[1].empty).toBe(true);
    expect(report.flags.join(' ')).toMatch(/clipped/);
  });
});

describe('flipAroundColumn', () => {
  it('keeps a figure standing on the pivot column', () => {
    const img = figure({ size: 48, facing: 'left' });
    const before = alphaBBox(img)!;
    const flipped = flipAroundColumn(img, 24);
    const after = alphaBBox(flipped)!;
    expect(after.bottom).toBe(before.bottom);
    expect((after.left + after.right) / 2).toBeCloseTo(48 - (before.left + before.right) / 2, 0);
  });
});

describe('fitSequence', () => {
  const box = async (w: number, h: number, top: number, height: number) => {
    const img = blank(w, h);
    fillRect(img, 40, top, 20, height, [200, 0, 0]);
    return encode(img);
  };
  const size = { width: 32, height: 32 };

  it('moves every frame the same way, so the motion stays', async () => {
    const out = await fitSequence([await box(100, 100, 20, 60), await box(100, 100, 30, 60)], size, { kernel: 'lanczos3', pivotX: 16, baselineY: 29 });
    const [a, b] = await Promise.all(out.map(async f => alphaBBox(await decode(f))!));
    expect(b.top - a.top).toBeGreaterThanOrEqual(3); // 10 of 100 px, at about a third
    expect(b.bottom).toBe(29); // the lowest frame stands on the baseline
    expect(a.bottom).toBeLessThan(b.bottom);
  });

  it('takes its scale from a height, as far as the frames fit', async () => {
    const tall = [await box(100, 100, 20, 60)];
    const scaled = alphaBBox(await decode((await fitSequence(tall, size, { kernel: 'lanczos3', heightOf: 15 }))[0]))!;
    expect(scaled.bottom - scaled.top + 1).toBeLessThanOrEqual(17);
    const capped = alphaBBox(await decode((await fitSequence(tall, size, { kernel: 'lanczos3', heightOf: 500 }))[0]))!;
    expect(capped.bottom - capped.top + 1).toBeLessThanOrEqual(30);
  });

  it('leaves frames of the right size alone', async () => {
    const frames = [await box(32, 32, 2, 10)];
    expect(await fitSequence(frames, size, { kernel: 'lanczos3' })).toBe(frames);
  });
});
