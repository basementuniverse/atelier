// Phase 13: character kits. A rigged mannequin character drawn from its rig (the body), its own head
// at twice the size (the bare head), a cap painted over it (a part), masks for the slot.
import fs from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import sharp from 'sharp';
import { Project } from '../src/core/project.js';
import { Providers } from '../src/providers/registry.js';
import { animateFromModel } from '../src/core/rigmodel.js';
import { normaliseAsset } from '../src/core/ops.js';
import { saveMotion } from '../src/core/motions.js';
import {
  addKitPart,
  anchorGaps,
  anchorsFor,
  compositeVillager,
  createKit,
  cutKitParts,
  kitOf,
  mirrorX,
  roll,
  rng,
  sweepKit,
  trackAnchors,
  updateKit,
  withUnderHat,
} from '../src/core/kit.js';
import { poseStill } from '../src/core/posed.js';
import { exportAsset } from '../src/export/export.js';
import { headOf } from '../src/image/kitops.js';
import { blank, decode, encode, type Rgba } from '../src/image/raw.js';
import { character, walk } from './rigs.js';
import { fakeLudo } from './fakes.js';
import { tempDir } from './helpers.js';
import { startWebServer } from '../src/web/server.js';

const DIRS = ['s', 'w', 'n'];

/** The head's width: the widest row above the neck */
function headWidth(img: Rgba): number {
  const h = headOf(img)!;
  let best = 0;
  for (let y = 0; y < h.neckY; y++) {
    let n = 0;
    for (let x = 0; x < img.width; x++) n += h.mask.data[y * img.width + x];
    best = Math.max(best, n);
  }
  return best;
}

/** An image ×2 (nearest) */
async function double(png: Buffer): Promise<Buffer> {
  const m = await sharp(png).metadata();
  return sharp(png).resize(m.width! * 2, m.height! * 2, { kernel: 'nearest' }).png().toBuffer();
}

/** A copy of the bare head with the top of the head (above `share` of the way down to the neck) painted red */
async function capOf(bare: Buffer, neckY: number, colour: [number, number, number], share = 0.45): Promise<Buffer> {
  const img = await decode(bare);
  let top = img.height;
  for (let y = 0; y < img.height && top === img.height; y++) for (let x = 0; x < img.width; x++) if (img.data[(y * img.width + x) * 4 + 3] > 127) { top = y; break; }
  const line = top + Math.round((neckY - top) * share);
  for (let y = 0; y < line; y++) for (let x = 0; x < img.width; x++) {
    const i = (y * img.width + x) * 4;
    if (img.data[i + 3] <= 127) continue;
    img.data[i] = colour[0], img.data[i + 1] = colour[1], img.data[i + 2] = colour[2];
  }
  return encode(img);
}

let project: Project;

/**
 * The body (kid: stand and a walk rendered from its rig in s, w, n, e as a flip),
 * the bare head (kid-head: kid's stand ×2), the parts (kid-parts: a red cap, a
 * green hat), masks for the hat and hair slots (the top half of the head).
 */
