import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { Project } from '../src/core/project.js';
import { importFrames, normaliseAsset } from '../src/core/ops.js';
import { exportAsset } from '../src/export/export.js';
import { contactSheet } from '../src/image/sheet.js';
import { decode } from '../src/image/raw.js';
import { figurePng, tempDir, walkFrames } from './helpers.js';

async function exported() {
  const project = new Project(tempDir());
  project.init({ render: 'painted' });
  project.createAsset({ id: 'hero', description: 'x', canvas: { width: 32, height: 32 }, directions: '1' });
  const frames = await walkFrames(4, 32);
  fs.mkdirSync(path.join(project.root, 'in'));
  frames.forEach((b, i) => fs.writeFileSync(path.join(project.root, 'in', `${i}.png`), b));
  await importFrames(project, { assetId: 'hero', animation: 'walk', direction: 'default', files: frames.map((_, i) => `in/${i}.png`) });
  await normaliseAsset(project, { assetId: 'hero' });
  await exportAsset(project, 'hero');
  return project;
}

describe('asset history', () => {
  it('records edits only when something changed', async () => {
    const project = await exported();
    const before = project.provenance('hero').length;
    expect(project.editAsset('hero', { status: 'draft' }, 'asset_update').changed).toEqual([]);
    expect(project.provenance('hero')).toHaveLength(before);
    const r = project.editAsset('hero', { canvas: { width: 32, height: 40 } }, 'asset_update');
    expect(r.changed).toEqual(['canvas.height']);
    expect(project.provenance('hero').at(-1)).toMatchObject({ op: 'asset_update', note: 'canvas.height' });
  });

  it('flags exports that are behind the asset', async () => {
    const project = await exported();
    expect(project.exportState('hero')).toMatchObject({ exported: true, stale: false });
    // approving or noting things doesn't change the export
    project.editAsset('hero', { status: 'approved', reviewNotes: 'nice', animations: { walk: { contacts: [0, 2] } } }, 'web_edit');
    expect(project.exportState('hero')).toMatchObject({ stale: false });
    project.editAsset('hero', { animations: { walk: { fps: 8 } } }, 'web_edit');
    const state = project.exportState('hero');
    expect(state).toMatchObject({ stale: true, changesSince: ['web_edit (animations.walk.fps)'] });
    await exportAsset(project, 'hero');
    expect(project.exportState('hero')).toMatchObject({ stale: false });
  });
});

describe('painted previews', () => {
  it('scales painted frames smoothly and pixel art with hard edges', async () => {
    const frame = await figurePng({ size: 16 });
    const colours = async (smooth: boolean) => {
      const img = await decode(await contactSheet([{ label: 'x', frames: [frame] }], { maxWidth: 400, smooth }));
      const seen = new Set<string>();
      for (let i = 0; i < img.data.length; i += 4) seen.add(img.data.subarray(i, i + 3).join(','));
      return seen.size;
    };
    // smoothing blends edges into new in-between colours
    expect(await colours(true)).toBeGreaterThan((await colours(false)) + 20);
  });

  it('writes a preview page that smooths painted art', async () => {
    const project = await exported();
    const html = fs.readFileSync(path.join(project.exportDir(), 'hero', 'hero.preview.html'), 'utf8');
    expect(html).toContain('ctx.imageSmoothingEnabled = true');
    expect(html).not.toContain('image-rendering: pixelated');
  });
});
