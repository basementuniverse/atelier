import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { Project } from '../src/core/project.js';
import type { RigJoint } from '../src/core/schema.js';
import { humanoid, boneEnds, frameProgress, poseAt, posedJoints, type Joints } from '../src/core/skeleton.js';
import { bakeMotion, buildCutout, cutParts, drawPart, dropFragments, layoutBones, restMismatch, restMove, setCutout, type Part, type TrackOptions } from '../src/core/cutout.js';
import { createSkeleton } from '../src/core/rig.js';
import { createPoseRequest, submitRequest } from '../src/core/human.js';
import { normaliseAsset } from '../src/core/ops.js';
import { exportAsset } from '../src/export/export.js';
import { blank, decode, encode, type Rgba } from '../src/image/raw.js';
import { CutoutSprite } from '../web/cutout-runtime.js';
import { fillRect, tempDir } from './helpers.js';

const skeleton = humanoid('humanoid');

/** A rest pose on a 64×64 canvas: feet on y = 60. Facing the camera, the shoulders are 6 px either side of the middle. */
function frontBody(cx = 32): Joints {
  const j = (x: number, y: number): RigJoint => ({ x: cx + x, y });
  const side = (name: string, s: number): Joints => ({
    [`${name} SHOULDER`]: j(s * 6, 24),
    [`${name} ELBOW`]: j(s * 7, 31),
    [`${name} ARM`]: j(s * 7, 38),
    [`${name} HIP`]: j(s * 3, 40),
    [`${name} KNEE`]: j(s * 3, 50),
    [`${name} LEG`]: j(s * 3, 60),
    [`${name} EYE`]: j(s * 2, 14),
    [`${name} EAR`]: j(s * 4, 14),
  });
  return { NOSE: j(0, 15), NECK: j(0, 22), ...side('LEFT', 1), ...side('RIGHT', -1) };
}

/** Seen from the side, facing west: both sides lie on one line, and the left arm is on the camera's side of the body */
function sideBody(cx = 32): Joints {
  const j = (x: number, y: number, z: number): RigJoint => ({ x: cx + x, y, z });
  const side = (name: string, z: number, stride: number): Joints => ({
    [`${name} SHOULDER`]: j(0, 24, z),
    [`${name} ELBOW`]: j(0, 31, z),
    [`${name} ARM`]: j(-1, 38, z),
    [`${name} HIP`]: j(0, 40, z),
    [`${name} KNEE`]: j(stride, 50, z),
    [`${name} LEG`]: j(stride, 60, z),
    [`${name} EYE`]: j(-5, 13, z),
    [`${name} EAR`]: j(1, 14, z),
  });
  return { NOSE: j(-6, 15, -2), NECK: j(0, 22, -2), ...side('LEFT', -4, 1), ...side('RIGHT', 0, -1) };
}

/** Skin, tunic and boots drawn around the joints, so each part has colours of its own */
function drawFront(cx = 32): Rgba {
  const img = blank(64, 64);
  fillRect(img, cx - 5, 9, 11, 12, [230, 190, 150]); // head
  fillRect(img, cx - 5, 22, 11, 19, [60, 120, 200]); // body
  fillRect(img, cx - 9, 23, 3, 17, [230, 190, 150]); // arms
  fillRect(img, cx + 7, 23, 3, 17, [230, 190, 150]);
  fillRect(img, cx - 4, 41, 3, 20, [40, 40, 40]); // legs
  fillRect(img, cx + 2, 41, 3, 20, [40, 40, 40]);
  return img;
}

function drawSide(cx = 32): Rgba {
  const img = blank(64, 64);
  fillRect(img, cx - 5, 9, 11, 12, [230, 190, 150]);
  fillRect(img, cx - 5, 22, 11, 19, [60, 120, 200]);
  fillRect(img, cx - 2, 24, 4, 15, [200, 60, 60]); // the near arm lies across the body
  fillRect(img, cx - 2, 41, 5, 20, [40, 40, 40]);
  return img;
}

function at(img: Rgba, x: number, y: number) {
  return [...img.data.subarray((y * img.width + x) * 4, (y * img.width + x) * 4 + 4)];
}

const partOf = (parts: Part[], bone: string) => {
  const part = parts.find(p => p.bone === bone);
  if (!part) throw new Error(`no ${bone}`);
  return part;
};

