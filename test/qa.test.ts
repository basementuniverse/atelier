import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { Project } from '../src/core/project.js';
import { cleanStrays, extractPaletteTo, importFrames, normaliseAsset, previewGif, quantiseAsset, retimeAnimation } from '../src/core/ops.js';
import { hasBackdrop, qaReport, qaWalkCycle } from '../src/core/qa.js';
import { extractPalette, offPaletteRatio, quantise, readPaletteFile, type RGB } from '../src/image/palette.js';
import { blank, decode, encode } from '../src/image/raw.js';
import { figure, figurePng, fillRect, tempDir, walkFrames } from './helpers.js';

async function walkingAsset(frames: Buffer[]) {
  const project = new Project(tempDir());
  project.init({ name: 'qa' });
  project.createAsset({ id: 'hero', description: 'x', canvas: { width: 32, height: 32 }, directions: '1' });
  const dir = path.join(project.root, 'in');
  fs.mkdirSync(dir);
  const files = frames.map((b, i) => {
    fs.writeFileSync(path.join(dir, `${i}.png`), b);
    return `in/${i}.png`;
  });
  await importFrames(project, { assetId: 'hero', animation: 'walk', direction: 'default', files });
  await normaliseAsset(project, { assetId: 'hero' });
  return project;
}

describe('palette', () => {
  it('extracts at most maxColors and quantises onto them', async () => {
    const img = blank(4, 1);
    const colours: RGB[] = [
      [250, 10, 10],
      [240, 20, 15],
      [10, 10, 250],
      [20, 15, 240],
    ];
    colours.forEach((c, i) => img.data.set([...c, 255], i * 4));
    const palette = extractPalette([img], 2);
    expect(palette).toHaveLength(2);
    const q = quantise(img, palette);
    expect(offPaletteRatio(q.image, palette)).toBe(0);
    expect(q.image.data[0]).toBeGreaterThan(200); // reds stay red
    expect(q.image.data[10]).toBeGreaterThan(200); // blues stay blue
  });

  it('snaps soft alpha for pixel art', () => {
    const img = blank(2, 1);
    img.data.set([100, 100, 100, 60, 100, 100, 100, 200]);
    const q = quantise(img, [[100, 100, 100]]);
    expect([q.image.data[3], q.image.data[7]]).toEqual([0, 255]);
  });

  it('writes a palette file, applies it, and normalise enforces it', async () => {
    const project = await walkingAsset(await walkFrames(4, 32));
    const r = await extractPaletteTo(project, { assetId: 'hero', maxColors: 3, apply: true });
    expect(readPaletteFile(r.hexFile)).toHaveLength(3);
    expect(project.styleGuide().palette.file).toBe('palette.hex');
    expect(project.styleGuide().providerStyle.pixellab.colorImage).toBe('palette.png');
    project.updateStyleGuide({ palette: { enforce: 'quantise' } });
    const results = await normaliseAsset(project, { assetId: 'hero' });
    expect(results[0].palette?.changed).toBeGreaterThan(0);
    const palette = readPaletteFile(r.hexFile);
    for (const f of project.listFrameFiles('hero', 'frames', 'walk', 'default')) expect(offPaletteRatio(await decode(f), palette)).toBe(0);
    expect((await qaReport(project, 'hero')).issues.filter(i => /palette/.test(i.message))).toEqual([]);
  });

  it('quantises an asset to an extracted palette', async () => {
    const project = await walkingAsset(await walkFrames(4, 32));
    const r = await quantiseAsset(project, { assetId: 'hero', maxColors: 2 });
    expect(r.palette).toHaveLength(2);
    expect(r.frames).toBe(4);
  });
});

