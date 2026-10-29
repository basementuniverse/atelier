import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { Project } from '../src/core/project.js';
import { importFrames, normaliseAsset } from '../src/core/ops.js';
import { collisionForExport, computeCollision, convexHull, paletteSwapAsset, setEffect, simplifyHull } from '../src/core/effects.js';
import { qaReport, qaWalkCycle } from '../src/core/qa.js';
import { exportAsset } from '../src/export/export.js';
import { applyEffects, dropShadow, hitFlash, outline, paletteSwap, silhouette, type EffectContext } from '../src/image/effects.js';
import { blank, decode, type Rgba } from '../src/image/raw.js';
import { fillRect, tempDir, walkFrames } from './helpers.js';

const px = (img: Rgba, x: number, y: number) => [...img.data.subarray((y * img.width + x) * 4, (y * img.width + x) * 4 + 4)];
const visible = (img: Rgba) => {
  let n = 0;
  for (let i = 3; i < img.data.length; i += 4) if (img.data[i]) n++;
  return n;
};
const ctx: EffectContext = { pixel: true, pivot: { x: 8, y: 12 }, baselineY: 12 };

function square(size = 16) {
  const img = blank(size, size);
  fillRect(img, 6, 6, 4, 4, [200, 50, 50]);
  return img;
}

describe('frame effects', () => {
  it('outlines around the sprite, with or without corners, or inside it', () => {
    const base = { type: 'outline' as const, colour: '#000000', width: 1, corners: false, inner: false };
    const plain = outline(square(), base, ctx).img;
    expect(visible(plain)).toBe(16 + 16); // 4 sides × 4 px
    expect(px(plain, 5, 6)).toEqual([0, 0, 0, 255]);
    expect(px(plain, 5, 5)[3]).toBe(0); // no corner
    expect(px(plain, 7, 7)).toEqual([200, 50, 50, 255]); // sprite untouched
    expect(visible(outline(square(), { ...base, corners: true }, ctx).img)).toBe(36);
    // a diamond of radius 2: two rings of 16 along the sides plus the 4 diagonal steps
    expect(visible(outline(square(), { ...base, width: 2 }, ctx).img)).toBe(16 + 16 + 16 + 4);
    const inner = outline(square(), { ...base, inner: true }, ctx).img;
    expect(visible(inner)).toBe(16);
    expect(px(inner, 6, 6)).toEqual([0, 0, 0, 255]);
    expect(px(inner, 7, 7)).toEqual([200, 50, 50, 255]);
    const edge = blank(8, 8);
    fillRect(edge, 0, 2, 3, 3, [1, 2, 3]);
    expect(outline(edge, base, ctx).clipped).toBe(3);
  });

  it('draws a ground shadow under the sprite, hard-edged for pixel art and soft otherwise', () => {
    const e = { type: 'drop_shadow' as const, shape: 'ellipse' as const, colour: '#000000', opacity: 0.35, width: 10, height: 4, offset: { x: 0, y: 0 } };
    const img = blank(16, 16);
    fillRect(img, 6, 4, 4, 9, [200, 50, 50]); // stands on row 12
    const pixel = dropShadow(img, e, ctx).img;
    for (let i = 3; i < pixel.data.length; i += 4) expect([0, 255]).toContain(pixel.data[i]);
    expect(px(pixel, 7, 12)).toEqual([200, 50, 50, 255]); // under the sprite
    expect(px(pixel, 4, 12)[3] + px(pixel, 5, 12)[3]).toBe(255); // checkerboard: one of two neighbours
    expect(px(pixel, 2, 12)[3]).toBe(0); // outside the ellipse
    const soft = dropShadow(img, e, { ...ctx, pixel: false }).img;
    expect(px(soft, 4, 12)[3]).toBeGreaterThan(60);
    expect(px(soft, 4, 12)[3]).toBeLessThanOrEqual(90);
    const offset = dropShadow(square(), { ...e, shape: 'offset', opacity: 1, offset: { x: 2, y: 2 } }, ctx).img;
    expect(px(offset, 11, 11)).toEqual([0, 0, 0, 255]);
    expect(px(offset, 9, 9)).toEqual([200, 50, 50, 255]);
  });

  it('flashes, silhouettes and recolours', () => {
    expect(px(hitFlash(square(), { type: 'hit_flash', colour: '#ffffff', strength: 1 }).img, 7, 7)).toEqual([255, 255, 255, 255]);
    expect(px(hitFlash(square(), { type: 'hit_flash', colour: '#ffffff', strength: 0.5 }).img, 7, 7)).toEqual([228, 153, 153, 255]);
    expect(px(silhouette(square(), { type: 'silhouette', colour: '#102030', opacity: 1 }, ctx).img, 7, 7)).toEqual([16, 32, 48, 255]);

    const shaded = blank(4, 1);
    fillRect(shaded, 0, 0, 1, 1, [200, 50, 50]);
    fillRect(shaded, 1, 0, 1, 1, [180, 40, 40]); // a darker shade of it
    fillRect(shaded, 2, 0, 1, 1, [20, 200, 20]);
    const exact = paletteSwap(shaded, { type: 'palette_swap', map: { '#c83232': '#3232c8' }, tolerance: 0 });
    expect(exact.changed).toBe(1);
    expect(px(exact.img, 1, 0)).toEqual([180, 40, 40, 255]);
    const loose = paletteSwap(shaded, { type: 'palette_swap', map: { '#c83232': '#3232c8' }, tolerance: 30 });
    expect(px(loose.img, 0, 0)).toEqual([50, 50, 200, 255]);
    expect(px(loose.img, 1, 0)).toEqual([30, 40, 190, 255]); // keeps its offset from the matched colour
    expect(px(loose.img, 2, 0)).toEqual([20, 200, 20, 255]);
    const hue = paletteSwap(shaded, { type: 'palette_swap', map: {}, tolerance: 0, hue: 120 });
    expect(px(hue.img, 0, 0)).toEqual([50, 200, 50, 255]);
  });

  it('applies effects in a fixed order: the outline never wraps the shadow', () => {
    const effects = [
      { type: 'drop_shadow' as const, shape: 'offset' as const, colour: '#000000', opacity: 1, offset: { x: 3, y: 0 } },
      { type: 'outline' as const, colour: '#ffffff', width: 1, corners: false, inner: false },
    ];
    const out = applyEffects(square(), effects, ctx).img;
    // shadow of the outlined square reaches x = 10 + 3 = 13, and nothing white is right of the shadow
    expect(px(out, 13, 7)).toEqual([0, 0, 0, 255]);
    expect(px(out, 14, 7)[3]).toBe(0);
  });
});