/** What Animation does with the stops we write: linear between them */
function value(track: TrackOptions, progress: number) {
  const { stops } = track;
  for (let i = 1; i < stops.length; i++) {
    if (progress <= stops[i].progress) {
      const [a, b] = [stops[i - 1], stops[i]];
      return a.value + ((b.value - a.value) * (progress - a.progress)) / (b.progress - a.progress);
    }
  }
  return stops[stops.length - 1].value;
}

describe('cutting a still into parts', () => {
  it('orders parts by depth from the side, level from the front', () => {
    const side = layoutBones(skeleton, sideBody(), 'w').map(b => b.bone);
    const torso = side.indexOf('torso');
    // the left limbs are nearer when it faces west
    expect(side.indexOf('upperarm_r')).toBeLessThan(torso);
    expect(side.indexOf('thigh_r')).toBeLessThan(torso);
    expect(side.indexOf('upperarm_l')).toBeGreaterThan(torso);
    expect(side.indexOf('thigh_l')).toBeGreaterThan(torso);
    expect(side.at(-1)).toBe('head');

    const front = layoutBones(skeleton, frontBody(), 's');
    const order = (bone: string) => front.find(b => b.bone === bone)!.order;
    expect(order('upperarm_l')).toBe(order('upperarm_r'));
    expect(order('thigh_l')).toBeLessThan(order('torso'));
  });

  it('ignores a small draw order difference when the character faces the camera', () => {
    const joints = frontBody();
    for (const label of ['RIGHT SHOULDER', 'RIGHT ELBOW', 'RIGHT ARM']) joints[label].z = 2;
    for (const label of ['LEFT SHOULDER', 'LEFT ELBOW', 'LEFT ARM']) joints[label].z = 0;
    const front = layoutBones(skeleton, joints, 's');
    expect(front.find(b => b.bone === 'upperarm_r')!.order).toBeGreaterThan(front.find(b => b.bone === 'torso')!.order);
  });

  it('falls back on the way it faces when joints have no draw order', () => {
    const joints = Object.fromEntries(Object.entries(sideBody()).map(([k, { x, y }]) => [k, { x, y }]));
    const order = (d: string) => Object.fromEntries(layoutBones(skeleton, joints, d).map(b => [b.bone, b.order]));
    expect(order('w').upperarm_l).toBeGreaterThan(order('w').torso);
    expect(order('e').upperarm_r).toBeGreaterThan(order('e').torso);
    expect(order('e').upperarm_l).toBeLessThan(order('e').torso);
  });

  it('composes back into the still at rest', () => {
    for (const [still, joints, direction] of [[drawFront(), frontBody(), 's'], [drawSide(), sideBody(), 'w']] as const) {
      const parts = cutParts(still, skeleton, joints, direction, 2);
      expect(parts.length).toBeGreaterThan(5);
      expect(restMismatch(still, parts)).toBe(0);
    }
  });

  it('gives each limb its own colours from the front', () => {
    const parts = cutParts(drawFront(), skeleton, frontBody(), 's', 0);
    const head = partOf(parts, 'head');
    expect(at(head.image, 32 - head.left, 15 - head.top)).toEqual([230, 190, 150, 255]);
    const arm = partOf(parts, 'forearm_l');
    expect(at(arm.image, 39 - arm.left, 36 - arm.top)).toEqual([230, 190, 150, 255]);
    const torso = partOf(parts, 'torso');
    expect(at(torso.image, 32 - torso.left, 30 - torso.top)).toEqual([60, 120, 200, 255]);
    const shin = partOf(parts, 'shin_l');
    expect(at(shin.image, 35 - shin.left, 55 - shin.top)[0]).toBe(40);
  });

  it('keeps the body whole from the side, where shoulders and hips are one line', () => {
    const parts = cutParts(drawSide(), skeleton, sideBody(), 'w', 0);
    const torso = partOf(parts, 'torso');
    // the back of the body is the torso's, though no joint is near it
    expect(at(torso.image, 36 - torso.left, 30 - torso.top)).toEqual([60, 120, 200, 255]);
    expect(torso.image.width).toBeGreaterThan(8);
  });

  it('paints in what the near arm hides, so swinging it leaves no hole', () => {
    const parts = cutParts(drawSide(), skeleton, sideBody(), 'w', 0);
    const torso = partOf(parts, 'torso');
    // under the red arm: the torso's own blue, not the arm and not a gap
    expect(at(torso.image, 32 - torso.left, 30 - torso.top)).toEqual([60, 120, 200, 255]);
    const arm = partOf(parts, 'upperarm_l');
    expect(at(arm.image, 31 - arm.left, 28 - arm.top)).toEqual([200, 60, 60, 255]);
  });

  it('keeps the pixels around a joint in both parts, so a bent limb leaves no gap', () => {
    const without = cutParts(drawFront(), skeleton, frontBody(), 's', 0);
    const withCaps = cutParts(drawFront(), skeleton, frontBody(), 's', 3);
    expect(partOf(withCaps, 'shin_l').image.height).toBeGreaterThan(partOf(without, 'shin_l').image.height);
  });

  it('gives a stranded sliver back to the part it touches', () => {
    // 0 owns a block with a 2 px strip of 1 inside it, cut off from 1's main piece
    const [width, height] = [10, 4];
    const owner = new Int16Array(width * height).fill(-1);
    const fill = (x0: number, x1: number, id: number) => {
      for (let y = 0; y < height; y++) for (let x = x0; x <= x1; x++) owner[y * width + x] = id;
    };
    fill(0, 5, 0);
    fill(7, 9, 1);
    owner[1 * width + 2] = owner[1 * width + 3] = 1;
    dropFragments(owner, width, height);
    expect(owner[1 * width + 2]).toBe(0);
    expect(owner[1 * width + 3]).toBe(0);
    // the main piece of each stays, and so does what no part owns
    expect(owner[1 * width + 8]).toBe(1);
    expect(owner[6]).toBe(-1);
  });
});

