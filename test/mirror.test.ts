import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { Project } from '../src/core/project.js';
import { Providers } from '../src/providers/registry.js';
import { PixelLabClient } from '../src/providers/pixellab.js';
import { generateCharacter, importFrames, normaliseAsset } from '../src/core/ops.js';
import { mirrorChecks, setMirror } from '../src/core/mirror.js';
import { qaReport } from '../src/core/qa.js';
import { encode } from '../src/image/raw.js';
import { fillRect, figure, tempDir } from './helpers.js';

const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200, headers: { 'content-type': 'application/json' } });
const b64 = (b: Buffer) => ({ type: 'base64', base64: b.toString('base64'), format: 'png' });

/** A figure, optionally holding a staff on the viewer's left or right */
async function pose(facing: 'left' | 'right', staff?: 'left' | 'right') {
  const img = figure({ size: 48, facing });
  if (staff) fillRect(img, staff === 'left' ? 12 : 33, 14, 3, 30, [120, 80, 40]);
  return encode(img);
}

/**
 * A PixelLab character that holds a staff in its right hand: seen from the
 * front it's on the viewer's left, and the real east view shows it in front,
 * where the flipped west view (staff behind the body) has none.
 */
function fakeCharacter(opts: { symmetric?: boolean } = {}) {
  const calls: string[] = [];
  const fetchImpl = (async (input: string | URL) => {
    const url = String(input);
    calls.push(url);
    if (url.endsWith('/create-character-with-8-directions')) return json({ character_id: 'c1', background_job_id: 'j1' });
    if (url.endsWith('/background-jobs/j1')) {
      const staff = opts.symmetric ? undefined : ('right' as const);
      const images = {
        south: b64(await pose('right', opts.symmetric ? undefined : 'left')),
        'south-west': b64(await pose('left')),
        west: b64(await pose('left')),
        'north-west': b64(await pose('left')),
        north: b64(await pose('right')),
        'north-east': b64(await pose('right', staff)),
        east: b64(await pose('right', staff)),
        'south-east': b64(await pose('right', staff)),
      };
      return json({ id: 'j1', status: 'completed', last_response: { images } });
    }
    return json({});
  }) as typeof fetch;
  return { calls, providers: Providers.of({ pixellab: new PixelLabClient({ apiKey: 'k', fetch: fetchImpl, pollInterval: 1 }) }) };
}

function project(mirror?: 'flip' | 'generate') {
  const p = new Project(tempDir());
  p.init({ mirror });
  return p;
}