async function walker(render: 'pixel' | 'painted' = 'pixel') {
  const project = new Project(tempDir());
  project.init({ name: 'fx', render });
  project.createAsset({ id: 'hero', description: 'hero', canvas: { width: 32, height: 32 }, directions: '4' });
  const frames = await walkFrames(4, 32);
  fs.mkdirSync(path.join(project.root, 'in'));
  frames.forEach((b, i) => fs.writeFileSync(path.join(project.root, 'in', `${i}.png`), b));
  for (const dir of ['s', 'w', 'n']) {
    await importFrames(project, { assetId: 'hero', animation: 'walk', direction: dir, files: frames.map((_, i) => `in/${i}.png`) });
  }
  await importFrames(project, { assetId: 'hero', animation: 'stand', direction: 's', files: ['in/0.png'] });
  await normaliseAsset(project, { assetId: 'hero' });
  return project;
}

const normalise = (project: Project) => (assetId: string) => normaliseAsset(project, { assetId });

describe('asset effects', () => {
  it('bakes an outline into frames/, keeps the plain frames in base/, and survives re-normalising', async () => {
    const project = await walker();
    const plain = await decode(project.listFrameFiles('hero', 'frames', 'walk', 's')[0]);
    const r = await setEffect(project, { assetId: 'hero', as: 'bake', effect: { type: 'outline', colour: '#000000', width: 1, corners: false, inner: false } }, normalise(project));
    expect(r.renormalised).toBe(true);
    const outlined = await decode(project.listFrameFiles('hero', 'frames', 'walk', 's')[0]);
    expect(visible(outlined)).toBeGreaterThan(visible(plain));
    expect(visible(await decode(project.listFrameFiles('hero', 'base', 'walk', 's')[0]))).toBe(visible(plain));
    // the mirrored direction is outlined too
    expect(visible(await decode(project.listFrameFiles('hero', 'frames', 'walk', 'e')[0]))).toBe(visible(outlined));

    await normaliseAsset(project, { assetId: 'hero' });
    expect(visible(await decode(project.listFrameFiles('hero', 'frames', 'walk', 's')[0]))).toBe(visible(outlined));
    expect(project.provenance('hero').some(e => e.op === 'outline' && e.affectsExport !== false)).toBe(true);

    await setEffect(project, { assetId: 'hero', as: 'bake', remove: true, effect: { type: 'outline', colour: '#000000', width: 1, corners: false, inner: false } }, normalise(project));
    expect(visible(await decode(project.listFrameFiles('hero', 'frames', 'walk', 's')[0]))).toBe(visible(plain));
    expect(fs.existsSync(path.join(project.assetDir('hero'), 'base'))).toBe(false);
  });

  it('makes variant animations that export, skip walk QA, and go away with the variant', async () => {
    const project = await walker();
    await setEffect(project, { assetId: 'hero', as: 'variant', animations: ['walk'], effect: { type: 'hit_flash', colour: '#ffffff', strength: 1 } }, normalise(project));
    const asset = project.asset('hero');
    expect(asset.animations['walk-hit']).toMatchObject({ frames: 4, derived: { from: 'walk', variant: 'hit' } });
    expect(asset.animations['stand-hit']).toBeUndefined();
    const flash = await decode(project.listFrameFiles('hero', 'frames', 'walk-hit', 'e')[2]);
    const box = flash.data.findIndex((v, i) => i % 4 === 3 && v > 0);
    expect(px(flash, (box / 4) % 32, Math.floor(box / 4 / 32))).toEqual([255, 255, 255, 255]);

    const report = await qaReport(project, 'hero');
    expect(report.walk.map(w => w.animation)).not.toContain('walk-hit');
    const exported = await exportAsset(project, 'hero');
    const sprite = exported.items.find(i => i.name === 'hero-sprite')!.args[0] as any;
    expect(Object.keys(sprite.animations)).toEqual(['walk', 'stand', 'walk-hit']);
    expect(sprite.animations['walk-hit'].s.frameRate).toBe(10);

    await expect(
      setEffect(project, { assetId: 'hero', as: 'variant', name: 'hit', animations: ['walk-hit'], effect: { type: 'silhouette', colour: '#000000', opacity: 1 } }, normalise(project))
    ).rejects.toThrow(/isn't an animation/);
    project.createAsset({ id: 'clash', description: 'x', canvas: { width: 8, height: 8 }, directions: '1', animations: { walk: { frames: 1 }, 'walk-hit': { frames: 1 } } });
    await expect(setEffect(project, { assetId: 'clash', as: 'variant', effect: { type: 'hit_flash', colour: '#ffffff', strength: 1 } }, normalise(project))).rejects.toThrow(
      /would overwrite the animation "walk-hit"/
    );

    await setEffect(project, { assetId: 'hero', as: 'variant', name: 'hit', remove: true, effect: { type: 'hit_flash', colour: '#ffffff', strength: 1 } }, normalise(project));
    expect(project.asset('hero').animations['walk-hit']).toBeUndefined();
    expect(project.framesOnDisk('hero', 'frames')['walk-hit']).toBeUndefined();
  });

  it("replaces a variant whole, so an earlier effect's settings don't linger", async () => {
    const project = await walker();
    const set = (effect: any) => setEffect(project, { assetId: 'hero', as: 'variant', name: 'red', effect }, normalise(project));
    await set({ type: 'palette_swap', map: {}, tolerance: 0, hue: 90 });
    await set({ type: 'palette_swap', map: { '#3c78c8': '#c83c3c' }, tolerance: 0 });
    expect(project.asset('hero').variants.red.effect).toEqual({ type: 'palette_swap', map: { '#3c78c8': '#c83c3c' }, tolerance: 0 });
  });

  it("sizes a pixel-art ground shadow to the feet, keeps it on the canvas, and QA still finds the feet", async () => {
    const project = await walker();
    const before = await qaWalkCycle(project, { assetId: 'hero', animation: 'walk' });
    const r = await setEffect(project, { assetId: 'hero', as: 'bake', effect: { type: 'drop_shadow', shape: 'ellipse', colour: '#000000', opacity: 0.35, offset: { x: 0, y: 0 } } }, normalise(project));
    const shadow = r.asset.effects[0] as { width: number; height: number; offset: { y: number } };
    expect(shadow.width).toBeGreaterThanOrEqual(8);
    // raised so its bottom row is the canvas's last: nothing clipped
    expect(r.asset.baselineY + shadow.offset.y + Math.floor(shadow.height / 2)).toBeLessThanOrEqual(31);
    const results = await normaliseAsset(project, { assetId: 'hero' });
    expect(results.flatMap(x => x.effects ?? [])).toEqual([]);
    const after = await qaWalkCycle(project, { assetId: 'hero', animation: 'walk' });
    expect(after.map(w => w.issues)).toEqual(before.map(w => w.issues));
    const report = await qaReport(project, 'hero');
    expect(report.issues.filter(i => /soft|speck/.test(i.message))).toEqual([]);
  });

  it('makes a palette-swapped copy that normalises and exports on its own, and refreshes it', async () => {
    const project = await walker();
    const effect = { type: 'palette_swap' as const, map: { '#3c78c8': '#c83c3c' }, tolerance: 0 };
    const r = await paletteSwapAsset(project, { assetId: 'hero', newId: 'hero-red', effect }, normalise(project));
    expect(r.refreshed).toBe(false);
    expect(r.asset).toMatchObject({ derivedFrom: { assetId: 'hero' }, status: 'draft', history: expect.any(Array) });
    const red = await decode(project.listFrameFiles('hero-red', 'frames', 'walk', 's')[0]);
    const colours = new Set<string>();
    for (let i = 0; i < red.data.length; i += 4) if (red.data[i + 3]) colours.add(red.data.subarray(i, i + 3).join(','));
    expect(colours.has('200,60,60')).toBe(true);
    expect(colours.has('60,120,200')).toBe(false);
    expect((await exportAsset(project, 'hero-red')).items[0].name).toBe('hero-red-sheet');
    expect((await paletteSwapAsset(project, { assetId: 'hero', newId: 'hero-red', effect }, normalise(project))).refreshed).toBe(true);
    project.createAsset({ id: 'other', description: 'x', canvas: { width: 8, height: 8 } });
    await expect(paletteSwapAsset(project, { assetId: 'hero', newId: 'other', effect }, normalise(project))).rejects.toThrow(/isn't a palette swap/);
  });
});

describe('collision shapes', () => {
  it('fits box, feet, circle and polygon shapes to the pre-effect frames and exports them from the pivot', async () => {
    const project = await walker();
    await setEffect(project, { assetId: 'hero', as: 'bake', effect: { type: 'drop_shadow', shape: 'ellipse', colour: '#000000', opacity: 1, offset: { x: 0, y: 0 } } }, normalise(project));
    const box = await computeCollision(project, { assetId: 'hero', shape: 'box', animations: ['walk'] });
    expect(box).toMatchObject({ type: 'rect' });
    const asset = project.asset('hero');
    // the shadow (below the baseline) isn't part of it
    if (box.type === 'rect') expect(box.y + box.height - 1).toBe(asset.baselineY);
    const feet = await computeCollision(project, { assetId: 'hero', shape: 'feet', animations: ['walk'] });
    if (feet.type === 'rect' && box.type === 'rect') {
      expect(feet.y + feet.height).toBe(box.y + box.height);
      expect(feet.height).toBe(Math.round(box.height * 0.25));
    }
    const inset = await computeCollision(project, { assetId: 'hero', shape: 'box', animations: ['walk'], inset: 1 });
    if (inset.type === 'rect' && box.type === 'rect') expect(inset.width).toBe(box.width - 2);
    const circle = await computeCollision(project, { assetId: 'hero', shape: 'circle' });
    expect(circle.type).toBe('circle');
    const poly = await computeCollision(project, { assetId: 'hero', shape: 'polygon', maxPoints: 6 });
    if (poly.type === 'polygon') expect(poly.points.length).toBeLessThanOrEqual(6);

    project.replaceAsset('hero', a => void (a.collision = box), 'collision_shape');
    expect(project.exportState('hero')).toMatchObject({ exported: false });
    const exported = await exportAsset(project, 'hero');
    const item = exported.items.find(i => i.name === 'hero-collision')!;
    expect(item).toMatchObject({ type: 'json' });
    expect(item.processors).toBeUndefined();
    if (box.type === 'rect') expect(item.args[0]).toEqual({ type: 'rect', x: box.x - asset.pivot.x, y: box.y - asset.pivot.y, width: box.width, height: box.height });
    expect(fs.readFileSync(exported.preview, 'utf8')).toMatch(/hero-collision/);
    project.replaceAsset('hero', a => void (a.collision = feet), 'collision_shape');
    expect(project.exportState('hero')).toMatchObject({ stale: true });
    expect(collisionForExport(asset, { type: 'polygon', points: [{ x: 8, y: 30 }, { x: 0, y: 0 }, { x: 1, y: 1 }] }).type).toBe('polygon');
  });

  it('builds and simplifies convex hulls', () => {
    const hull = convexHull([
      { x: 0, y: 0 },
      { x: 4, y: 0 },
      { x: 4, y: 4 },
      { x: 0, y: 4 },
      { x: 2, y: 2 },
      { x: 2, y: 0 },
    ]);
    expect(hull).toHaveLength(4);
    const octagon = convexHull([...Array(8).keys()].map(i => ({ x: Math.round(10 * Math.cos((i * Math.PI) / 4)), y: Math.round(10 * Math.sin((i * Math.PI) / 4)) })));
    expect(simplifyHull(octagon, 4)).toHaveLength(4);
  });
});