describe('drawing a part', () => {
  /** Just enough of a canvas context to follow transforms, as a real one would */
  function recordingContext() {
    let m = [1, 0, 0, 1, 0, 0];
    const stack: number[][] = [];
    const multiply = (b: number[]) => {
      const a = m;
      m = [a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1], a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3], a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5]];
    };
    const drawn: { image: string; x: number; y: number; matrix: number[] }[] = [];
    return {
      drawn,
      save: () => stack.push(m),
      restore: () => (m = stack.pop()!),
      translate: (x: number, y: number) => multiply([1, 0, 0, 1, x, y]),
      rotate: (a: number) => multiply([Math.cos(a), Math.sin(a), -Math.sin(a), Math.cos(a), 0, 0]),
      scale: (x: number, y: number) => multiply([x, 0, 0, y, 0, 0]),
      drawImage: (image: string, x: number, y: number) => drawn.push({ image, x, y, matrix: m }),
    };
  }

  const apply = (m: number[], x: number, y: number) => ({ x: m[0] * x + m[2] * y + m[4], y: m[1] * x + m[3] * y + m[5] });

  it('puts pixels where the runtime will', () => {
    const parts = cutParts(drawFront(), skeleton, frontBody(), 's', 0);
    const part = partOf(parts, 'forearm_l');
    const rest = restMove(part);
    const move = { x: rest.x + 3, y: rest.y - 2, rotation: rest.rotation + 0.4, scale: 0.8 };
    const context = recordingContext();
    const rig = {
      directions: {
        s: { parts: [{ bone: 'forearm_l', image: 'arm', offset: { x: part.left, y: part.top }, joint: { x: rest.x, y: rest.y }, angle: rest.rotation }] },
      },
      animations: {},
    };
    const sprite = new CutoutSprite(rig, (n: string) => n, class {});
    sprite.motion = { current: { 'forearm_l.x': move.x, 'forearm_l.y': move.y, 'forearm_l.rotation': move.rotation, 'forearm_l.scale': move.scale } };
    sprite.draw(context);

    const out = blank(64, 64);
    drawPart(out, part, move);
    const { matrix } = context.drawn[0];
    const mid = apply(matrix, part.left + part.image.width / 2, part.top + part.image.height / 2);
    expect(at(out, Math.floor(mid.x), Math.floor(mid.y))[3]).toBe(255);
    // and the part's far end lands where the transform says, within a pixel of the sampling
    const end = apply(matrix, part.ends.end.x, part.ends.end.y);
    const along = { x: move.x + Math.cos(move.rotation) * Math.hypot(part.ends.end.x - rest.x, part.ends.end.y - rest.y) * 0.8, y: move.y + Math.sin(move.rotation) * Math.hypot(part.ends.end.x - rest.x, part.ends.end.y - rest.y) * 0.8 };
    expect(end.x).toBeCloseTo(along.x, 5);
    expect(end.y).toBeCloseTo(along.y, 5);
  });

  it('flips about the middle of the origin column, as mirrored frames do', () => {
    const context = recordingContext();
    const part = { bone: 'torso', image: 'a', offset: { x: -5, y: -10 }, joint: { x: 0, y: 0 }, angle: 0 };
    const rig = { directions: { w: { parts: [part] }, e: { mirror: 'w' } }, animations: {} };
    const sprite = new CutoutSprite(rig, (n: string) => n, class {});
    sprite.direction = 'e';
    sprite.draw(context, { x: 100, y: 50 }, 2);
    const { matrix } = context.drawn[0];
    // the pixel column at the origin, 0 to 1, maps to itself
    expect(apply(matrix, 0, 0).x).toBeCloseTo(102);
    expect(apply(matrix, 1, 0).x).toBeCloseTo(100);
  });
});

