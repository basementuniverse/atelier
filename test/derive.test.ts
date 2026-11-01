import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { Project } from '../src/core/project.js';
import { deriveStyle } from '../src/core/style.js';
import { measureImage } from '../src/image/analyse.js';
import { readPaletteFile } from '../src/image/palette.js';
import { blank, encode, resize, type Rgba } from '../src/image/raw.js';
import { figure, fillRect, tempDir } from './helpers.js';

/** Soft shading in every pixel: nothing lines up on a grid */
function paintedImage(size: number): Rgba {
  const img = blank(size, size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4;
      img.data[i] = (128 + 100 * Math.sin(x / 7 + y / 11) + ((x * 13) % 7)) | 0;
      img.data[i + 1] = (128 + 100 * Math.sin(y / 5 - x / 13) + ((y * 17) % 5)) | 0;
      img.data[i + 2] = (128 + 100 * Math.cos((x + y) / 9)) | 0;
      img.data[i + 3] = 255;
    }
  }
  return img;
}

/** A busy little sprite: a figure over a few blocks, so colours change at many places */
function sprite(size = 32): Rgba {
  const img = figure({ size });
  for (let i = 0; i < 6; i++) fillRect(img, 1 + i * 5, 1 + i, 3, 2, [200 - i * 20, 40 + i * 30, 90]);
  return img;
}

function project(render: 'pixel' | 'painted' = 'pixel') {
  const p = new Project(tempDir());
  p.init({ render });
  fs.mkdirSync(path.join(p.root, 'in'));
  return p;
}

async function save(p: Project, name: string, img: Rgba) {
  fs.writeFileSync(path.join(p.root, 'in', name), await encode(img));
  return `in/${name}`;
}

describe('measureImage', () => {
  it('finds the size of art scaled up by a whole number', async () => {
    for (const n of [2, 3, 4, 8]) {
      const big = await resize(sprite(), 32 * n, 32 * n, 'nearest');
      expect(measureImage(big)).toMatchObject({ pixelSize: n, pixelArt: true, width: 32 * n });
    }
  });

  it('finds the grid however the image was cropped', async () => {
    const big = await resize(sprite(), 128, 128, 'nearest');
    const { data, info } = await sharp(big.data, { raw: { width: 128, height: 128, channels: 4 } }).extract({ left: 3, top: 1, width: 120, height: 120 }).raw().toBuffer({ resolveWithObject: true });
    expect(measureImage({ width: info.width, height: info.height, data }).pixelSize).toBe(4);
  });

  it('sees through JPEG noise', async () => {
    const big = await resize(sprite(), 128, 128, 'nearest');
    const jpeg = await sharp(big.data, { raw: { width: 128, height: 128, channels: 4 } }).flatten({ background: '#808080' }).jpeg({ quality: 92 }).toBuffer();
    const { data, info } = await sharp(jpeg).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    expect(measureImage({ width: info.width, height: info.height, data })).toMatchObject({ pixelSize: 4, pixelArt: true });
  });

  it('takes art with few colours and hard edges as drawn at its own size', () => {
    expect(measureImage(sprite())).toMatchObject({ pixelSize: 1, pixelArt: true });
  });

  it('finds no grid in painted art', () => {
    const m = measureImage(paintedImage(256));
    expect(m).toMatchObject({ pixelSize: 1, pixelArt: false });
    expect(m.colours).toBeGreaterThan(1000);
  });

  it("doesn't read a grid into a plain shape", () => {
    const img = blank(64, 64);
    fillRect(img, 16, 16, 32, 32, [200, 60, 60]);
    expect(measureImage(img).pixelSize).toBe(1);
  });
});

