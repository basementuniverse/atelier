import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { Project } from '../src/core/project.js';
import { importFrames, normaliseAsset } from '../src/core/ops.js';
import { exportAsset, frameImageName } from '../src/export/export.js';
import { assembleGrid } from '../src/image/sheet.js';
import { decode } from '../src/image/raw.js';
import { figurePng, tempDir, walkFrames } from './helpers.js';

/** Mirrors texture-atlas's getRepeatingRegionName + the content processor's prefixing */
function atlasNames(atlasName: string, regions: Record<string, any>): string[] {
  const out: string[] = [];
  for (const [name, r] of Object.entries(regions)) {
    if (r.repeat) {
      for (let n = 1; n <= r.repeat; n++) {
        out.push(`${atlasName}_${(r.repeatNameFormat ?? '{name}-{n}').replace('{name}', name).replace('{n}', String(n))}`);
      }
    } else out.push(`${atlasName}_${name}`);
  }
  return out;
}

async function setup() {
  const root = tempDir();
  const project = new Project(root);
  project.init({ name: 'demo' });
  project.createAsset({ id: 'hero', description: 'test', canvas: { width: 32, height: 32 }, directions: '4' });
  const dir = path.join(root, 'incoming');
  fs.mkdirSync(dir);
  const write = (name: string, b: Buffer) => {
    fs.writeFileSync(path.join(dir, name), b);
    return `incoming/${name}`;
  };
  // stand: one frame per generated direction
  for (const d of ['s', 'w', 'n']) {
    await importFrames(project, { assetId: 'hero', animation: 'stand', direction: d, files: [write(`stand-${d}.png`, await figurePng({ size: 40, facing: 'left' }))] });
  }
  // walk: a 6-frame sheet for s, files for w
  const walk = await walkFrames(6, 40);
  const sheet = await assembleGrid([walk], { width: 40, height: 40 });
  fs.writeFileSync(path.join(dir, 'walk-s.png'), sheet.png);
  await importFrames(project, { assetId: 'hero', animation: 'walk', direction: 's', sheet: { file: 'incoming/walk-s.png', columns: 6 }, fps: 12 });
  await importFrames(project, { assetId: 'hero', animation: 'walk', direction: 'w', files: walk.map((b, i) => write(`walk-w-${i}.png`, b)) });
  return project;
}

describe('export_asset', () => {
  it('writes a sheet, a content list the packages can load, and a preview', async () => {
    const project = await setup();
    await normaliseAsset(project, { assetId: 'hero' });
    const r = await exportAsset(project, 'hero');

    const sheet = await decode(r.sheet);
    // rows: stand × (s, w, n, e) + walk × (s, w, e) — walk has no 'n'
    expect(r.size).toMatchObject({ columns: 6, rows: 7 });
    expect([sheet.width, sheet.height]).toEqual([6 * 32, 7 * 32]);
    expect(r.warnings.join(' ')).toMatch(/"walk" is missing directions: n/);

    const items = JSON.parse(fs.readFileSync(r.content, 'utf8'));
    expect(items.map((i: any) => i.name)).toEqual(['hero-sheet', 'hero-atlas', 'hero-sprite']);
    expect(items[0]).toEqual({ name: 'hero-sheet', type: 'image', args: ['./art/exports/hero/hero.png'] });
    expect(items[1].processors).toEqual([{ name: 'textureAtlas', args: ['hero-sheet'] }]);
    expect(items[2].processors).toEqual([{ name: 'sprite' }]);

    const atlas = items[1].args[0];
    expect(atlas).toMatchObject({ relative: true, width: 6, height: 7 });
    const available = new Set(atlasNames('hero-atlas', atlas.regions));

    const sprite = items[2].args[0];
    expect(sprite).toMatchObject({
      size: { x: 32, y: 32 },
      origin: project.asset('hero').pivot,
      directions: ['s', 'w', 'n', 'e'],
      defaultDirection: 's',
      defaultAnimation: 'stand',
    });
    expect(sprite.animations.walk.s).toMatchObject({ name: 'walk', frameCount: 6, frameRate: 12, mode: 'repeat' });
    // every image name the sprite asks for exists after the atlas processor runs
    for (const anim of Object.values<any>(sprite.animations)) {
      for (const dir of Object.values<any>(anim)) {
        for (const name of dir.imageNames) expect(available.has(name)).toBe(true);
      }
    }
    expect(sprite.animations.stand.s.imageNames).toEqual(['hero-atlas_stand_s']);
    expect(frameImageName('hero', 'walk', 'e', 2, 6)).toBe('hero-atlas_walk_e-3');

    const html = fs.readFileSync(r.preview, 'utf8');
    expect(html).toContain('./hero.png');
    expect(html).toContain('textureAtlasContentProcessor');
  });

  it('honours configured processor names and image prefix', async () => {
    const project = await setup();
    const cfg = JSON.parse(fs.readFileSync(project.configFile, 'utf8'));
    cfg.export = { imageUrlPrefix: 'assets/gfx', processors: { textureAtlas: 'atlas', sprite: 'spriteOptions' } };
    fs.writeFileSync(project.configFile, JSON.stringify(cfg));
    await normaliseAsset(project, { assetId: 'hero' });
    const r = await exportAsset(project, 'hero');
    expect(r.items[0].args).toEqual(['assets/gfx/hero/hero.png']);
    expect(r.items[1].processors![0].name).toBe('atlas');
    expect(r.items[2].processors![0].name).toBe('spriteOptions');
  });

  it('refuses to export before normalising', async () => {
    const project = await setup();
    await expect(exportAsset(project, 'hero')).rejects.toThrow(/normalise/);
  });
});