describe('walk-cycle QA', () => {
  it('suggests contacts and passes a clean cycle', async () => {
    const project = await walkingAsset(await walkFrames(8, 32));
    const [r] = await qaWalkCycle(project, { assetId: 'hero', animation: 'walk' });
    expect(r.frames).toBe(8);
    expect(r.contacts).toBeNull();
    expect(r.suggestedContacts.length).toBeGreaterThan(0);
    expect(r.issues.filter(i => i.level !== 'info')).toEqual([]);
  });

  it('records the contacts it suggests when none are set', async () => {
    // feet planted on frames 0 and 4; the rest bob 2px up
    const frames: Buffer[] = [];
    for (let i = 0; i < 8; i++) frames.push(await figurePng({ size: 32, phase: (i / 8) * Math.PI * 2, oy: i % 4 === 0 ? 0 : -2 }));
    const project = await walkingAsset(frames);
    const [r] = await qaWalkCycle(project, { assetId: 'hero', animation: 'walk' });
    expect(r.suggestedContacts).toEqual([0, 4]);
    expect(project.asset('hero').animations.walk.contacts).toEqual([0, 4]);
    expect(r.issues.map(i => i.message).join('\n')).toMatch(/recorded frames 0, 4 as the foot plants/);
    expect(project.provenance('hero').at(-1)).toMatchObject({ op: 'qa_contacts', affectsExport: false });
    // the planted frames stand on the baseline, so there's nothing to flag
    expect(r.contactDrift).toEqual([]);
    const [again] = await qaWalkCycle(project, { assetId: 'hero', animation: 'walk' });
    expect(again.contactDrift.map(c => c.driftY)).toEqual([0, 0]);
    expect(again.issues.filter(i => i.level !== 'info')).toEqual([]);
  });

  it('flags floating contact frames, a loop seam jump and silhouette popping', async () => {
    const frames = await walkFrames(6, 32);
    frames[5] = await figurePng({ size: 48, canvas: 32, oy: 0 }); // much bigger last frame
    const project = await walkingAsset(frames);
    project.updateAsset('hero', { animations: { walk: { contacts: [0, 3] } } });
    // lift a contact frame 3px off the baseline in the normalised stage
    const f = project.listFrameFiles('hero', 'frames', 'walk', 'default');
    const img = await decode(f[3]);
    const lifted = blank(32, 32);
    img.data.copy(lifted.data, 0, 3 * 32 * 4);
    fs.writeFileSync(f[3], await encode(lifted));
    const [r] = await qaWalkCycle(project, { assetId: 'hero', animation: 'walk' });
    const text = r.issues.map(i => i.message).join('\n');
    expect(text).toMatch(/contact frame 3 floats 3px/);
    expect(text).toMatch(/silhouette area varies/);
    expect(r.seamRatio).toBeGreaterThan(1.75);
  });

  it('reports missing normalisation and soft edges', async () => {
    const project = new Project(tempDir());
    project.init({ name: 'qa' });
    project.createAsset({ id: 'orb', description: 'x', canvas: { width: 16, height: 16 }, directions: '1' });
    const soft = await sharp({ create: { width: 16, height: 16, channels: 4, background: { r: 200, g: 0, b: 0, alpha: 0.5 } } }).png().toBuffer();
    fs.writeFileSync(path.join(project.root, 'orb.png'), soft);
    await importFrames(project, { assetId: 'orb', animation: 'idle', direction: 'default', files: ['orb.png'] });
    let r = await qaReport(project, 'orb');
    expect(r.status).toBe('fail');
    expect(r.issues[0].message).toMatch(/run normalise_frames/);
    await normaliseAsset(project, { assetId: 'orb' });
    r = await qaReport(project, 'orb');
    expect(r.issues.map(i => i.message).join('\n')).toMatch(/soft \(semi-transparent\) edges/);
  });
});

describe('GIF and retime', () => {
  it('writes an animated GIF and resamples frames', async () => {
    const project = await walkingAsset(await walkFrames(8, 32));
    const g = await previewGif(project, { assetId: 'hero', animation: 'walk' });
    const meta = await sharp(g.gif, { animated: true }).metadata();
    expect(meta.format).toBe('gif');
    expect(meta.pages).toBe(8);
    expect(fs.existsSync(g.file)).toBe(true);
    const spec = await retimeAnimation(project, { assetId: 'hero', animation: 'walk', frames: 4, fps: 6 });
    expect(spec).toMatchObject({ frames: 4, fps: 6 });
    expect(project.listFrameFiles('hero', 'frames', 'walk', 'default')).toHaveLength(4);
    expect(project.listFrameFiles('hero', 'raw', 'walk', 'default')).toHaveLength(4);
  });
});

describe('stray fragments', () => {
  it('reports detached specks and removes them', async () => {
    const frames = await walkFrames(4, 32);
    const speck = figure({ size: 32, phase: Math.PI });
    fillRect(speck, 3, 30, 2, 1, [128, 128, 128]); // a grey sliver beside the feet
    frames[2] = await encode(speck);
    const project = await walkingAsset(frames);
    const qa = await qaReport(project, 'hero');
    expect(qa.issues.map(i => i.message).join('\n')).toMatch(/detached specks \(2 px\) in frame\(s\) 3; clean_strays/);

    const dry = await cleanStrays(project, { assetId: 'hero', dryRun: true });
    expect(dry.sets).toEqual([{ animation: 'walk', direction: 'default', frames: [2], pixels: 2 }]);
    expect(dry.renormalised).toEqual([]);

    const r = await cleanStrays(project, { assetId: 'hero' });
    expect(r.renormalised).toEqual(['walk']);
    expect((await qaReport(project, 'hero')).issues.filter(i => /specks/.test(i.message))).toEqual([]);
    expect(project.provenance('hero').map(e => e.op)).toContain('clean_strays');
  });

  it('catches a backdrop nobody took off (seen live: a dark panel behind a lantern passed every other check)', async () => {
    const panel = blank(32, 32);
    fillRect(panel, 3, 3, 26, 27, [30, 28, 34]);
    expect(hasBackdrop(panel)).toBe(true);
    // nearly opaque still counts: the live one was alpha 240 all over
    for (let i = 3; i < panel.data.length; i += 4) if (panel.data[i]) panel.data[i] = 240;
    expect(hasBackdrop(panel)).toBe(true);
    expect(hasBackdrop(figure({ size: 32 }))).toBe(false);
    expect(hasBackdrop(blank(32, 32))).toBe(false);

    const project = await walkingAsset([await encode(panel), await encode(panel)]);
    expect((await qaReport(project, 'hero')).issues.map(i => i.message).join()).toMatch(/2 frame\(s\) fill their whole box/);
    project.updateAsset('hero', { kind: 'scene' });
    expect((await qaReport(project, 'hero')).issues.map(i => i.message).join()).not.toMatch(/fill their whole box/);
  });
});
