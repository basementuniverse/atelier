import { describe, expect, it } from 'vitest';
import { Project } from '../src/core/project.js';
import { setAttachmentKeyframes, exportKeyframes } from '../src/core/attachments.js';
import { normaliseAsset } from '../src/core/ops.js';
import { createSkeleton, estimateRest } from '../src/core/rig.js';
import { exportAsset } from '../src/export/export.js';
import { Providers } from '../src/providers/registry.js';
import { setEffect } from '../src/core/effects.js';
import { tempDir, walkFrames } from './helpers.js';

async function walker() {
  const project = new Project(tempDir());
  project.init({ name: 'attach' });
  project.createAsset({ id: 'hero', kind: 'character', description: 'd', canvas: { width: 64, height: 64 }, directions: ['s', 'w', 'e'], mirror: { e: 'w' } });
  for (const d of ['s', 'w']) project.writeFrames('hero', 'raw', 'walk', d, await walkFrames(8, 64));
  project.updateAsset('hero', { animations: { walk: { frames: 8, fps: 10, mode: 'repeat' } } });
  await normaliseAsset(project, { assetId: 'hero' });
  return project;
}

describe('per-frame attachment points', () => {
  it('keeps keyframes by hand, adds the point, and exports them as offsets from the pivot, flips mirrored', async () => {
    const project = await walker();
    const r = await setAttachmentKeyframes(project, {
      assetId: 'hero',
      point: 'hand',
      animation: 'walk',
      directions: ['w'],
      keyframes: [
        { frame: 5, x: 20, y: 40 },
        { frame: 1, x: 24, y: 38 },
      ],
    });
    expect(r.asset.animations.walk.attachments).toEqual({ w: { hand: [{ frame: 0, x: 24, y: 38 }, { frame: 4, x: 20, y: 40 }] } });
    expect(r.asset.attachmentPoints.hand).toEqual({ x: 24, y: 38 });
    const { x: px, y: py } = r.asset.pivot;
    expect(exportKeyframes(r.asset, 'walk', 'w')).toEqual({ hand: [{ frame: 0, offset: { x: 24 - px, y: 38 - py } }, { frame: 4, offset: { x: 20 - px, y: 40 - py } }] });
    // e is w flipped about the pivot column
    expect(exportKeyframes(r.asset, 'walk', 'e')).toEqual({ hand: [{ frame: 0, offset: { x: px - 24, y: 38 - py } }, { frame: 4, offset: { x: px - 20, y: 40 - py } }] });
    expect(exportKeyframes(r.asset, 'walk', 's')).toBeUndefined();

    const exp = await exportAsset(project, 'hero');
    const sprite = exp.items.find(i => i.name === 'hero-sprite')!.args[0] as any;
    expect(sprite.animations.walk.w.attachmentPointKeyframes.hand).toHaveLength(2);
    expect(sprite.animations.walk.e.attachmentPointKeyframes.hand[0].offset.x).toBe(px - 24);
    expect(sprite.animations.walk.s.attachmentPointKeyframes).toBeUndefined();
    expect(sprite.attachmentPoints).toEqual([{ name: 'hand', offset: { x: 24 - px, y: 38 - py } }]);
    expect(project.exportState('hero')).toMatchObject({ stale: false });

    // a variant plays its source's
    await setEffect(project, { assetId: 'hero', effect: { type: 'hit_flash', colour: '#ffffff', strength: 1 }, as: 'variant' }, id => normaliseAsset(project, { assetId: id }));
    expect(exportKeyframes(project.asset('hero'), 'walk-hit', 'w')).toEqual(exportKeyframes(project.asset('hero'), 'walk', 'w'));

    // off again: the point stays where it is
    const off = await setAttachmentKeyframes(project, { assetId: 'hero', point: 'hand', animation: 'walk', remove: true });
    expect(off.asset.animations.walk.attachments).toBeUndefined();
    expect(off.asset.attachmentPoints.hand).toBeDefined();
    expect(project.exportState('hero')).toMatchObject({ stale: true });
  });

  it('refuses what it can not place', async () => {
    const project = await walker();
    const base = { assetId: 'hero', point: 'hand', animation: 'walk' };
    await expect(setAttachmentKeyframes(project, { ...base, keyframes: [{ frame: 1, x: 1, y: 1 }] })).rejects.toThrow(/one direction/);
    await expect(setAttachmentKeyframes(project, { ...base, directions: ['w'], keyframes: [{ frame: 9, x: 1, y: 1 }] })).rejects.toThrow(/outside 1–8/);
    await expect(setAttachmentKeyframes(project, { ...base, directions: ['e'], keyframes: [{ frame: 1, x: 1, y: 1 }] })).rejects.toThrow(/flipped from w/);
    await expect(setAttachmentKeyframes(project, { ...base, joint: 'RIGHT ARM' })).rejects.toThrow(/wasn't drawn from a skeleton/);
  });

  it("follows a skeleton joint through an animation drawn from the skeleton's walk", async () => {
    const project = await walker();
    createSkeleton(project);
    await estimateRest(project, new Providers(), { assetId: 'hero', method: 'fit', animation: 'walk' });
    project.updateAsset('hero', { animations: { walk: { skeleton: { id: 'humanoid', animation: 'walk', pad: 0 } } } });
    const r = await setAttachmentKeyframes(project, { assetId: 'hero', point: 'hand', animation: 'walk', joint: 'RIGHT ARM', offset: { x: 0, y: 1 } });
    const keys = r.asset.animations.walk.attachments!;
    expect(Object.keys(keys).sort()).toEqual(['s', 'w']);
    // the arm swings side-on: the hand moves across the canvas, and every key is on it
    const xs = keys.w.hand.map(k => k.x);
    expect(Math.max(...xs) - Math.min(...xs)).toBeGreaterThan(2);
    for (const k of [...keys.w.hand, ...keys.s.hand]) {
      expect(k.x).toBeGreaterThanOrEqual(0);
      expect(k.x).toBeLessThan(64);
      expect(k.y).toBeGreaterThanOrEqual(0);
      expect(k.y).toBeLessThan(64);
    }
    expect(keys.w.hand[0].frame).toBe(0);
  });
});
