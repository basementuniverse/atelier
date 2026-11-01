import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { Project } from '../src/core/project.js';
import { importFrames, normaliseAsset } from '../src/core/ops.js';
import { defaultPixelSize, setPixelate } from '../src/core/pixelate.js';
import { setEffect } from '../src/core/effects.js';
import { qaReport } from '../src/core/qa.js';
import { pixelateImage } from '../src/image/pixelate.js';
import { blank, decode, encode, type Rgba } from '../src/image/raw.js';
import { offPaletteRatio, parseHex, readPaletteFile, softAlphaRatio, writePaletteFile, type RGB } from '../src/image/palette.js';
import { fillRect, figure, tempDir } from './helpers.js';

const pixel = (img: Rgba, x: number, y: number) => [...img.data.subarray((y * img.width + x) * 4, (y * img.width + x) * 4 + 4)];

/** A soft-edged, shaded sprite: the kind of thing a painted provider returns */
function painted(size: number, shift = 0): Rgba {
  const img = blank(size, size);
  const c = size / 2;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const d = Math.hypot(x - c - shift, y - c) / (size * 0.4);
      if (d > 1) continue;
      const i = (y * size + x) * 4;
      img.data[i] = 90 + Math.round(120 * (x / size));
      img.data[i + 1] = 60 + Math.round(90 * (y / size));
      img.data[i + 2] = 40 + ((x * 7 + y * 13) % 30);
      img.data[i + 3] = Math.round(255 * Math.min(1, (1 - d) * 6));
    }
  }
  return img;
}

function cellsAreFlat(img: Rgba, size: number, originX: number, originY: number) {
  for (let y = 0; y < img.height; y++) {
    for (let x = 0; x < img.width; x++) {
      const cellX = x - (((x - originX) % size) + size) % size;
      const cellY = y - (((y - originY) % size) + size) % size;
      if (cellX < 0 || cellY < 0) continue;
      expect(pixel(img, x, y)).toEqual(pixel(img, cellX, cellY));
    }
  }
}

async function setup(render: 'painted' | 'pixel' = 'painted', size = 64) {
  const project = new Project(tempDir());
  project.init({ render });
  project.createAsset({ id: 'hero', description: 'x', canvas: { width: size, height: size }, directions: ['w', 'e'], mirror: { e: 'w' } });
  fs.mkdirSync(path.join(project.root, 'in'));
  const frames = [painted(size), painted(size, 2)];
  await Promise.all(frames.map(async (f, i) => fs.writeFileSync(path.join(project.root, 'in', `${i}.png`), await encode(f))));
  await importFrames(project, { assetId: 'hero', animation: 'walk', direction: 'w', files: ['in/0.png', 'in/1.png'] });
  return project;
}

const normalise = (project: Project) => (id: string) => normaliseAsset(project, { assetId: id });

describe('pixelateImage', () => {
  it('makes each cell one flat, opaque colour', () => {
    const out = pixelateImage(painted(32), { pixelSize: 4 });
    cellsAreFlat(out, 4, 0, 0);
    expect(softAlphaRatio(out)).toBe(0);
  });

  it('drops cells the frame covers less than half of', () => {
    const img = blank(8, 4);
    fillRect(img, 0, 0, 1, 1, [255, 0, 0]);
    fillRect(img, 4, 0, 3, 3, [0, 255, 0]);
    const out = pixelateImage(img, { pixelSize: 4 });
    expect(pixel(out, 0, 0)[3]).toBe(0);
    expect(pixel(out, 4, 0)).toEqual([0, 255, 0, 255]);
  });

  it('keeps a dark line a plain mean would turn to mud', () => {
    const img = blank(4, 4);
    fillRect(img, 0, 0, 4, 4, [20, 20, 30]);
    fillRect(img, 0, 3, 4, 1, [200, 180, 150]);
    expect(pixel(pixelateImage(img, { pixelSize: 4 }), 0, 0)).toEqual([20, 20, 30, 255]);
  });

  it('lays the grid from the origin, with cut-off cells at the edges', () => {
    const img = blank(10, 10);
    fillRect(img, 0, 0, 10, 10, [100, 100, 100]);
    fillRect(img, 3, 0, 1, 10, [0, 0, 0]);
    fillRect(img, 4, 0, 6, 10, [240, 240, 240]);
    const out = pixelateImage(img, { pixelSize: 4, originX: 4 });
    // cells at 0–3 and 4–7: nothing from the left side crosses x = 4
    expect(pixel(out, 3, 0)).toEqual([100, 100, 100, 255]);
    expect(pixel(out, 4, 0)).toEqual([240, 240, 240, 255]);
  });
});

