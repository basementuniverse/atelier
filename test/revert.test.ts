import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { Project } from '../src/core/project.js';
import { Providers } from '../src/providers/registry.js';
import { editImage, generateImage, generateRotation } from '../src/core/generate.js';
import { animateFromPrompt, normaliseAsset, retimeAnimation } from '../src/core/ops.js';
import { listGenerations, revertAsset } from '../src/core/revert.js';
import { setPixelate } from '../src/core/pixelate.js';
import { exportAsset } from '../src/export/export.js';
import { blank, encode } from '../src/image/raw.js';
import { fillRect, tempDir } from './helpers.js';
import { fakeLudo } from './fakes.js';
import { figurePng } from './helpers.js';
import type { PendingOp } from '../src/core/db.js';

function setup() {
  const project = new Project(tempDir());
  project.init({ render: 'painted' });
  project.createAsset({ id: 'hero', description: 'fox', canvas: { width: 64, height: 64 }, directions: '4' });
  const ludo = fakeLudo({ imageSize: 128 });
  return { project, providers: Providers.of({ ludo: ludo.client }) };
}

async function square(size: number, colour: [number, number, number]) {
  const img = blank(size, size);
  fillRect(img, 4, 4, size - 8, size - 8, colour);
  return encode(img);
}

const hashes = (dir: string) =>
  fs.existsSync(dir)
    ? Object.fromEntries(
        fs
          .readdirSync(dir, { recursive: true, withFileTypes: true })
          .filter(e => e.isFile())
          .map(e => path.join(e.parentPath, e.name))
          .map(f => [f, crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex')])
      )
    : {};

const rawOf = (project: Project, anim: string, dir: string) => project.listFrameFiles('hero', 'raw', anim, dir).map(f => fs.readFileSync(f));

/** A finished generation as its importer left it, for providers with no fake here */
function saved(project: Project, assetId: string, op: Partial<PendingOp> & Pick<PendingOp, 'id' | 'kind'>, files: Record<string, Buffer>) {
  for (const [name, png] of Object.entries(files)) {
    fs.mkdirSync(project.sourcesDir(assetId, op.id), { recursive: true });
    fs.writeFileSync(path.join(project.sourcesDir(assetId, op.id), name), png);
  }
  project.db().putJob(assetId, { provider: 'pixellab', createdAt: new Date().toISOString(), jobs: [], request: {}, ...op }, 'done');
  project.record({ id: op.id, assetId, op: 'generate', provider: 'pixellab' });
}

describe('asset_revert', () => {
  it('puts a still back from sources/, normalises it, and leaves sources/ alone', async () => {
    const { project, providers } = setup();
    const first = await generateImage(project, providers, { assetId: 'hero', animation: 'stand', direction: 's', timeoutSec: 5 });
    const original = rawOf(project, 'stand', 's');
    await normaliseAsset(project, { assetId: 'hero' });
    project.writeFrames('hero', 'raw', 'stand', 's', [await square(64, [255, 0, 0])]);
    await normaliseAsset(project, { assetId: 'hero' });
    const sources = hashes(path.join(project.assetDir('hero'), 'sources'));

    const r = await revertAsset(project, { assetId: 'hero', genId: first.done[0] });
    expect(r).toMatchObject({ restored: ['stand/s'], renormalised: ['stand'] });
    expect(rawOf(project, 'stand', 's')[0].equals(original[0])).toBe(true);
    expect(hashes(path.join(project.assetDir('hero'), 'sources'))).toEqual(sources);
    expect(project.provenance('hero').map(e => e.op)).toContain('asset_revert');
  });

  it('counts as a change to the export', async () => {
    const { project, providers } = setup();
    const first = await generateImage(project, providers, { assetId: 'hero', animation: 'stand', direction: 's', timeoutSec: 5 });
    await normaliseAsset(project, { assetId: 'hero' });
    await exportAsset(project, 'hero');
    await revertAsset(project, { assetId: 'hero', genId: first.done[0] });
    expect(project.exportState('hero')).toMatchObject({ stale: true });
  });

  it('lists what can be restored, newest first', async () => {
    const { project, providers } = setup();
    await generateImage(project, providers, { assetId: 'hero', animation: 'stand', direction: 's', timeoutSec: 5 });
    await generateRotation(project, providers, { assetId: 'hero', timeoutSec: 5 });
    saved(project, 'hero', { id: 'gen_depth', kind: 'depth' }, { 'depth.png': await square(8, [1, 2, 3]) });
    const list = listGenerations(project, 'hero');
    expect(list.map(g => g.op)).toEqual(['generate_rotation', 'generate_image']);
    expect(list[0].restores).toEqual(expect.arrayContaining(['stand/w', 'stand/n']));
    expect(list[1].restores).toEqual(['stand/s']);
  });

  it('restores rotations to their directions, and their flips', async () => {
    const { project, providers } = setup();
    await generateImage(project, providers, { assetId: 'hero', animation: 'stand', direction: 's', timeoutSec: 5 });
    const turn = await generateRotation(project, providers, { assetId: 'hero', timeoutSec: 5 });
    const w = rawOf(project, 'stand', 'w');
    const e = rawOf(project, 'stand', 'e');
    project.writeFrames('hero', 'raw', 'stand', 'w', [await square(64, [255, 0, 0])]);
    project.writeFrames('hero', 'raw', 'stand', 'e', [await square(64, [0, 255, 0])]);
    const r = await revertAsset(project, { assetId: 'hero', genId: turn.done[0] });
    expect(r.restored).toContain('stand/w');
    expect(rawOf(project, 'stand', 'w')[0].equals(w[0])).toBe(true);
    expect(rawOf(project, 'stand', 'e')[0].equals(e[0])).toBe(true);
  });

  it('cuts a sprite sheet up again, and says what it undid', async () => {
    const { project, providers } = setup();
    await generateImage(project, providers, { assetId: 'hero', animation: 'stand', direction: 's', timeoutSec: 5 });
    await generateRotation(project, providers, { assetId: 'hero', timeoutSec: 5 });
    const walk = await animateFromPrompt(project, providers, { assetId: 'hero', animation: 'walk', action: 'walking', directions: ['s'], timeoutSec: 5 });
    const original = rawOf(project, 'walk', 's');
    expect(original.length).toBeGreaterThan(2);
    await retimeAnimation(project, { assetId: 'hero', animation: 'walk', frames: 2 });
    expect(project.asset('hero').animations.walk.frames).toBe(2);

    const r = await revertAsset(project, { assetId: 'hero', genId: walk.done[0] });
    expect(project.asset('hero').animations.walk.frames).toBe(original.length);
    expect(rawOf(project, 'walk', 's').map(b => b.length)).toEqual(original.map(b => b.length));
    expect(r.warnings.join()).toMatch(/animate_retime/);
  });

  it('warns only about local work on the animations it restored', async () => {
    const { project, providers } = setup();
    const still = await generateImage(project, providers, { assetId: 'hero', animation: 'stand', direction: 's', timeoutSec: 5 });
    project.record({ assetId: 'hero', op: 'clean_strays', note: 'walk/s: 3 px in frame(s) 1' });
    expect((await revertAsset(project, { assetId: 'hero', genId: still.done[0] })).warnings.join()).not.toMatch(/clean_strays/);
    project.record({ assetId: 'hero', op: 'clean_strays', note: 'walk/s: 3 px in frame(s) 1; stand/s: 2 px in frame(s) 1' });
    expect((await revertAsset(project, { assetId: 'hero', genId: still.done[0] })).warnings.join()).toMatch(/clean_strays/);
  });

  it('restores one edited frame without touching the others', async () => {
    const { project, providers } = setup();
    // framed as the fake edits come back (a figure half the canvas), so the edit is put back on the frame
    project.writeFrames('hero', 'raw', 'walk', 's', [await figurePng({ size: 32, canvas: 64, colour: [10, 10, 200] }), await figurePng({ size: 32, canvas: 64, colour: [10, 200, 10] })]);
    project.updateAsset('hero', { animations: { walk: { frames: 2, fps: 8 } } });
    const before = rawOf(project, 'walk', 's');
    const edit = await editImage(project, providers, { assetId: 'hero', animation: 'walk', direction: 's', frame: 2, prompt: 'hat', timeoutSec: 5 });
    expect(edit.warnings.join()).not.toMatch(/redrew the figure/);
    const edited = rawOf(project, 'walk', 's');
    expect(edited[1].equals(before[1])).toBe(false);
    project.writeFrames('hero', 'raw', 'walk', 's', [await square(64, [200, 0, 0]), await square(64, [200, 200, 0])]);
    const r = await revertAsset(project, { assetId: 'hero', genId: edit.done[0] });
    expect(r.restored).toEqual(['walk/s frame 2']);
    const now = rawOf(project, 'walk', 's');
    expect(now).toHaveLength(2);
    expect(now[1].equals(edited[1])).toBe(true);
    expect(now[0].equals(edited[0])).toBe(false);
  });

  it('needs an index for a set of candidates', async () => {
    const { project, providers } = setup();
    const set = await generateImage(project, providers, { assetId: 'hero', n: 2, candidates: true, animation: 'stand', direction: 's', timeoutSec: 5 });
    expect(listGenerations(project, 'hero')[0].restores[0]).toMatch(/1 of 2 candidates/);
    await expect(revertAsset(project, { assetId: 'hero', genId: set.done[0] })).rejects.toThrow(/index/);
    await revertAsset(project, { assetId: 'hero', genId: set.done[0], index: 2 });
    expect(rawOf(project, 'stand', 's')).toHaveLength(1);
  });

  it('keeps recipes: pixelate and effects are applied to what comes back', async () => {
    const { project, providers } = setup();
    const first = await generateImage(project, providers, { assetId: 'hero', animation: 'stand', direction: 's', timeoutSec: 5 });
    await setPixelate(project, { assetId: 'hero', pixelSize: 2 }, id => normaliseAsset(project, { assetId: id }));
    const frame = fs.readFileSync(project.listFrameFiles('hero', 'frames', 'stand', 's')[0]);
    project.writeFrames('hero', 'raw', 'stand', 's', [await square(64, [255, 0, 0])]);
    await normaliseAsset(project, { assetId: 'hero' });
    await revertAsset(project, { assetId: 'hero', genId: first.done[0] });
    expect(fs.readFileSync(project.listFrameFiles('hero', 'frames', 'stand', 's')[0]).equals(frame)).toBe(true);
  });

  it('warns when rest poses sat on the frames it replaced', async () => {
    const { project, providers } = setup();
    const first = await generateImage(project, providers, { assetId: 'hero', animation: 'stand', direction: 's', timeoutSec: 5 });
    project.updateAsset('hero', { rig: { skeleton: 'humanoid', rest: { s: { animation: 'stand', size: { width: 64, height: 64 }, joints: {}, source: 'fit' } } } });
    expect((await revertAsset(project, { assetId: 'hero', genId: first.done[0] })).warnings.join()).toMatch(/rest poses of s/);
  });

  it('restores a PixelLab character and draws later animations from it', async () => {
    const { project } = setup();
    project.updateAsset('hero', { provider: { pixellab: { characterId: 'newer' } } });
    saved(project, 'hero', { id: 'gen_char', kind: 'character', characterId: 'older', animation: 'stand' }, {
      'south.png': await square(64, [1, 2, 3]),
      'west.png': await square(64, [4, 5, 6]),
      'north.png': await square(64, [7, 8, 9]),
      'east.png': await square(64, [10, 11, 12]),
    });
    const r = await revertAsset(project, { assetId: 'hero', genId: 'gen_char' });
    expect(r.restored.sort()).toEqual(['stand/e', 'stand/n', 'stand/s', 'stand/w']);
    expect(project.asset('hero').provider.pixellab?.characterId).toBe('older');
    // e flips w, as it did: the real view goes to unmirrored/
    expect(project.listFrameFiles('hero', 'unmirrored', 'stand', 'e')).toHaveLength(1);
    expect(rawOf(project, 'stand', 'e')).toHaveLength(1);
  });

  it('restores PixelLab animation frames in order', async () => {
    const { project } = setup();
    const a = await square(64, [1, 2, 3]);
    const b = await square(64, [200, 2, 3]);
    project.updateAsset('hero', { animations: { walk: { frames: 8, fps: 10 } } });
    saved(project, 'hero', { id: 'gen_walk', kind: 'animation', animation: 'walk' }, { 'south-west-001.png': a, 'south-west-002.png': b, 'west-001.png': a, 'west-002.png': b });
    project.updateAsset('hero', { directions: ['s', 'sw', 'w', 'n', 'e'] });
    const r = await revertAsset(project, { assetId: 'hero', genId: 'gen_walk' });
    expect(r.restored.sort()).toEqual(['walk/sw', 'walk/w']);
    expect(rawOf(project, 'walk', 'w').map(f => f.equals(a))).toEqual([true, false]);
    expect(rawOf(project, 'walk', 'sw')[1].equals(b)).toBe(true);
    expect(project.asset('hero').animations.walk.frames).toBe(2);
  });

  it('restores a tileset, keeping its corners and fields', async () => {
    const project = new Project(tempDir());
    project.init({ render: 'pixel' });
    project.createAsset({ id: 'ground', description: 'x', kind: 'tileset', canvas: { width: 16, height: 16 }, directions: ['default'] });
    const corners = { NW: 'water', NE: 'water', SW: 'sand', SE: 'sand' };
    project.updateAsset('ground', { tileset: { alignment: 'center', tiles: { 'water-sand-0011': { corners, fields: { solid: true } } }, provider: {} } });
    project.writeFrames('ground', 'raw', 'water-sand-0011', 'default', [await square(16, [9, 9, 9])]);
    const png = await square(16, [10, 200, 90]);
    saved(project, 'ground', { id: 'gen_tiles', kind: 'tileset', target: { stage: 'raw' } }, { 'water-sand-0011.png': png, 'water.png': await square(16, [1, 1, 200]) });
    const r = await revertAsset(project, { assetId: 'ground', genId: 'gen_tiles' });
    expect(r.restored).toEqual(['2 tiles']);
    expect(fs.readFileSync(project.listFrameFiles('ground', 'raw', 'water-sand-0011', 'default')[0]).equals(png)).toBe(true);
    expect(project.asset('ground').tileset!.tiles['water-sand-0011']).toMatchObject({ corners, fields: { solid: true } });
    expect(project.listFrameFiles('ground', 'raw', 'water', 'default')).toHaveLength(1);
  });

  it('refuses what it cannot restore', async () => {
    const { project, providers } = setup();
    project.createAsset({ id: 'crate', description: 'x', canvas: { width: 32, height: 32 }, directions: '1' });
    const first = await generateImage(project, providers, { assetId: 'hero', animation: 'stand', direction: 's', timeoutSec: 5 });
    await expect(revertAsset(project, { assetId: 'hero', genId: 'gen_nope' })).rejects.toThrow(/no generation/);
    await expect(revertAsset(project, { assetId: 'crate', genId: first.done[0] })).rejects.toThrow(/no generation/);
    saved(project, 'hero', { id: 'gen_layers', kind: 'layers' }, { 'layer-01.png': await square(8, [1, 2, 3]) });
    await expect(revertAsset(project, { assetId: 'hero', genId: 'gen_layers' })).rejects.toThrow(/no frames/);
    project.db().setJobStatus(first.done[0], 'failed', 'x');
    await expect(revertAsset(project, { assetId: 'hero', genId: first.done[0] })).rejects.toThrow(/failed/);
  });
});
