import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { Project } from '../src/core/project.js';
import { importFrames, normaliseAsset } from '../src/core/ops.js';
import { setEffect } from '../src/core/effects.js';
import { setNormalMap } from '../src/core/normals.js';
import { exportAsset } from '../src/export/export.js';
import { heightField, litFrame, normalMap, NORMAL_DEFAULTS } from '../src/image/normals.js';
import { blank, decode, flipHorizontal, type Rgba } from '../src/image/raw.js';
import { figurePng, tempDir } from './helpers.js';

function disc(size = 33, radius = 14): Rgba {
  const img = blank(size, size);
  const c = (size - 1) / 2;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (Math.hypot(x - c, y - c) > radius) continue;
      img.data.set([120, 120, 120, 255], (y * size + x) * 4);
    }
  }
  return img;
}

const px = (img: Rgba, x: number, y: number) => [...img.data.subarray((y * img.width + x) * 4, (y * img.width + x) * 4 + 4)];

describe('normal maps', () => {
  const map = normalMap(disc());

  it('slopes away from the middle: red right, green up, in the usual colours', () => {
    expect(px(map, 29, 16)[0]).toBeGreaterThan(170); // right edge faces right
    expect(px(map, 3, 16)[0]).toBeLessThan(85); // left edge faces left
    expect(px(map, 16, 3)[1]).toBeGreaterThan(170); // top edge faces up
    expect(px(map, 16, 29)[1]).toBeLessThan(85); // bottom edge faces down
  });

  it('is flat where the form has stopped rounding', () => {
    const [r, g, b] = px(map, 16, 16);
    expect(Math.abs(r - 128)).toBeLessThanOrEqual(1);
    expect(Math.abs(g - 128)).toBeLessThanOrEqual(1);
    expect(b).toBeGreaterThanOrEqual(254);
  });

  it('keeps the sprite\'s shape: transparent outside it, in the flat colour', () => {
    expect(px(map, 0, 0)).toEqual([128, 128, 255, 0]);
    expect(px(map, 16, 16)[3]).toBe(255);
  });

  it('flips green for DirectX', () => {
    const flipped = normalMap(disc(), { ...NORMAL_DEFAULTS, flipY: true });
    expect(px(flipped, 16, 3)[1]).toBeLessThan(85);
    expect(px(flipped, 29, 16)[0]).toBe(px(map, 29, 16)[0]);
  });

  it('turns its slopes with a mirrored frame, which a flipped image would not', () => {
    const lopsided = disc();
    for (let y = 0; y < 33; y++) for (let x = 20; x < 33; x++) lopsided.data.fill(0, (y * 33 + x) * 4, (y * 33 + x) * 4 + 4);
    const fromFlip = normalMap(flipHorizontal(lopsided));
    const flipOfMap = flipHorizontal(normalMap(lopsided));
    // the same place on the sprite, seen the other way round: it now faces right
    expect(px(fromFlip, 29, 16)[0]).toBeGreaterThan(128);
    expect(px(flipOfMap, 29, 16)[0]).toBeLessThan(128);
  });

  it('adds brightness as surface detail, and only as much as asked', () => {
    const marked = disc();
    marked.data.set([255, 255, 255, 255], (16 * 33 + 16) * 4);
    const plain = heightField(marked, { bevel: 6, detail: 0 });
    const detailed = heightField(marked, { bevel: 6, detail: 1 });
    const i = 16 * 33 + 16;
    expect(plain[i]).toBeCloseTo(plain[i - 1]);
    expect(detailed[i]).toBeGreaterThan(detailed[i - 1] + 1);
  });

  it('lights the side that faces the light', () => {
    const lit = litFrame(disc(), map, { x: -0.7, y: 0, z: 0.7 });
    expect(px(lit, 4, 16)[0]).toBeGreaterThan(px(lit, 28, 16)[0]);
    expect(px(lit, 0, 0)[3]).toBe(0);
  });
});