describe('pixelate', () => {
  it('picks about 64 cells across', () => {
    expect([32, 64, 96, 128, 256].map(n => defaultPixelSize({ canvas: { width: n, height: n } }))).toEqual([1, 1, 2, 2, 4]);
  });

  it('turns normalised frames to flat cells on a grid ending on the baseline', async () => {
    const project = await setup();
    const rawBefore = fs.readFileSync(project.listFrameFiles('hero', 'raw', 'walk', 'w')[0]);
    await setPixelate(project, { assetId: 'hero', pixelSize: 4, colours: 8 }, normalise(project));
    const asset = project.asset('hero');
    expect(asset.pixelate).toMatchObject({ pixelSize: 4, colours: 8 });
    expect(asset.pixelate!.palette!.length).toBeLessThanOrEqual(8);
    const frame = await decode(project.listFrameFiles('hero', 'frames', 'walk', 'w')[0]);
    cellsAreFlat(frame, 4, asset.pivot.x, asset.baselineY + 1);
    expect(softAlphaRatio(frame)).toBe(0);
    expect(offPaletteRatio(frame, asset.pixelate!.palette!.map(h => parseHex(h)!))).toBe(0);
    expect(fs.readFileSync(project.listFrameFiles('hero', 'raw', 'walk', 'w')[0]).equals(rawBefore)).toBe(true);
    // the flipped direction is built from the pixelated frames
    expect(project.listFrameFiles('hero', 'frames', 'walk', 'e')).toHaveLength(2);
    expect(project.provenance('hero').some(e => e.op === 'pixelate')).toBe(true);
  });

  it('keeps one palette across normalises, until asked for a new one', async () => {
    const project = await setup();
    await setPixelate(project, { assetId: 'hero', pixelSize: 2, colours: 6 }, normalise(project));
    const palette = project.asset('hero').pixelate!.palette!;
    fs.writeFileSync(path.join(project.root, 'in', 'red.png'), await encode(figure({ size: 64, colour: [250, 10, 10] })));
    await importFrames(project, { assetId: 'hero', animation: 'stand', direction: 'w', files: ['in/red.png'] });
    await normaliseAsset(project, { assetId: 'hero', animation: 'stand' });
    expect(project.asset('hero').pixelate!.palette).toEqual(palette);
    await setPixelate(project, { assetId: 'hero' }, normalise(project));
    expect(project.asset('hero').pixelate).toMatchObject({ pixelSize: 2, colours: 6 });
    expect(project.asset('hero').pixelate!.palette).not.toEqual(palette);
  });

  it("uses the style guide's palette when there is one", async () => {
    const project = await setup();
    const colours: RGB[] = [[10, 10, 10], [200, 120, 60], [90, 140, 70]];
    writePaletteFile(path.join(project.styleDir, 'palette.hex'), colours);
    project.updateStyleGuide({ palette: { file: 'palette.hex' } });
    await setPixelate(project, { assetId: 'hero', pixelSize: 2 }, normalise(project));
    expect(project.asset('hero').pixelate!.palette).toBeUndefined();
    const frame = await decode(project.listFrameFiles('hero', 'frames', 'walk', 'w')[0]);
    expect(offPaletteRatio(frame, readPaletteFile(path.join(project.styleDir, 'palette.hex')))).toBe(0);
  });

  it('brings the painted frames back when taken off', async () => {
    const project = await setup();
    await normaliseAsset(project, { assetId: 'hero' });
    const before = fs.readFileSync(project.listFrameFiles('hero', 'frames', 'walk', 'w')[0]);
    await setPixelate(project, { assetId: 'hero', pixelSize: 3 }, normalise(project));
    expect(fs.readFileSync(project.listFrameFiles('hero', 'frames', 'walk', 'w')[0]).equals(before)).toBe(false);
    await setPixelate(project, { assetId: 'hero', remove: true }, normalise(project));
    expect(project.asset('hero').pixelate).toBeUndefined();
    expect(fs.readFileSync(project.listFrameFiles('hero', 'frames', 'walk', 'w')[0]).equals(before)).toBe(true);
  });

  it('runs before effects, whose edges come out hard too', async () => {
    const project = await setup();
    await setPixelate(project, { assetId: 'hero', pixelSize: 2 }, normalise(project));
    await setEffect(project, { assetId: 'hero', effect: { type: 'drop_shadow', shape: 'ellipse', opacity: 0.5, colour: '#000000' }, as: 'bake' }, normalise(project));
    const frame = await decode(project.listFrameFiles('hero', 'frames', 'walk', 'w')[0]);
    expect(softAlphaRatio(frame)).toBe(0);
    expect(fs.existsSync(project.stageDir('hero', 'base', 'walk', 'w'))).toBe(true);
    const base = await decode(project.listFrameFiles('hero', 'base', 'walk', 'w')[0]);
    cellsAreFlat(base, 2, project.asset('hero').pivot.x, project.asset('hero').baselineY + 1);
  });

  it('counts as pixel art for QA in a painted game', async () => {
    const project = await setup();
    await setPixelate(project, { assetId: 'hero', pixelSize: 2 }, normalise(project));
    const report = await qaReport(project, 'hero');
    expect(report.issues.filter(i => /soft|semi/i.test(i.message))).toEqual([]);
    expect(project.isPixelArt(project.asset('hero'))).toBe(true);
  });

  it('can wait for the first frames', async () => {
    const project = new Project(tempDir());
    project.init({ render: 'painted' });
    project.createAsset({ id: 'crate', description: 'x', kind: 'prop', canvas: { width: 128, height: 128 }, directions: '1' });
    const r = await setPixelate(project, { assetId: 'crate' }, normalise(project));
    expect(r).toMatchObject({ normalised: false, recipe: { pixelSize: 2 } });
    fs.mkdirSync(path.join(project.root, 'in'));
    fs.writeFileSync(path.join(project.root, 'in', 'a.png'), await encode(painted(128)));
    await importFrames(project, { assetId: 'crate', animation: 'stand', direction: 'default', files: ['in/a.png'] });
    await normaliseAsset(project, { assetId: 'crate' });
    expect(project.asset('crate').pixelate!.palette!.length).toBeGreaterThan(1);
    expect(softAlphaRatio(await decode(project.listFrameFiles('crate', 'frames', 'stand', 'default')[0]))).toBe(0);
  });
});