describe('baking a motion', () => {
  const camera = { pitch: 30, direction: 'w' };
  const walk = createSkeletonForTest().animations.walk;

  function createSkeletonForTest() {
    const project = new Project(tempDir());
    project.init({ name: 'bake' });
    return createSkeleton(project).skeleton;
  }

  const baked = (motion = walk, samples = 2) => {
    const parts = cutParts(drawSide(), skeleton, sideBody(), 'w', 2);
    return { parts, options: bakeMotion(skeleton, motion, sideBody(), camera, parts, { x: 32, y: 60 }, samples) as Record<string, TrackOptions> & { _default: Record<string, unknown> } };
  };

  it('writes options MultiAnimation takes, looping', () => {
    const { options } = baked();
    expect(options._default).toEqual({ mode: 'auto', repeat: 'loop', repeats: 0, duration: 0.8, interpolationFunction: 'linear' });
    const track = options['thigh_l.rotation'];
    expect(track.initialValue).toBe(track.stops[0].value);
    expect(track.targetValue).toBe(track.stops.at(-1)!.value);
    expect(track.stops[0].progress).toBe(0);
    expect(track.stops.at(-1)!.progress).toBe(1);
    // a loop ends where it starts
    expect(track.initialValue).toBeCloseTo(track.targetValue, 2);
  });

  it('plays one-shots once', () => {
    const { options } = baked({ ...walk, mode: 'play-once-and-stop' });
    expect(options._default).toMatchObject({ repeat: 'once' });
  });

  it('follows the same joints as the drawn frames, at every frame', () => {
    const { options, parts } = baked();
    for (let i = 0; i < walk.frames; i++) {
      const progress = frameProgress(i, walk.frames, walk.mode);
      const pose = boneEnds(skeleton, posedJoints(skeleton, sideBody(), camera, poseAt(skeleton, walk, progress), { groundLock: walk.groundLock }));
      for (const part of parts) {
        const { start, end } = pose[part.bone];
        expect(value(options[`${part.bone}.x`], progress)).toBeCloseTo(start.x - 32, 0);
        expect(value(options[`${part.bone}.y`], progress)).toBeCloseTo(start.y - 60, 0);
        const size = Math.hypot(part.ends.end.x - part.ends.start.x, part.ends.end.y - part.ends.start.y);
        expect(value(options[`${part.bone}.scale`], progress)).toBeCloseTo(Math.hypot(end.x - start.x, end.y - start.y) / size, 1);
      }
    }
  });

  it('never turns a limb the long way round', () => {
    const { options } = baked();
    for (const [name, track] of Object.entries(options)) {
      if (!name.endsWith('.rotation')) continue;
      for (let i = 1; i < track.stops.length; i++) expect(Math.abs(track.stops[i].value - track.stops[i - 1].value)).toBeLessThan(Math.PI);
    }
  });

  it('drops stops that add nothing', () => {
    const still = { ...walk, tracks: {} };
    const { options } = baked(still);
    expect(options['head.rotation'].stops).toHaveLength(2);
    expect(baked().options['thigh_l.rotation'].stops.length).toBeGreaterThan(4);
  });
});