describe('normal_map', () => {
  async function walking() {
    const project = new Project(tempDir());
    project.init({ name: 'normals' });
    project.createAsset({ id: 'hero', kind: 'character', description: 'd', canvas: { width: 32, height: 32 }, directions: ['w', 'e'], mirror: { e: 'w' } });
    const dir = path.join(project.root, 'in');
    fs.mkdirSync(dir);
    const files = [0, 1].map(i => `in/${i}.png`);
    for (const [i, f] of files.entries()) fs.writeFileSync(path.join(project.root, f), await figurePng({ size: 32, phase: i, facing: 'left' }));
    await importFrames(project, { assetId: 'hero', animation: 'walk', direction: 'w', files });
    await normaliseAsset(project, { assetId: 'hero' });
    return project;
  }

  it('builds one map per frame, flips included, and returns a sheet', async () => {
    const project = await walking();
    const r = await setNormalMap(project, { assetId: 'hero', strength: 3 });
    expect(r.frames).toBe(4);
    expect(r.sheet).toBeInstanceOf(Buffer);
    expect(Object.keys(project.framesOnDisk('hero', 'normals').walk).sort()).toEqual(['e', 'w']);
    expect(project.asset('hero').normalMap).toEqual({ strength: 3 });
    expect(project.provenance('hero').at(-1)).toMatchObject({ op: 'normal_map' });
    expect(project.exportState('hero')).toEqual({ exported: false });
  });

  it('is rebuilt by every normalise, from the frames as they are now', async () => {
    const project = await walking();
    await setNormalMap(project, { assetId: 'hero' });
    const before = fs.readFileSync(project.listFrameFiles('hero', 'normals', 'walk', 'w')[0]);
    project.writeFrames('hero', 'raw', 'walk', 'w', [await figurePng({ size: 32, ox: 3, phase: 2 }), await figurePng({ size: 32, ox: 3, phase: 3 })]);
    project.updateAsset('hero', { pivot: { x: 10, y: 28 } });
    await normaliseAsset(project, { assetId: 'hero' });
    expect(fs.readFileSync(project.listFrameFiles('hero', 'normals', 'walk', 'w')[0])).not.toEqual(before);
  });

  it('leaves effects out of the form', async () => {
    const project = await walking();
    await setEffect(project, { assetId: 'hero', effect: { type: 'outline', colour: '#ff0000', width: 2, corners: false, inner: false }, as: 'bake' }, id => normaliseAsset(project, { assetId: id }));
    await setNormalMap(project, { assetId: 'hero' });
    const [frame, normals, base] = await Promise.all(['frames', 'normals', 'base'].map(s => decode(project.listFrameFiles('hero', s as 'frames', 'walk', 'w')[0])));
    const visible = (img: Rgba) => img.data.reduce((n, v, i) => n + (i % 4 === 3 && v ? 1 : 0), 0);
    expect(visible(frame)).toBeGreaterThan(visible(normals));
    expect(visible(normals)).toBe(visible(base));
  });

  it('exports a sheet in the colour sheet\'s cells, with variants on their source\'s normals', async () => {
    const project = await walking();
    await setEffect(project, { assetId: 'hero', effect: { type: 'hit_flash', colour: '#ffffff', strength: 1 }, as: 'variant' }, id => normaliseAsset(project, { assetId: id }));
    await setNormalMap(project, { assetId: 'hero' });
    const r = await exportAsset(project, 'hero');
    expect(r.items.map(i => i.name)).toEqual(['hero-sheet', 'hero-atlas', 'hero-sprite', 'hero-normals-sheet', 'hero-normals-atlas']);
    expect(r.items[3].args).toEqual(['./art/exports/hero/hero-normals.png']);
    expect(r.items[4].args).toEqual(r.items[1].args);
    expect(r.items[4].processors).toEqual([{ name: 'textureAtlas', args: ['hero-normals-sheet'] }]);
    const sheet = await decode(path.join(project.exportDir(), 'hero', 'hero.png'));
    const normals = await decode(path.join(project.exportDir(), 'hero', 'hero-normals.png'));
    expect([normals.width, normals.height]).toEqual([sheet.width, sheet.height]);
    // the walk-hit rows aren't empty
    const row = (y: number) => normals.data.subarray(y * normals.width * 4 * 32, (y + 1) * normals.width * 4 * 32);
    for (const y of [0, 1, 2, 3]) expect(row(y).some((v, i) => i % 4 === 3 && v > 0), `row ${y}`).toBe(true);
  });

  it('comes off again', async () => {
    const project = await walking();
    await setNormalMap(project, { assetId: 'hero' });
    await exportAsset(project, 'hero');
    await setNormalMap(project, { assetId: 'hero', remove: true });
    expect(project.asset('hero').normalMap).toBeUndefined();
    expect(project.framesOnDisk('hero', 'normals')).toEqual({});
    const r = await exportAsset(project, 'hero');
    expect(r.items.map(i => i.name)).toEqual(['hero-sheet', 'hero-atlas', 'hero-sprite']);
    expect(fs.existsSync(path.join(project.exportDir(), 'hero', 'hero-normals.png'))).toBe(false);
  });

  it('wants frames first', async () => {
    const project = new Project(tempDir());
    project.init({ name: 'none' });
    project.createAsset({ id: 'hero', kind: 'character', description: 'd', canvas: { width: 32, height: 32 }, directions: ['s'] });
    await expect(setNormalMap(project, { assetId: 'hero' })).rejects.toThrow(/normalise_frames/);
  });
});