describe('mirror policy', () => {
  it('takes the default for new assets from atelier.json', () => {
    const flip = project();
    expect(flip.config().defaults.mirror).toBe('flip');
    expect(flip.createAsset({ id: 'a', description: 'x', canvas: { width: 32, height: 32 }, directions: '8' }).mirror).toEqual({ ne: 'nw', e: 'w', se: 'sw' });
    const all = project('generate');
    expect(all.createAsset({ id: 'a', description: 'x', canvas: { width: 32, height: 32 }, directions: '8' }).mirror).toEqual({});
    // an explicit choice still wins
    expect(all.createAsset({ id: 'b', description: 'x', canvas: { width: 32, height: 32 }, directions: '4', mirror: 'flip' }).mirror).toEqual({ e: 'w' });
    expect(() => all.createAsset({ id: 'c', description: 'x', canvas: { width: 32, height: 32 }, directions: '4', mirror: { e: 'se' } })).toThrow(/both must be directions/);
  });

  it("keeps PixelLab's real east views, and warns when they don't match the flips", async () => {
    const p = project();
    p.createAsset({ id: 'mage', description: 'battle mage', canvas: { width: 48, height: 48 }, directions: '8' });
    const { providers } = fakeCharacter();
    const r = await generateCharacter(p, providers, { assetId: 'mage', timeoutSec: 5 });
    expect(r.warnings.join('\n')).toMatch(/mage may not be symmetric: the provider's own .*e view differs from the flipped w by \d+%.*asset_set_mirror/);
    expect(Object.keys(p.framesOnDisk('mage', 'unmirrored').stand).sort()).toEqual(['e', 'ne', 'se']);
    const checks = await mirrorChecks(p, p.asset('mage'));
    expect(checks.map(c => c.method)).toEqual(['real', 'real', 'real']);
    // QA says the same
    await normaliseAsset(p, { assetId: 'mage' });
    expect((await qaReport(p, 'mage')).issues.filter(i => i.where.startsWith('mirror/')).length).toBe(3);
  });

  it('stays quiet for a symmetric character', async () => {
    const p = project();
    p.createAsset({ id: 'mage', description: 'x', canvas: { width: 48, height: 48 }, directions: '8' });
    const r = await generateCharacter(p, fakeCharacter({ symmetric: true }).providers, { assetId: 'mage', timeoutSec: 5 });
    expect(r.warnings).toEqual([]);
  });

  it('switches to generating every direction using the real views, then back to flipping', async () => {
    const p = project();
    p.createAsset({ id: 'mage', description: 'x', canvas: { width: 48, height: 48 }, directions: '8' });
    const { providers, calls } = fakeCharacter();
    await generateCharacter(p, providers, { assetId: 'mage', timeoutSec: 5 });
    // a walk that only exists as flips for the east-facing directions
    const walk = await pose('left');
    fs.writeFileSync(path.join(p.root, 'w.png'), walk);
    await importFrames(p, { assetId: 'mage', animation: 'walk', direction: 'w', files: ['w.png'] });
    await normaliseAsset(p, { assetId: 'mage' });
    const before = calls.length;
    const realEast = fs.readFileSync(p.listFrameFiles('mage', 'unmirrored', 'stand', 'e')[0]);

    const r = await setMirror(p, { assetId: 'mage', mirror: 'generate' });
    expect(calls.length).toBe(before); // nothing paid for
    expect(r.mirror).toEqual({});
    expect(r.restored.sort()).toEqual(['stand/e', 'stand/ne', 'stand/se']);
    expect(r.needGenerating).toEqual({ walk: ['ne', 'e', 'se'] });
    expect(fs.readFileSync(p.listFrameFiles('mage', 'raw', 'stand', 'e')[0])).toEqual(realEast);
    expect(p.listFrameFiles('mage', 'raw', 'walk', 'e')).toEqual([]);
    expect(p.listFrameFiles('mage', 'frames', 'walk', 'e')).toEqual([]);
    expect(p.provenance('mage').at(-1)).toMatchObject({ op: 'asset_set_mirror', note: expect.stringMatching(/to generate walk: ne, e, se/) });

    const back = await setMirror(p, { assetId: 'mage', mirror: 'flip' });
    expect(back.mirrored.sort()).toEqual(['e', 'ne', 'se']);
    // the real views are set aside again and the flips are back
    expect(fs.readFileSync(p.listFrameFiles('mage', 'unmirrored', 'stand', 'e')[0])).toEqual(realEast);
    expect(fs.readFileSync(p.listFrameFiles('mage', 'raw', 'stand', 'e')[0])).not.toEqual(realEast);
    expect(p.listFrameFiles('mage', 'raw', 'walk', 'e')).toHaveLength(1);
  });

  it('checks the front view against itself when there are no real views', async () => {
    const p = project();
    p.createAsset({ id: 'mage', description: 'x', canvas: { width: 48, height: 48 }, directions: '8' });
    fs.writeFileSync(path.join(p.root, 's.png'), await pose('right', 'left'));
    await importFrames(p, { assetId: 'mage', animation: 'stand', direction: 's', files: ['s.png'] });
    const [check] = await mirrorChecks(p, p.asset('mage'));
    expect(check).toMatchObject({ method: 'self', direction: 's' });
    expect(check.mismatch).toBeGreaterThan(0.08);
    await normaliseAsset(p, { assetId: 'mage' });
    expect((await qaReport(p, 'mage')).issues.map(i => i.message).join('\n')).toMatch(/s view is \d+% asymmetric/);
  });
});