describe('export_cutout', () => {
  async function rigged(direction = 'w') {
    const project = new Project(tempDir());
    project.init({ name: 'cut' });
    project.createAsset({ id: 'hero', kind: 'character', description: 'd', canvas: { width: 64, height: 64 }, directions: ['s', 'w', 'n', 'e'], mirror: { e: 'w' } });
    project.writeFrames('hero', 'raw', 'stand', 's', [await encode(drawFront())]);
    project.writeFrames('hero', 'raw', 'stand', 'w', [await encode(drawSide())]);
    project.writeFrames('hero', 'raw', 'stand', 'n', [await encode(drawFront())]);
    await normaliseAsset(project, { assetId: 'hero' });
    createSkeleton(project);
    const size = { width: 64, height: 64 };
    project.updateAsset('hero', {
      rig: {
        skeleton: 'humanoid',
        rest: {
          s: { animation: 'stand', size, joints: frontBody(), source: 'estimate' },
          [direction]: { animation: 'stand', size, joints: sideBody(), source: 'estimate' },
          n: { animation: 'stand', size, joints: frontBody(), source: 'estimate' },
        },
      },
    });
    return project;
  }

  it('builds parts, an absolute atlas and a rig for every direction', async () => {
    const project = await rigged();
    const build = await buildCutout(project, project.asset('hero'), {});
    expect(Object.keys(build.rig.directions)).toEqual(['s', 'w', 'n', 'e']);
    expect(build.rig.directions.e).toEqual({ mirror: 'w' });
    expect(Object.keys(build.rig.animations)).toEqual(['walk', 'run', 'idle']);
    expect(Object.keys(build.rig.animations.walk.directions)).toEqual(['s', 'w', 'n']);
    expect(build.rig).toMatchObject({ type: 'atelier-cutout', size: { x: 64, y: 64 }, origin: project.asset('hero').pivot });
    expect(build.atlas.relative).toBe(false);
    const sheet = await decode(build.sheet);
    for (const [name, r] of Object.entries(build.atlas.regions)) {
      expect(r.x + r.width, name).toBeLessThanOrEqual(sheet.width);
      expect(r.y + r.height, name).toBeLessThanOrEqual(sheet.height);
    }
    const w = build.rig.directions.w as { parts: { image: string; bone: string }[] };
    expect(w.parts[0].image).toBe(`hero-cutout-atlas_w_${w.parts[0].bone}`);
    expect(Object.keys(build.atlas.regions)).toContain(`w_${w.parts[0].bone}`);
  });

  it('lifts joints off a raw frame onto the normalised canvas', async () => {
    const project = await rigged();
    // the raw still sits 3 px right of where normalising puts it: its joints do too
    project.writeFrames('hero', 'raw', 'stand', 's', [await encode(drawFront(35))]);
    await normaliseAsset(project, { assetId: 'hero' });
    project.updateAsset('hero', { rig: { rest: { s: { joints: frontBody(35) } } } });
    const build = await buildCutout(project, project.asset('hero'), { directions: ['s'], animations: ['walk'] });
    expect(build.warnings).toEqual([]);
    const pivot = project.asset('hero').pivot;
    const torso = (build.rig.directions.s as { parts: { bone: string; joint: { x: number } }[] }).parts.find(p => p.bone === 'torso')!;
    expect(Math.abs(torso.joint.x - (32 - pivot.x))).toBeLessThanOrEqual(1);
  });

  it('borrows a limb that is hidden, a shade darker, and says so', async () => {
    const project = await rigged();
    project.writeFrames('hero', 'raw', 'stand', 'w', [await encode(drawSide())]);
    const build = await buildCutout(project, project.asset('hero'), { directions: ['w'], animations: ['walk'] });
    const w = build.rig.directions.w as { parts: { bone: string }[] };
    expect(w.parts.map(p => p.bone)).toContain('upperarm_r');
    expect(build.notes.join()).toMatch(/upperarm_r is hidden in the still, so it borrows upperarm_l/);
    // it moves as the far arm: its track is its own
    expect(build.rig.animations.walk.directions.w['upperarm_r.rotation']).toBeDefined();
  });

  it('adds three items after the sprite, and export_asset repeats it', async () => {
    const project = await rigged();
    setCutout(project, { assetId: 'hero', animations: ['walk'] });
    const r = await exportAsset(project, 'hero');
    expect(r.items.map(i => i.name)).toEqual(['hero-sheet', 'hero-atlas', 'hero-sprite', 'hero-cutout-sheet', 'hero-cutout-atlas', 'hero-cutout']);
    const [sheet, atlas, rig] = r.items.slice(-3);
    expect(sheet.args).toEqual(['./art/exports/hero/hero-cutout.png']);
    expect(atlas.processors).toEqual([{ name: 'textureAtlas', args: ['hero-cutout-sheet'] }]);
    expect(rig.processors).toBeUndefined();
    expect(fs.existsSync(path.join(project.exportDir(), 'hero', 'hero-cutout.png'))).toBe(true);
    expect(fs.readFileSync(path.join(project.exportDir(), 'cutout-runtime.js'), 'utf8')).toMatch(/export class CutoutSprite/);
    const preview = fs.readFileSync(r.preview, 'utf8');
    expect(preview).toContain('./hero-cutout.png');
    expect(preview).toContain('window.CutoutSprite = CutoutSprite');
    expect(preview).toContain('animation/build/index.js');
    expect(preview).not.toMatch(/export class/);

    const again = await exportAsset(project, 'hero');
    expect(again.cutout).toBeDefined();
  });

  it('takes the cut-out off again', async () => {
    const project = await rigged();
    setCutout(project, { assetId: 'hero' });
    await exportAsset(project, 'hero');
    setCutout(project, { assetId: 'hero', remove: true });
    const r = await exportAsset(project, 'hero');
    expect(r.items.map(i => i.name)).toEqual(['hero-sheet', 'hero-atlas', 'hero-sprite']);
    expect(fs.existsSync(path.join(project.exportDir(), 'hero', 'hero-cutout.png'))).toBe(false);
    expect(fs.readFileSync(r.preview, 'utf8')).not.toContain('window.CutoutSprite = CutoutSprite');
  });

  it('marks the export stale when the joints it was cut along change', async () => {
    const project = await rigged();
    setCutout(project, { assetId: 'hero', animations: ['walk'] });
    await exportAsset(project, 'hero');
    expect(project.exportState('hero')).toMatchObject({ stale: false });
    const req = await createPoseRequest(project, { assetId: 'hero', directions: ['s'] });
    const joints = frontBody();
    joints.NECK.x += 2;
    await submitRequest(project, req.id, { poses: { s: joints } });
    expect(project.exportState('hero')).toMatchObject({ stale: true });
  });

  it('says what is missing', async () => {
    const project = await rigged();
    project.createAsset({ id: 'bare', kind: 'character', description: 'd', canvas: { width: 64, height: 64 }, directions: ['s'] });
    expect(() => setCutout(project, { assetId: 'bare' })).toThrow(/rest poses/);
    await expect(buildCutout(project, project.asset('hero'), { animations: ['moonwalk'] })).rejects.toThrow(/no animation moonwalk/);
    fs.rmSync(path.join(project.assetDir('hero'), 'frames'), { recursive: true });
    await expect(buildCutout(project, project.asset('hero'), {})).rejects.toThrow(/normalise_frames/);
  });

  it('warns about a direction with no rest pose, and still does the rest', async () => {
    const project = await rigged();
    const asset = project.asset('hero');
    delete asset.rig!.rest.n;
    project.saveAsset(asset);
    const build = await buildCutout(project, project.asset('hero'), { animations: ['walk'] });
    expect(build.warnings.join()).toMatch(/n: no rest pose/);
    expect(Object.keys(build.rig.directions)).toEqual(['s', 'w', 'e']);
  });

  it('cuts from the frames before effects, so a shadow stays on the ground', async () => {
    const project = await rigged();
    project.updateAsset('hero', { effects: [{ type: 'drop_shadow', shape: 'ellipse', colour: '#000000', opacity: 0.5 }] });
    await normaliseAsset(project, { assetId: 'hero' });
    const build = await buildCutout(project, project.asset('hero'), { directions: ['s'], animations: ['walk'] });
    expect(build.warnings).toEqual([]);
  });
});