describe('style_guide_derive', () => {
  it('applies the palette, references and scaling, and leaves the words alone', async () => {
    const p = project('pixel');
    p.updateStyleGuide({ promptPrefix: 'keep me', negative: ['text'] });
    const file = await save(p, 'look.png', paintedImage(128));
    const r = await deriveStyle(p, { files: [file], maxColors: 8 });
    const style = p.styleGuide();
    expect(r.pixelArt).toBe(false);
    expect(style).toMatchObject({
      render: 'painted',
      resolution: { workingScale: 2, downscaleKernel: 'lanczos3' },
      promptPrefix: 'keep me',
      negative: ['text'],
      palette: { file: 'palette.hex' },
      references: ['refs/look.png'],
    });
    expect(style.providerStyle.pixellab.colorImage).toBe('palette.png');
    expect(readPaletteFile(path.join(p.styleDir, 'palette.hex'))).toHaveLength(8);
    expect(fs.existsSync(path.join(p.styleDir, 'refs', 'look.png'))).toBe(true);
    expect(p.provenance().at(-1)).toMatchObject({ op: 'style_guide_derive', affectsExport: false });
  });

  it('sets a painted project to pixels from pixel art', async () => {
    const p = project('painted');
    const r = await deriveStyle(p, { files: [await save(p, 'pixels.png', await resize(sprite(), 96, 96, 'nearest'))] });
    expect(r.images[0].pixelSize).toBe(3);
    expect(p.styleGuide()).toMatchObject({ render: 'pixel', resolution: { workingScale: 1, downscaleKernel: 'nearest' } });
  });

  it('keeps a smooth style that eyes would have to tell apart', async () => {
    const p = project('painted');
    p.updateStyleGuide({ render: 'prerendered-3d', resolution: { workingScale: 3 } });
    await deriveStyle(p, { files: [await save(p, 'look.png', paintedImage(64))] });
    expect(p.styleGuide()).toMatchObject({ render: 'prerendered-3d', resolution: { workingScale: 3 } });
  });

  it('leaves scaling alone once frames depend on it', async () => {
    const p = project('pixel');
    p.createAsset({ id: 'hero', description: 'x', canvas: { width: 32, height: 32 }, directions: '1' });
    p.writeFrames('hero', 'raw', 'stand', 'default', [await encode(sprite())]);
    const r = await deriveStyle(p, { files: [await save(p, 'look.png', paintedImage(64))] });
    expect(p.styleGuide().render).toBe('pixel');
    expect(r.notApplied.join()).toMatch(/hero already have frames/);
    expect(r.applied.join()).toMatch(/palette/);
  });

  it("doesn't choose when the images disagree", async () => {
    const p = project('pixel');
    const r = await deriveStyle(p, { files: [await save(p, 'a.png', paintedImage(64)), await save(p, 'b.png', sprite())] });
    expect(r.pixelArt).toBeUndefined();
    expect(p.styleGuide().render).toBe('pixel');
    expect(p.styleGuide().references).toEqual(['refs/a.png', 'refs/b.png']);
    expect(r.notApplied.join()).toMatch(/disagree/);
  });

  it('works from the references already in the style guide', async () => {
    const p = project('painted');
    fs.mkdirSync(path.join(p.styleDir, 'refs'), { recursive: true });
    fs.writeFileSync(path.join(p.styleDir, 'refs', 'look.png'), await encode(paintedImage(64)));
    p.updateStyleGuide({ references: ['refs/look.png'] });
    await deriveStyle(p, {});
    expect(p.styleGuide().references).toEqual(['refs/look.png']);
    expect(p.styleGuide().palette.file).toBe('palette.hex');
  });

  it('writes nothing in a dry run', async () => {
    const p = project('pixel');
    const before = fs.readFileSync(p.styleGuideFile, 'utf8');
    const r = await deriveStyle(p, { files: [await save(p, 'look.png', paintedImage(64))], dryRun: true });
    expect(r.images[0].pixelArt).toBe(false);
    expect(r.notApplied.join()).toMatch(/dry run/);
    expect(fs.readFileSync(p.styleGuideFile, 'utf8')).toBe(before);
    expect(fs.existsSync(path.join(p.styleDir, 'palette.hex'))).toBe(false);
  });

  it('refuses to overwrite a different reference, and needs images', async () => {
    const p = project('pixel');
    await expect(deriveStyle(p, {})).rejects.toThrow(/no references/);
    await expect(deriveStyle(p, { files: ['in/none.png'] })).rejects.toThrow(/No file/);
    fs.mkdirSync(path.join(p.styleDir, 'refs'), { recursive: true });
    fs.writeFileSync(path.join(p.styleDir, 'refs', 'look.png'), await encode(sprite()));
    await expect(deriveStyle(p, { files: [await save(p, 'look.png', paintedImage(64))] })).rejects.toThrow(/different image/);
  });
});