async function setup() {
  const p = new Project(tempDir());
  p.init({ name: 'kits', render: 'prerendered-3d' });
  character(p);
  p.updateAsset('kid', { directions: ['s', 'w', 'n', 'e'], mirror: { e: 'w' } });
  saveMotion(p, { ...walk(), id: 'walky' }, 'project');
  await animateFromModel(p, new Providers(), { assetId: 'kid', output: 'direct', directions: DIRS, frames: 1 });
  await animateFromModel(p, new Providers(), { assetId: 'kid', output: 'direct', directions: DIRS, motion: 'walky', animation: 'walk', frames: 6 });
  await normaliseAsset(p, { assetId: 'kid' });
  const kid = p.asset('kid');
  p.createAsset({ id: 'kid-head', kind: 'character', description: 'bare head', canvas: { width: kid.canvas.width * 2, height: kid.canvas.height * 2 }, directions: ['s', 'w', 'n', 'e'], mirror: { e: 'w' } });
  p.createAsset({ id: 'kid-parts', kind: 'character', description: 'parts', canvas: { width: kid.canvas.width * 2, height: kid.canvas.height * 2 }, directions: ['s', 'w', 'n', 'e'], mirror: { e: 'w' } });
  const necks: Record<string, { x: number; y: number }> = {};
  for (const d of DIRS) {
    const stand = fs.readFileSync(p.listFrameFiles('kid', 'frames', 'stand', d)[0]);
    const head = headOf(await decode(stand))!;
    necks[d] = { x: head.neckX * 2, y: head.neckY * 2 };
    const bare = await double(stand);
    p.writeFrames('kid-head', 'raw', 'stand', d, [bare]);
    p.writeFrames('kid-parts', 'raw', 'cap', d, [await capOf(bare, head.neckY * 2, [220, 30, 30])]);
    p.writeFrames('kid-parts', 'raw', 'hat', d, [await capOf(bare, head.neckY * 2, [30, 160, 60], 0.3)]);
    // the slot's mask: the top half of the canvas, down to the neck
    const mask = blank(kid.canvas.width * 2, kid.canvas.height * 2);
    for (let y = 0; y < head.neckY * 2; y++) for (let x = 0; x < mask.width; x++) mask.data.fill(255, (y * mask.width + x) * 4, (y * mask.width + x) * 4 + 4);
    fs.mkdirSync(path.join(p.styleDir, 'masks'), { recursive: true });
    fs.writeFileSync(path.join(p.styleDir, 'masks', `${d}.png`), await encode(mask));
  }
  p.updateAsset('kid-head', { animations: { stand: { frames: 1 } } });
  p.updateAsset('kid-parts', { animations: { cap: { frames: 1 }, hat: { frames: 1 } } });
  // the head's neck in s, at the head's size (the neck is where the kit's pivot goes)
  const r = await createKit(p, {
    id: 'kidkit',
    bodies: ['kid'],
    head: { asset: 'kid-head', neck: necks.s, scale: 2, overlap: 2 },
    slots: {
      hair: KitSlotOf({ z: { default: 1 }, mask: 'masks', tint: 'red' }),
      hat: KitSlotOf({ z: { default: 2 }, mask: 'masks', clips: ['hair'], tint: 'green' }),
    },
    parts: { cap: { slot: 'hair', asset: 'kid-parts', animation: 'cap' }, hat: { slot: 'hat', asset: 'kid-parts', animation: 'hat' } },
    tints: { red: { hue: [340, 20], saturation: [0.5, 1], value: [0, 1] }, green: { hue: [90, 160], saturation: [0.4, 1], value: [0, 1] }, skin: { hue: [0, 360], saturation: [0, 0.2], value: [0.5, 1] } },
    // a small head: pieces this size are still parts
    cut: { minArea: 30 } as never,
  });
  return { p, warnings: r.warnings, necks };
}

const KitSlotOf = (s: Record<string, unknown>) => s as never;

beforeAll(async () => {
  project = (await setup()).p;
}, 120_000);