describe('held items, points and normals (Phase 19)', () => {
  async function rigged() {
    const project = new Project(tempDir());
    project.init({ name: 'cut19' });
    project.createAsset({ id: 'hero', kind: 'character', description: 'd', canvas: { width: 64, height: 64 }, directions: ['s', 'w', 'e'], mirror: { e: 'w' } });
    project.writeFrames('hero', 'raw', 'stand', 's', [await encode(drawFront())]);
    project.writeFrames('hero', 'raw', 'stand', 'w', [await encode(drawSide())]);
    await normaliseAsset(project, { assetId: 'hero' });
    createSkeleton(project);
    const size = { width: 64, height: 64 };
    project.updateAsset('hero', { rig: { skeleton: 'humanoid', rest: { s: { animation: 'stand', size, joints: frontBody(), source: 'estimate' }, w: { animation: 'stand', size, joints: sideBody(), source: 'estimate' } } } });
    // a sword: a 3×12 blade on a 3×3 grip, drawn upright
    const sword = blank(8, 16);
    fillRect(sword, 3, 0, 2, 12, [200, 200, 220]);
    fillRect(sword, 2, 12, 4, 3, [120, 70, 30]);
    fs.writeFileSync(path.join(project.root, 'sword.png'), await encode(sword));
    return project;
  }

  it('bakes named points, and holds an item at one that turns with the bone but never stretches', async () => {
    const project = await rigged();
    const build = await buildCutout(project, project.asset('hero'), {
      animations: ['walk'],
      points: [{ name: 'hand-r', bone: 'forearm_r' }],
      held: [{ name: 'sword', bone: 'forearm_r', image: 'sword.png' }],
    });
    expect(build.warnings).toEqual([]);
    const s = build.rig.directions.s as { parts: { bone: string; joint: { x: number; y: number } }[]; points: Record<string, { x: number; y: number }> };
    const pivot = project.asset('hero').pivot;
    // the right wrist, frontBody's RIGHT ARM at (32 − 7, 38)
    expect(s.points['hand-r']).toMatchObject({ x: 25 - pivot.x, y: 38 - pivot.y });
    const order = s.parts.map(p => p.bone);
    expect(order.indexOf('held:sword')).toBe(order.indexOf('forearm_r') + 1);
    expect(s.parts.find(p => p.bone === 'held:sword')!.joint).toEqual({ x: s.points['hand-r'].x, y: s.points['hand-r'].y });
    const walk = build.rig.animations.walk.directions.s;
    expect(walk['point:hand-r.x']).toBeDefined();
    expect(walk['held:sword.rotation']).toBeDefined();
    // never stretched: its scale stays 1 while the forearm's changes
    expect(new Set((walk['held:sword.scale'] as TrackOptions).stops.map(x => x.value))).toEqual(new Set([1]));
    expect(Object.keys(build.atlas.regions)).toContain('s_held_sword');
    // behind: just before the bone instead
    const behind = await buildCutout(project, project.asset('hero'), { animations: ['walk'], held: [{ name: 'sword', bone: 'forearm_r', image: 'sword.png', behind: true }] });
    const b = (behind.rig.directions.s as { parts: { bone: string }[] }).parts.map(p => p.bone);
    expect(b.indexOf('held:sword')).toBe(b.indexOf('forearm_r') - 1);
    await expect(buildCutout(project, project.asset('hero'), { held: [{ name: 'x', bone: 'tail', image: 'sword.png' }] })).rejects.toThrow(/doesn't have/);
  });

  it("cuts each part's normals from the still's, into a sheet that lines up", async () => {
    const project = await rigged();
    for (const d of ['s', 'w']) {
      const n = blank(64, 64);
      for (let i = 0; i < 64 * 64; i++) n.data.set([128, 128, 255, 255], i * 4);
      project.writeFrames('hero', 'normals', 'stand', d, [await encode(n)]);
    }
    const build = await buildCutout(project, project.asset('hero'), { animations: ['walk'], normals: true });
    expect(build.normalsSheet).toBeDefined();
    const [colour, normals] = [await decode(build.sheet), await decode(build.normalsSheet!)];
    expect([normals.width, normals.height]).toEqual([colour.width, colour.height]);
    // visible in one, visible in the other, place for place
    for (let i = 3; i < colour.data.length; i += 4) expect(normals.data[i] > 0).toBe(colour.data[i] > 0);
    const part = (build.rig.directions.s as { parts: { normals?: string }[] }).parts[0];
    expect(part.normals).toMatch(/^hero-cutout-normals-atlas_s_/);
    // without normal maps: a warning, and none
    fs.rmSync(path.join(project.assetDir('hero'), 'normals'), { recursive: true });
    const none = await buildCutout(project, project.asset('hero'), { animations: ['walk'], normals: true });
    expect(none.normalsSheet).toBeUndefined();
    expect(none.warnings.join()).toMatch(/no normal map/);
  });
});

describe('CutoutSprite attachment points (Phase 19)', () => {
  class Motion {
    progress = 0;
    current: Record<string, number> = { 'point:hand.x': 5, 'point:hand.y': -10, 'point:hand.rotation': 0.5 };
    constructor(readonly options: unknown) {}
    update() {}
  }
  const rig = {
    directions: { w: { parts: [], points: { hand: { x: 3, y: -12, rotation: 1 } } }, e: { mirror: 'w' } },
    animations: { walk: { duration: 1, mode: 'repeat', directions: { w: {} } } },
  };

  it('reads a point from the motion, else its rest place, and flips it for a flipped direction', () => {
    const sprite = new CutoutSprite(rig as never, (n: string) => n, Motion);
    sprite.direction = 'w';
    expect(sprite.getAttachmentPoint('hand')).toEqual({ x: 3, y: -12, rotation: 1 });
    sprite.play('walk');
    expect(sprite.getAttachmentPoint('hand')).toEqual({ x: 5, y: -10, rotation: 0.5 });
    sprite.direction = 'e';
    expect(sprite.getAttachmentPoint('hand')).toEqual({ x: 1 - 5, y: -10, rotation: Math.PI - 0.5 });
    expect(sprite.getAttachmentPoint('foot')).toBeUndefined();
  });
});

describe('CutoutSprite', () => {
  /** MultiAnimation's surface, with time run by hand */
  class FakeMotion {
    progress = 0;
    current: Record<string, number>;
    constructor(readonly options: Record<string, unknown>) {
      this.current = { 'torso.x': 0 };
    }
    update() {}
  }

  const rig = {
    directions: { s: { parts: [] }, w: { parts: [] }, e: { mirror: 'w' } },
    animations: {
      walk: { duration: 1, mode: 'repeat', directions: { s: { tag: 's' }, w: { tag: 'w' } } },
      die: { duration: 1, mode: 'play-once-and-stop', directions: { s: { tag: 's' } } },
      flinch: { duration: 1, mode: 'play-once-and-reset', directions: { s: { tag: 's' } } },
    },
  };
  const sprite = () => new CutoutSprite(rig, (n: string) => n, FakeMotion);

  it('starts at rest in the first direction', () => {
    const s = sprite();
    expect(s.direction).toBe('s');
    expect(s.motion).toBeUndefined();
    expect(s.animations).toEqual(['walk', 'die', 'flinch']);
  });

  it('refuses an animation it does not have, and ignores an unknown direction', () => {
    const s = sprite();
    expect(() => s.play('dance')).toThrow(/No cut-out animation/);
    s.direction = 'up';
    expect(s.direction).toBe('s');
  });

  it('keeps its place through a turn', () => {
    const s = sprite();
    s.play('walk');
    s.update(0.3);
    s.direction = 'w';
    expect(s.motion.options).toEqual({ tag: 'w' });
    expect(s.motion.progress).toBeCloseTo(0.3);
    s.direction = 'e';
    expect(s.source).toBe('w');
    expect(s.motion.progress).toBeCloseTo(0.3);
  });

  it('wraps a loop', () => {
    const s = sprite();
    s.play('walk');
    s.update(1.25);
    expect(s.progress).toBeCloseTo(0.25);
    expect(s.finished).toBe(false);
  });

  it('holds the end of a one-shot, or goes back to rest', () => {
    const s = sprite();
    s.play('die');
    s.update(2);
    expect(s.finished).toBe(true);
    expect(s.progress).toBe(1);
    expect(s.motion).toBeDefined();
    s.play('flinch');
    s.update(2);
    expect(s.motion).toBeUndefined();
  });
});
