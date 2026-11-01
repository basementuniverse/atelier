import { describe, expect, it } from 'vitest';
import { blank, resize, type Rgba } from '../src/image/raw.js';
import { cropObject, findObjects } from '../src/image/objects.js';
import { restoreDetail } from '../src/image/detail.js';
import { fillRect } from './helpers.js';

describe('findObjects', () => {
  it('merges nearby pieces, drops specks and marks backgrounds', () => {
    const img = blank(100, 100);
    fillRect(img, 10, 10, 10, 10, [200, 0, 0]);
    fillRect(img, 22, 10, 3, 3, [200, 0, 0]); // 2px from the first: same object
    fillRect(img, 60, 60, 10, 10, [0, 200, 0]);
    fillRect(img, 90, 2, 2, 2, [0, 0, 200]); // a speck
    const objects = findObjects(img);
    expect(objects).toHaveLength(2);
    expect(objects[0]).toMatchObject({ bbox: { left: 10, top: 10, right: 24, bottom: 19 }, area: 109, background: false });
    expect(objects[1].bbox).toEqual({ left: 60, top: 60, right: 69, bottom: 69 });
    expect(findObjects(img, { mergeDistance: 1, minArea: 1 })).toHaveLength(4);
    expect(findObjects(img, { minArea: 1 })).toHaveLength(3);

    const bg = blank(40, 40);
    fillRect(bg, 0, 0, 40, 40, [10, 10, 10]);
    expect(findObjects(bg)[0].background).toBe(true);
  });

  it("doesn't chain separate objects together through specks", () => {
    const img = blank(100, 40);
    fillRect(img, 0, 10, 10, 10, [200, 0, 0]);
    fillRect(img, 60, 10, 10, 10, [0, 200, 0]);
    for (let x = 12; x < 60; x += 3) fillRect(img, x, 15, 1, 1, [255, 255, 255]); // a dotted trail, 2 px apart
    const objects = findObjects(img, { mergeDistance: 2, minArea: 20 });
    expect(objects.map(o => o.bbox.left)).toEqual([0, 57]);
    expect(objects[0].bbox.right).toBe(12); // the first speck joins the nearest object, no more
  });

  it('crops one object without its neighbours inside the box', () => {
    const img = blank(30, 30);
    fillRect(img, 0, 0, 20, 4, [200, 0, 0]); // a bar
    fillRect(img, 0, 4, 4, 20, [200, 0, 0]); // an L with the bar
    fillRect(img, 12, 12, 4, 4, [0, 200, 0]); // separate, inside the L's box
    // the square sits inside the L's box but 8 px from its pixels
    const objects = findObjects(img, { mergeDistance: 4, minArea: 1 });
    expect(objects).toHaveLength(2);
    const l = cropObject(img, objects[0]);
    expect([l.width, l.height]).toEqual([20, 24]);
    expect(l.data[(13 * 20 + 13) * 4 + 3]).toBe(0); // the green square isn't in the crop
    expect(l.data[(1 * 20 + 1) * 4 + 3]).toBe(255);
    expect(findObjects(img, { mergeDistance: 8, minArea: 1 })).toHaveLength(1);
  });
});

describe('restoreDetail', () => {
  /** A speckled square on an opaque background, and what the model hands back: the same, at half size, scaled up */
  async function pair() {
    const source = blank(32, 32);
    fillRect(source, 0, 0, 32, 32, [100, 100, 100]);
    for (let y = 8; y < 24; y++) for (let x = 8; x < 24; x++) if ((x + y) % 2) fillRect(source, x, y, 1, 1, [140, 140, 140]);
    const low = await resize(source, 16, 16, 'lanczos3');
    return { source, layer: await resize(low, 32, 32, 'lanczos3') };
  }
  const at = (img: Rgba, x: number, y: number) => img.data[(y * img.width + x) * 4];

  it('adds the fine detail a round trip through the smaller size took out', async () => {
    const { source, layer } = await pair();
    expect(Math.abs(at(layer, 15, 16) - at(source, 15, 16))).toBeGreaterThan(10);
    const r = await restoreDetail(layer, source, 16, 16, 'lanczos3');
    for (let x = 12; x < 20; x++) expect(Math.abs(at(r.image, x, 16) - at(source, x, 16))).toBeLessThanOrEqual(1);
    expect(r.restored).toBe(1);
  });

  it('leaves pixels the model painted itself, and clear ones', async () => {
    const { source, layer } = await pair();
    fillRect(layer, 8, 8, 8, 8, [200, 40, 40]);
    layer.data[(4 * 32 + 4) * 4 + 3] = 0;
    const r = await restoreDetail(layer, source, 16, 16, 'lanczos3');
    expect([...r.image.data.subarray((10 * 32 + 10) * 4, (10 * 32 + 10) * 4 + 3)]).toEqual([200, 40, 40]);
    expect(r.restored).toBeLessThan(1);
    expect(r.image.data[(4 * 32 + 4) * 4 + 3]).toBe(0);
  });

  it('takes nothing from a source pixel that is not opaque', async () => {
    const { source, layer } = await pair();
    for (let i = 3; i < source.data.length; i += 4) source.data[i] = 128;
    const r = await restoreDetail(layer, source, 16, 16, 'lanczos3');
    expect(Buffer.compare(r.image.data, layer.data)).toBe(0);
  });
});