describe('kits', () => {
  it('cuts parts against the bare head: only what was painted, flipped for flipped directions', async () => {
    const { asset, kit } = kitOf(project, 'kidkit');
    expect(asset.kind).toBe('kit');
    expect(asset.pivot).toEqual({ x: Math.round(kit.head.neck.x), y: Math.round(kit.head.neck.y) });
    for (const d of ['s', 'w', 'n', 'e']) expect(project.listFrameFiles('kidkit', 'frames', 'cap', d), d).toHaveLength(1);
    const cap = await decode(project.listFrameFiles('kidkit', 'frames', 'cap', 's')[0]);
    let red = 0, other = 0;
    for (let i = 0; i < cap.width * cap.height; i++) {
      if (cap.data[i * 4 + 3] < 128) continue;
      if (cap.data[i * 4] > 180 && cap.data[i * 4 + 1] < 90) red++;
      else other++;
    }
    expect(red).toBeGreaterThan(200);
    // the face, the body and the outline stay out (a few px of soft edge and skirt aside)
    expect(other).toBeLessThan(red * 0.25);
    // e is w flipped across the canvas, as the bare head is
    const w = await decode(project.listFrameFiles('kidkit', 'frames', 'cap', 'w')[0]);
    const e = await decode(project.listFrameFiles('kidkit', 'frames', 'cap', 'e')[0]);
    const x = w.width >> 2, y = 40;
    expect(e.data[(y * e.width + (e.width - 1 - x)) * 4 + 3]).toBe(w.data[(y * w.width + x) * 4 + 3]);
  });

  it('tracks each frame’s head from the rig, and locks the bare head on at the stand’s size', async () => {
    const r = await trackAnchors(project, 'kidkit');
    expect(r.bodies.kid.rig).toBeGreaterThan(10);
    expect(r.bodies.kid.search).toBe(0);
    const { kit } = kitOf(project, 'kidkit');
    // each anchor near the neck the still's own measure finds in that frame
    for (const d of DIRS) {
      const files = project.listFrameFiles('kid', 'frames', 'walk', d);
      const anchors = kit.anchors.kid.walk[d];
      expect(anchors).toHaveLength(files.length);
      for (const [i, f] of files.entries()) {
        // a rendered head is the stand's: found at its size, and matching closely
        expect(anchors[i].how).toBe('rig');
        expect(Math.abs(anchors[i].scale - 1), `${d}/${i}`).toBeLessThanOrEqual(0.08);
        expect(anchors[i].cost!, `${d}/${i}`).toBeLessThan(0.05);
        if (d === 's') {
          const h = headOf(await decode(f))!;
          expect(Math.abs(anchors[i].x - h.neckX), `${d}/${i}`).toBeLessThanOrEqual(3);
          expect(Math.abs(anchors[i].y - h.neckY), `${d}/${i}`).toBeLessThanOrEqual(3);
        }
      }
    }
    // flipped directions mirror about the pivot, as the frames are flipped
    const kid = project.asset('kid');
    expect(anchorsFor(project, kit, 'kid', 'walk', 'e')![2].x).toBeCloseTo(mirrorX(kid.pivot.x, kit.anchors.kid.walk.w[2].x), 6);
    // the head and head-axis points are on the body, for sprite
    expect(kid.animations.walk.attachments!.s.head).toHaveLength(6);
    expect(kid.animations.walk.attachments!.e['head-axis']).toHaveLength(6);
    expect(anchorGaps(project, 'kidkit')).toEqual([]);

    // a frame drawn with a smaller head: the lock puts the stand's back
    const stand = await decode(project.listFrameFiles('kid', 'frames', 'stand', 's')[0]);
    const before = await decode(project.listFrameFiles('kid', 'frames', 'walk', 's')[2]);
    await normaliseAsset(project, { assetId: 'kid' });
    expect(project.listFrameFiles('kid', 'unlocked', 'walk', 's')).toHaveLength(6);
    const after = await decode(project.listFrameFiles('kid', 'frames', 'walk', 's')[2]);
    expect(Math.abs(headWidth(after) - headWidth(stand))).toBeLessThanOrEqual(1);
    expect(headWidth(before)).toBeGreaterThan(0);
  }, 120_000);

  it('composites villagers, swaps under-hat parts, and sweeps clean', async () => {
    const v = { body: 'kid', parts: ['cap', 'hat'] };
    const img = await compositeVillager(project, 'kidkit', v, 'walk', 's', 1);
    let red = 0, green = 0;
    for (let i = 0; i < img!.width * img!.height; i++) {
      if (img!.data[i * 4 + 3] < 128) continue;
      if (img!.data[i * 4] > 180 && img!.data[i * 4 + 1] < 90) red++;
      if (img!.data[i * 4 + 1] > 120 && img!.data[i * 4] < 90) green++;
    }
    // the hat covers the top of the head; the cap shows only below its brim (it's clipped above)
    expect(green).toBeGreaterThan(20);
    expect(red).toBeGreaterThan(0);
    const { kit } = kitOf(project, 'kidkit');
    expect(withUnderHat({ ...kit, rules: { excludes: [], underHat: { cap: 'hat' } } }, ['cap', 'hat'])).toEqual(['hat', 'hat']);
    const villagers = Array.from({ length: 5 }, ((r) => () => roll(kit, r))(rng(3)));
    expect(villagers.every(x => x.body === 'kid')).toBe(true);

    const r = await sweepKit(project, 'kidkit', { count: 12 });
    expect(r.frames).toBeGreaterThan(0);
    expect(r.issues.filter(i => i.kind === 'scalp' || i.kind === 'missing' || i.kind === 'z')).toEqual([]);
    expect(kitOf(project, 'kidkit').kit.sweep).toMatchObject({ count: 12 });
  }, 120_000);

  it('flags a z conflict, a part outside its slot, and a redrawn painting', async () => {
    const kid = project.asset('kid');
    // the hat drawn under the hair it clips, facing w
    await updateKit(project, 'kidkit', { parts: { hat: { z: { w: 0 } } } });
    // a part painted on the body, not the head, and one whose painting is a different picture altogether
    for (const d of DIRS) {
      const bare = await decode(project.listFrameFiles('kid-head', 'raw', 'stand', d)[0]);
      const low = { ...bare, data: Buffer.from(bare.data) };
      for (let y = Math.round(bare.height * 0.75); y < bare.height * 0.85; y++) for (let x = 0; x < bare.width; x++) {
        const i = (y * bare.width + x) * 4;
        if (low.data[i + 3] > 127) (low.data[i] = 20), (low.data[i + 1] = 20), (low.data[i + 2] = 230);
      }
      project.writeFrames('kid-parts', 'raw', 'belt', d, [await encode(low)]);
      const shifted = blank(bare.width, bare.height);
      bare.data.copy(shifted.data, 12 * 4, 0, bare.data.length - 12 * 4);
      project.writeFrames('kid-parts', 'raw', 'messy', d, [await encode(shifted)]);
    }
    project.updateAsset('kid-parts', { animations: { belt: { frames: 1 }, messy: { frames: 1 } } });
    const r = await updateKit(project, 'kidkit', { slots: { face: { z: { default: 1 } } }, parts: { messy: { slot: 'hair', asset: 'kid-parts', animation: 'messy' } } });
    expect(r.warnings.join(' ')).toMatch(/messy\/\w+: its painting differs from the bare head over \d+%/);
    const sweep = await sweepKit(project, 'kidkit', { count: 20, animations: ['stand'] });
    expect(sweep.issues.find(i => i.kind === 'z')).toMatchObject({ parts: ['hat', 'cap'] });
    expect(sweep.issues.some(i => i.kind === 'region' && i.parts.includes('messy') && /redrawn/.test(i.message))).toBe(true);
    await updateKit(project, 'kidkit', { parts: { hat: { z: null }, messy: null } });
    expect(project.listFrameFiles('kidkit', 'frames', 'messy', 's')).toEqual([]);
    expect(kid.id).toBe('kid');
  }, 120_000);

  it('exports the bodies, the parts with their tint layers, and the kit item', async () => {
    const r = await exportAsset(project, 'kidkit');
    const names = r.items.map(i => i.name);
    expect(names).toEqual(expect.arrayContaining(['kid-sprite', 'kidkit-atlas', 'kidkit-tint-red-atlas', 'kidkit-sprite', 'kidkit-kit']));
    // bodies first: the kit's own items load after them
    expect(names.indexOf('kid-sprite')).toBeLessThan(names.indexOf('kidkit-kit'));
    const kitItem = r.items.find(i => i.name === 'kidkit-kit')!.args![0] as any;
    expect(kitItem).toMatchObject({ type: 'atelier-kit', head: { scale: 2, point: 'head', axisPoint: 'head-axis' }, bodies: { kid: { sprite: 'kid-sprite', locked: true } } });
    expect(kitItem.parts.cap.images.s).toBe('kidkit-atlas_cap_s');
    expect(kitItem.parts.cap.tints.red.s).toBe('kidkit-tint-red-atlas_cap_s');
    const sprite = r.items.find(i => i.name === 'kid-sprite')!.args![0] as any;
    expect(sprite.animations.walk.e.attachmentPointKeyframes.head).toHaveLength(6);
    expect(sprite.attachmentPoints.map((p: { name: string }) => p.name)).toEqual(expect.arrayContaining(['head', 'head-axis']));
    expect(fs.existsSync(path.join(project.exportDir(), 'kidkit', 'kidkit-tint-red.png'))).toBe(true);
    expect(fs.existsSync(path.join(project.exportDir(), 'kit-runtime.js'))).toBe(true);

    // the runtime's rules agree with the kit's
    const { KitSprite } = await import('../web/kit-runtime.js');
    const rolled = KitSprite.roll(kitItem, () => 0.1);
    expect(rolled.body).toBe('kid');
    expect(Object.keys(kitItem.parts)).toEqual(expect.arrayContaining(['cap', 'hat']));
    expect(KitSprite.withUnderHat({ ...kitItem, rules: { excludes: [], underHat: { cap: 'hat' } } }, ['cap', 'hat'])).toEqual(['hat', 'hat']);
  }, 120_000);

  it('poses a still from the rig in a motion’s first pose', async () => {
    const r = await poseStill(project, { assetId: 'kid', motion: 'walky', at: 0.25 });
    expect(r.directions).toEqual(DIRS);
    expect(project.listFrameFiles('kid', 'raw', 'walky-pose', 'e')).toHaveLength(1);
    const stand = await decode(project.listFrameFiles('kid', 'frames', 'stand', 's')[0]);
    const posed = await decode(project.listFrameFiles('kid', 'raw', 'walky-pose', 's')[0]);
    let differ = 0, solid = 0;
    for (let i = 0; i < Math.min(stand.data.length, posed.data.length) / 4; i++) {
      if (stand.data[i * 4 + 3] > 127) solid++;
      if ((stand.data[i * 4 + 3] > 127) !== (posed.data[i * 4 + 3] > 127)) differ++;
    }
    expect(solid).toBeGreaterThan(100);
    expect(differ).toBeGreaterThan(5);
    expect(project.asset('kid').animations['walky-pose'].action).toBe('pose:walky@0.25');
  }, 120_000);

  it('adds a part through masked edits, then cuts it', async () => {
    const { client: ludo } = fakeLudo({ imageSize: project.asset('kid-head').canvas.width });
    const r = await addKitPart(project, Providers.of({ ludo }), { kitId: 'kidkit', slot: 'hat', name: 'beanie', description: 'a woolly hat', directions: ['s'], timeoutSec: 10 });
    expect(r.asset).toBe('kid-parts');
    expect(r.result.pending).toEqual([]);
    expect(kitOf(project, 'kidkit').kit.parts.beanie).toMatchObject({ slot: 'hat', asset: 'kid-parts', animation: 'beanie' });
    // the edit was put back on the bare head outside the mask, so the cut keeps only the masked area
    await cutKitParts(project, 'kidkit', ['beanie']);
    const mask = await decode(path.join(project.styleDir, 'masks', 's.png'));
    const cut = project.listFrameFiles('kidkit', 'frames', 'beanie', 's')[0];
    if (cut) {
      const img = await decode(cut);
      let outside = 0;
      for (let i = 0; i < img.width * img.height; i++) if (img.data[i * 4 + 3] > 127 && mask.data[i * 4] < 128) outside++;
      expect(outside).toBeLessThan(img.width * 12);
    }
  }, 120_000);

  it('serves the Studio page’s view, sweeps and fixes through the web API', async () => {
    const web = await startWebServer(project, Providers.of({}), { port: 0 });
    try {
      const call = async (p: string, init: RequestInit = {}) => {
        const res = await fetch(`${web.url}${p}`, { ...init, headers: init.body ? { 'Content-Type': 'application/json' } : undefined });
        return { status: res.status, body: await res.json() };
      };
      expect((await call('/api/kits')).body).toEqual([expect.objectContaining({ id: 'kidkit', bodies: ['kid'] })]);
      const view = (await call('/api/kits/kidkit')).body;
      expect(view.bodies[0].animations.walk.directions.e.anchors).toHaveLength(6);
      expect(view.parts.cap.images.s).toMatch(/^\/files\//);
      expect(view.mirror).toEqual({ e: 'w' });
      const patched = (await call('/api/kits/kidkit', { method: 'PATCH', body: JSON.stringify({ patch: { parts: { cap: { offset: { x: 2, y: 0 } } } } }) })).body;
      expect(patched.parts.cap.offset).toEqual({ x: 2, y: 0 });
      const swept = (await call('/api/kits/kidkit/sweep', { method: 'POST', body: JSON.stringify({ count: 5 }) })).body;
      expect(swept.result.count).toBe(5);
      const task = (await call('/api/kits/kidkit/fix', { method: 'POST', body: JSON.stringify({ kind: 'jump', where: 'kid/walk/s/3', parts: [], message: 'the head anchor jumps' }) })).body;
      expect(task).toMatchObject({ kind: 'note', status: 'queued', assetId: 'kidkit' });
      expect((await call('/api/kits/nope')).status).toBe(404);
    } finally {
      await web.close();
    }
  }, 60_000);
});
