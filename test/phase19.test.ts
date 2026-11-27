import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { Project } from '../src/core/project.js';
import { importFrames, normaliseAsset } from '../src/core/ops.js';
import { collisionItem, computeAnimationCollision, mirrorShape, setEffect } from '../src/core/effects.js';
import { exportAsset } from '../src/export/export.js';
import { tempDir, walkFrames } from './helpers.js';

async function walker() {
  const project = new Project(tempDir());
  project.init({ name: 'p19', render: 'pixel' });
  project.createAsset({ id: 'hero', description: 'hero', canvas: { width: 32, height: 32 }, directions: '4' });
  const frames = await walkFrames(4, 32);
  fs.mkdirSync(path.join(project.root, 'in'));
  frames.forEach((b, i) => fs.writeFileSync(path.join(project.root, 'in', `${i}.png`), b));
  for (const dir of ['s', 'w', 'n']) await importFrames(project, { assetId: 'hero', animation: 'walk', direction: dir, files: frames.map((_, i) => `in/${i}.png`) });
  await importFrames(project, { assetId: 'hero', animation: 'stand', direction: 's', files: ['in/0.png'] });
  await normaliseAsset(project, { assetId: 'hero' });
  return project;
}

const readItem = (project: Project, name: string) => {
  const content = JSON.parse(fs.readFileSync(path.join(project.exportDir(), 'hero', 'hero.content.json'), 'utf8'));
  return (content.items ?? content).find((i: { name: string }) => i.name === name);
};

describe('collision per animation and direction', () => {
  it('mirrors a shape about the pivot column as flipped frames are', () => {
    expect(mirrorShape({ type: 'rect', x: 10, y: 4, width: 6, height: 8 }, 16)).toEqual({ type: 'rect', x: 17, y: 4, width: 6, height: 8 });
    expect(mirrorShape({ type: 'circle', x: 10, y: 4, radius: 3 }, 16)).toMatchObject({ x: 23 });
    const poly = mirrorShape({ type: 'polygon', points: [{ x: 10, y: 0 }, { x: 12, y: 5 }, { x: 8, y: 5 }] }, 16);
    expect(poly).toEqual({ type: 'polygon', points: [{ x: 25, y: 5 }, { x: 21, y: 5 }, { x: 23, y: 0 }] });
  });

  it('measures one shape per direction on chosen frames, and exports it beside the asset\'s', async () => {
    const p = await walker();
    const c = await computeAnimationCollision(p, { assetId: 'hero', shape: 'box', animation: 'walk', perDirection: true, frames: [3, 1] });
    expect(c.frames).toEqual([1, 3]);
    expect(Object.keys(c.directions!).sort()).toEqual(['e', 'n', 's', 'w']);
    // e is w flipped
    expect(c.directions!.e).toEqual(mirrorShape(c.directions!.w, p.asset('hero').pivot.x));
    p.replaceAsset('hero', a => void ((a.collision = { type: 'rect', x: 10, y: 20, width: 12, height: 8 }), (a.collisions = { walk: c })), 'test');
    const item = collisionItem(p.asset('hero'))!;
    // the asset's own shape stays where games read it, relative to the pivot
    expect(item).toMatchObject({ type: 'rect', x: 10 - p.asset('hero').pivot.x });
    expect((item.animations as any).walk.frames).toEqual([0, 2]);
    expect((item.animations as any).walk.directions.s.type).toBe('rect');
    await exportAsset(p, 'hero');
    expect(readItem(p, 'hero-collision').args[0].animations.walk.directions.e).toBeTruthy();
  });

  it('keeps one shape for every direction without perDirection, and refuses an unnormalised animation', async () => {
    const p = await walker();
    const c = await computeAnimationCollision(p, { assetId: 'hero', shape: 'feet', animation: 'stand' });
    expect(c.shape?.type).toBe('rect');
    expect(c.directions).toBeUndefined();
    await expect(computeAnimationCollision(p, { assetId: 'hero', shape: 'box', animation: 'jump' })).rejects.toThrow(/normalise/);
  });
});

describe('hit flashes on chosen frames', () => {
  it('keeps only the frames asked for, and says which source frame each is', async () => {
    const p = await walker();
    const normalise = (id: string) => normaliseAsset(p, { assetId: id });
    await setEffect(p, { assetId: 'hero', as: 'variant', effect: { type: 'hit_flash', colour: '#ffffff', strength: 1 }, animations: ['walk'], frames: [4, 2, 9] }, normalise);
    expect(p.listFrameFiles('hero', 'frames', 'walk-hit', 's')).toHaveLength(2);
    expect(p.asset('hero').animations['walk-hit']).toMatchObject({ frames: 2, derived: { from: 'walk', variant: 'hit', frames: [2, 4] } });
    await exportAsset(p, 'hero');
    expect(readItem(p, 'hero-variant-frames').args[0]).toEqual({ 'walk-hit': { from: 'walk', frames: [1, 3] } });
    // per animation: one not named keeps every frame
    await setEffect(p, { assetId: 'hero', as: 'variant', name: 'hit', effect: { type: 'hit_flash', colour: '#ffffff', strength: 1 }, frames: { walk: [1] } }, normalise);
    expect(p.listFrameFiles('hero', 'frames', 'walk-hit', 'w')).toHaveLength(1);
    expect(p.listFrameFiles('hero', 'frames', 'stand-hit', 's')).toHaveLength(1);
    expect(p.asset('hero').animations['stand-hit'].derived?.frames).toBeUndefined();
    // all frames again: the list goes
    await setEffect(p, { assetId: 'hero', as: 'variant', name: 'hit', effect: { type: 'hit_flash', colour: '#ffffff', strength: 1 } }, normalise);
    expect(p.listFrameFiles('hero', 'frames', 'walk-hit', 's')).toHaveLength(4);
    expect(p.asset('hero').animations['walk-hit'].derived?.frames).toBeUndefined();
  });
});
