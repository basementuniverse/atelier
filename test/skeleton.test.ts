import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createServer } from '../src/mcp/server.js';
import { Project } from '../src/core/project.js';
import { Skeleton, type RigJoint } from '../src/core/schema.js';
import {
  JOINTS,
  MOTION_TEMPLATES,
  MOTION_TEMPLATE_NAMES,
  boneLengths,
  completeJoints,
  fitRest,
  frameProgress,
  humanoid,
  motionJoints,
  poseAt,
  posedJoints,
  restAngles,
  trackValue,
  type Joints,
} from '../src/core/skeleton.js';
import { animateFromSkeleton, cameraPitch, createSkeleton, estimateRest, renderGuides, resolveSkeleton, setMotion } from '../src/core/rig.js';
import { normaliseAsset } from '../src/core/ops.js';
import { exportAsset } from '../src/export/export.js';
import { collectPending } from '../src/core/pipeline.js';
import { budgetStatus } from '../src/core/costs.js';
import { FOLLOW_WARN, limbCoverage, qaReport, qaSkeletonFollow, qaWalkCycle } from '../src/core/qa.js';
import { createPoseRequest, posePreview, submitRequest } from '../src/core/human.js';
import { PixelLabClient, skeletonGenerations } from '../src/providers/pixellab.js';
import { Providers } from '../src/providers/registry.js';
import { blank, decode, encode, imageSize } from '../src/image/raw.js';
import { fakePixelLabSkeleton } from './fakes.js';
import { figurePng, fillRect, tempDir } from './helpers.js';

const skeleton = humanoid('humanoid');
const side = { pitch: 0, direction: 'right' };

/** A rest pose standing with its feet on y = 60: legs as long as given, torso and arms fixed */
function body(legs: number, cx = 32): Joints {
  const hip = 60 - legs;
  const joint = (x: number, y: number): RigJoint => ({ x: cx + x, y });
  const limbs = (name: string, s: number): Joints => ({
    [`${name} SHOULDER`]: joint(s * 6, hip - 16),
    [`${name} ELBOW`]: joint(s * 7, hip - 9),
    [`${name} ARM`]: joint(s * 7, hip - 2),
    [`${name} HIP`]: joint(s * 3, hip),
    [`${name} KNEE`]: joint(s * 3, hip + legs / 2),
    [`${name} LEG`]: joint(s * 3, 60),
    [`${name} EYE`]: joint(s * 2, hip - 22),
    [`${name} EAR`]: joint(s * 4, hip - 22),
  });
  return { NOSE: joint(0, hip - 21), NECK: joint(0, hip - 17), ...limbs('LEFT', 1), ...limbs('RIGHT', -1) };
}

describe('tracks', () => {
  it('evaluates stops the way Animation does', () => {
    const track = { stops: [{ progress: 0, value: 10 }, { progress: 0.5, value: 20 }, { progress: 1, value: 0 }] };
    expect(trackValue(track, 0)).toBe(10);
    expect(trackValue(track, 0.25)).toBe(15);
    expect(trackValue(track, 0.5)).toBe(20);
    expect(trackValue(track, 0.75)).toBe(10);
    expect(trackValue(track, 1)).toBe(0);
    // eased inside each pair of stops, not over the whole track
    const eased = { ...track, interpolationFunction: 'ease-in-quad' as const };
    expect(trackValue(eased, 0.25)).toBeCloseTo(12.5);
    expect(trackValue(eased, 0.5)).toBe(20);
    // before the first stop and after the last, a track holds
    expect(trackValue({ stops: [{ progress: 0.25, value: 5 }, { progress: 0.75, value: 9 }] }, 0)).toBe(5);
    expect(trackValue({ stops: [{ progress: 0.25, value: 5 }, { progress: 0.75, value: 9 }] }, 1)).toBe(9);
  });

  it('spaces frames so that loops never repeat their first frame', () => {
    expect([0, 1, 2, 3].map(i => frameProgress(i, 4, 'repeat'))).toEqual([0, 0.25, 0.5, 0.75]);
    expect([0, 1, 2].map(i => frameProgress(i, 3, 'play-once-and-stop'))).toEqual([0, 0.5, 1]);
  });
});

describe('templates', () => {
  it('are valid, and every loop closes', () => {
    for (const name of MOTION_TEMPLATE_NAMES) {
      const motion = MOTION_TEMPLATES[name]();
      expect(() => Skeleton.parse({ ...skeleton, animations: { [name]: motion } })).not.toThrow();
      for (const track of Object.values(motion.tracks)) expect(trackValue(track, 1)).toBeCloseTo(trackValue(track, 0));
    }
  });

  it('keep the planted foot on the ground on a contact frame, on either side', () => {
    const rest = body(24);
    const motion = MOTION_TEMPLATES['walk-8']();
    const frames = motionJoints(skeleton, motion, rest, side);
    expect(frames).toHaveLength(8);
    const [a, b] = [frames[0], frames[4]];
    // left heel down and forward on frame 0, right on frame 4
    expect(a['LEFT LEG'].y).toBeCloseTo(60, 5);
    expect(b['RIGHT LEG'].y).toBeCloseTo(60, 5);
    expect(a['LEFT LEG'].x).toBeGreaterThan(rest['LEFT LEG'].x + 4);
    expect(a['RIGHT LEG'].x).toBeLessThan(rest['RIGHT LEG'].x - 4);
    expect(b['RIGHT LEG'].x).toBeGreaterThan(b['LEFT LEG'].x);
    // nothing goes through the floor, on any frame
    for (const f of frames) expect(Math.max(f['LEFT LEG'].y, f['RIGHT LEG'].y)).toBeCloseTo(60, 5);
    // arms swing against the legs
    expect(a['LEFT ARM'].x - rest['LEFT ARM'].x).toBeLessThan(0);
    expect(a['RIGHT ARM'].x - rest['RIGHT ARM'].x).toBeGreaterThan(0);
    // the hips ride highest as the legs pass under them
    expect(frames[2]['LEFT HIP'].y).toBeLessThan(frames[0]['LEFT HIP'].y);
  });

  it('space a walk evenly enough that no step gets left undrawn', () => {
    const rest = body(24);
    for (const direction of ['s', 'n', 'w']) {
      const frames = motionJoints(skeleton, MOTION_TEMPLATES['walk-8'](), rest, { pitch: 30, direction });
      const limbs = ['LEFT LEG', 'RIGHT LEG', 'LEFT KNEE', 'RIGHT KNEE', 'LEFT ARM', 'RIGHT ARM'];
      const steps = frames.map((a, i) => {
        const b = frames[(i + 1) % frames.length];
        return limbs.reduce((t, l) => t + Math.hypot(a[l].x - b[l].x, a[l].y - b[l].y), 0);
      });
      const median = [...steps].sort((x, y) => x - y)[4];
      // live, steps near half the median came back nearly unchanged
      expect(Math.min(...steps) / median).toBeGreaterThan(0.7);
    }
  });

  it('lift both feet off the ground in a run', () => {
    const frames = motionJoints(skeleton, MOTION_TEMPLATES['run-6'](), body(24), side);
    expect(Math.max(frames[0]['LEFT LEG'].y, frames[0]['RIGHT LEG'].y)).toBeCloseTo(60, 5);
    expect(Math.max(frames[2]['LEFT LEG'].y, frames[2]['RIGHT LEG'].y)).toBeLessThan(59);
  });

  it('keep the feet planted while idling', () => {
    const frames = motionJoints(skeleton, MOTION_TEMPLATES.idle(), body(24), side);
    for (const f of frames) expect(f['LEFT LEG'].y).toBeCloseTo(60, 5);
    expect(frames[2]['LEFT HIP'].y).toBeGreaterThan(frames[0]['LEFT HIP'].y);
  });
});

describe('retargeting', () => {
  const walk = MOTION_TEMPLATES['walk-8']();

  it('leaves the rest pose alone', () => {
    const rest = body(24);
    const same = posedJoints(skeleton, rest, { pitch: 30, direction: 's' }, { angles: restAngles(skeleton), rootX: 0, rootY: 0 }, { groundLock: true });
    for (const label of JOINTS) {
      expect(same[label].x).toBeCloseTo(rest[label].x, 6);
      expect(same[label].y).toBeCloseTo(rest[label].y, 6);
    }
  });

  it('keeps each character its own proportions: one motion, two bodies', () => {
    const [tall, short] = [body(32), body(16)];
    const stride = (rest: Joints) => {
      const frames = motionJoints(skeleton, walk, rest, side);
      return frames[0]['LEFT LEG'].x - frames[4]['LEFT LEG'].x;
    };
    // long legs take a stride in proportion
    expect(stride(tall) / stride(short)).toBeCloseTo(2, 5);
    // and the body above the hips doesn't stretch
    const frame = motionJoints(skeleton, walk, short, side)[2];
    expect(frame.NECK.y - frame['LEFT HIP'].y).toBeCloseTo(short.NECK.y - short['LEFT HIP'].y, 0);
  });

  it('turns the motion with the direction', () => {
    const rest = body(24);
    const pitch = 30;
    const heel = (direction: string) => motionJoints(skeleton, walk, rest, { pitch, direction })[0]['LEFT LEG'];
    expect(heel('e').x).toBeGreaterThan(rest['LEFT LEG'].x + 4);
    expect(heel('w').x).toBeLessThan(rest['LEFT LEG'].x - 4);
    // towards the camera the stride barely moves sideways, and shows as height on the ground
    expect(heel('s').x).toBeCloseTo(rest['LEFT LEG'].x, 5);
    expect(heel('s').y).toBeGreaterThan(rest['LEFT LEG'].y + 2);
    expect(heel('n').y).toBeLessThan(rest['LEFT LEG'].y - 1);
    // a diagonal falls between its neighbours
    expect(heel('sw').x).toBeLessThan(rest['LEFT LEG'].x);
    expect(heel('sw').x).toBeGreaterThan(heel('w').x);
  });

  it('plants each foot on its own mark when the legs differ in length', () => {
    // estimates measure the far leg shorter (seen live: 20 px against 17)
    const rest = body(24);
    rest['RIGHT KNEE'] = { ...rest['RIGHT KNEE'], y: rest['RIGHT KNEE'].y - 2 };
    rest['RIGHT LEG'] = { ...rest['RIGHT LEG'], y: rest['RIGHT LEG'].y - 4 };
    const frames = motionJoints(skeleton, walk, rest, side);
    expect(frames[0]['LEFT LEG'].y).toBeCloseTo(rest['LEFT LEG'].y, 5);
    expect(frames[4]['RIGHT LEG'].y).toBeCloseTo(rest['RIGHT LEG'].y, 5);
  });

  it('undoes the camera when reading bone lengths', () => {
    const rest = body(24);
    const flat = boneLengths(skeleton, rest, 0);
    const tilted = boneLengths(skeleton, rest, 60);
    expect(flat.thigh_l).toBeCloseTo(12);
    expect(flat.root).toBe(0);
    expect(flat.torso).toBeCloseTo(17);
    expect(tilted.thigh_l).toBeCloseTo(24);
  });

  it('applies body moves in leg lengths', () => {
    const rest = body(24);
    const moved = posedJoints(skeleton, rest, side, { angles: restAngles(skeleton), rootX: 0.5, rootY: 0.25 });
    expect(moved.NECK.x - rest.NECK.x).toBeCloseTo(12);
    expect(moved.NECK.y - rest.NECK.y).toBeCloseTo(6);
  });

  it('reads a pose at any progress', () => {
    const pose = poseAt(skeleton, walk, 0);
    expect(pose.angles.thigh_l).toBe(65);
    expect(pose.angles.thigh_r).toBe(112);
    expect(pose.angles.head).toBe(0);
  });
});

describe('rest poses', () => {
  it('fills in a head it can guess, and reports what it cannot', () => {
    const rest = body(24);
    const { NOSE, 'LEFT EYE': _a, 'RIGHT EYE': _b, ...back } = rest;
    const seen = completeJoints(back);
    expect(seen.filled.sort()).toEqual(['LEFT EYE', 'NOSE', 'RIGHT EYE']);
    expect(seen.missing).toEqual([]);
    expect(seen.joints.NOSE.y).toBeCloseTo(rest['LEFT EAR'].y);

    const { 'LEFT EAR': _c, 'RIGHT EAR': _d, ...headless } = back;
    expect(completeJoints(headless).joints.NOSE.y).toBeLessThan(rest.NECK.y);

    const { 'LEFT KNEE': _e, ...kneeless } = rest;
    expect(completeJoints(kneeless).missing).toEqual(['LEFT KNEE']);
  });

  it('fits a typical body inside a sprite, with the joints turning with the character', () => {
    const box = { left: 20, top: 4, right: 43, bottom: 61 };
    const south = fitRest(box, 's', 30);
    expect(Object.keys(south).sort()).toEqual([...JOINTS].sort());
    expect(south['LEFT HIP'].x).toBeGreaterThan(south['RIGHT HIP'].x);
    const north = fitRest(box, 'n', 30);
    expect(north['LEFT HIP'].x).toBeLessThan(north['RIGHT HIP'].x);
    const east = fitRest(box, 'e', 30);
    expect(east['LEFT HIP'].x).toBeCloseTo(east['RIGHT HIP'].x);
    // the character's left is the far side when it faces east
    expect(east['LEFT HIP'].y).toBeLessThan(east['RIGHT HIP'].y);
    for (const j of Object.values(south)) expect(j.y).toBeLessThanOrEqual(62);
  });
});

/** A project with characters standing in raw/stand */
async function studio(opts: { size?: number; projection?: 'three-quarter' | 'side' } = {}) {
  const project = new Project(tempDir());
  project.init({ projection: opts.projection });
  return project;
}

async function character(project: Project, id: string, size = 64, directions: string | string[] = '4') {
  project.createAsset({ id, description: `a ${id}`, canvas: { width: size, height: size }, directions });
  const asset = project.asset(id);
  for (const d of asset.directions) {
    if (d in asset.mirror) continue;
    project.writeFrames(id, 'raw', 'stand', d, [await figurePng({ size, canvas: size })]);
  }
  project.updateAsset(id, { animations: { stand: { frames: 1, fps: 1 } }, defaultAnimation: 'stand' });
  return asset;
}

describe('skeleton files', () => {
  it('stores a skeleton in the project, and adds templates without replacing motions', async () => {
    const project = await studio();
    const first = createSkeleton(project, { templates: ['walk-8'] });
    expect(first.added).toEqual(['walk']);
    expect(project.listSkeletons()).toEqual(['humanoid']);
    expect(fs.existsSync(path.join(project.art, 'skeletons/humanoid.json'))).toBe(true);
    setMotion(project, { animation: 'walk', duration: 2 });
    const again = createSkeleton(project);
    expect(again.added.sort()).toEqual(['idle', 'run']);
    expect(project.skeleton('humanoid').animations.walk.duration).toBe(2);
  });

  it('refuses tracks for bones it does not have', async () => {
    expect(() => Skeleton.parse({ ...skeleton, animations: { x: { duration: 1, tracks: { tail: { stops: [{ progress: 0, value: 0 }] } } } } })).toThrow(/no bone/);
    expect(() => Skeleton.parse({ ...skeleton, poses: { a: { wing: 1 } } })).toThrow(/no bone/);
    expect(() => Skeleton.parse({ ...skeleton, bones: [{ name: 'a', parent: 'b' }, { name: 'b' }], feet: [], keypointMap: {} })).toThrow(/must come before/);
    const project = await studio();
    createSkeleton(project);
    expect(() => setMotion(project, { animation: 'wave', keys: [{ at: 0, bones: { tail: 1 } }] })).toThrow(/no bone/);
  });

  it('builds a motion from key poses, and a loop closes itself', async () => {
    const project = await studio();
    createSkeleton(project);
    const saved = setMotion(project, {
      animation: 'wave',
      poses: { up: { upperarm_r: 20 } },
      keys: [
        { at: 0, bones: { upperarm_r: 180, forearm_r: -10 } },
        { at: 0.5, pose: 'up', bones: { forearm_r: -40 } },
      ],
      easing: 'ease-in-out-sine',
      frames: 6,
    });
    const wave = saved.animations.wave;
    expect(saved.poses.up).toEqual({ upperarm_r: 20 });
    expect(wave.tracks.upperarm_r.stops).toEqual([{ progress: 0, value: 180 }, { progress: 0.5, value: 20 }, { progress: 1, value: 180 }]);
    expect(wave.tracks.upperarm_r.interpolationFunction).toBe('ease-in-out-sine');
    expect(wave.duration).toBeCloseTo(0.6);

    const once = setMotion(project, { animation: 'bow', mode: 'play-once-and-stop', keys: [{ at: 0, bones: { torso: -90 } }, { at: 0.8, bones: { torso: -40 } }] });
    expect(once.animations.bow.tracks.torso.stops).toHaveLength(2);

    expect(() => setMotion(project, { animation: 'empty' })).toThrow(/template, keys or tracks/);
    expect(() => setMotion(project, { animation: 'walk', contacts: [9] })).toThrow(/Contacts/);
    expect(() => setMotion(project, { animation: 'walk', keys: [{ at: 0, pose: 'nope' }] })).toThrow(/no pose "nope"/);
  });

  it('picks the skeleton an operation means', async () => {
    const project = await studio();
    // none yet: makes the standard one
    expect(resolveSkeleton(project).id).toBe('humanoid');
    createSkeleton(project, { id: 'beast' });
    expect(() => resolveSkeleton(project)).toThrow(/Several skeletons/);
    expect(resolveSkeleton(project, undefined, 'beast').id).toBe('beast');
  });

  it('takes the camera from the view', async () => {
    const project = await studio();
    expect(cameraPitch(project)).toBe(30);
    project.updateStyleGuide({ providerStyle: { pixellab: { view: 'high top-down' } } });
    expect(cameraPitch(project)).toBe(50);
    expect(cameraPitch(await studio({ projection: 'side' }))).toBe(0);
  });
});

describe('skeleton_estimate', () => {
  it('turns keypoints into rest poses in the still\'s own pixels', async () => {
    const project = await studio();
    await character(project, 'hero', 64, '8');
    const { client, calls } = fakePixelLabSkeleton({ hide: ['NOSE'] });
    const r = await estimateRest(project, Providers.of({ pixellab: client }), { assetId: 'hero' });

    // mirrored directions are flips, so they need no pose
    expect(calls.map(c => c.url.split('/').pop())).toEqual(Array(5).fill('estimate-skeleton'));
    const asset = project.asset('hero');
    expect(Object.keys(asset.rig!.rest).sort()).toEqual(['n', 'nw', 's', 'sw', 'w']);
    expect(asset.rig!.skeleton).toBe('humanoid');
    const rest = asset.rig!.rest.s;
    expect(rest).toMatchObject({ animation: 'stand', size: { width: 64, height: 64 }, source: 'estimate' });
    expect(Object.keys(rest.joints).sort()).toEqual([...JOINTS].sort());
    expect(rest.joints['LEFT KNEE'].y).toBeGreaterThan(30);
    expect(rest.joints['LEFT KNEE'].z).toBeTypeOf('number');
    expect(r.warnings[0]).toMatch(/^s: guessed NOSE/);
    expect((await decode(r.sheet)).width).toBeGreaterThan(64);

    // 0.1 generations each, recorded as they go
    expect(budgetStatus(project).session.units['pixellab:generations']).toBeCloseTo(0.5);
    expect(project.provenance('hero').filter(e => e.op === 'skeleton_estimate')).toHaveLength(5);
  });

  it('reads a real response (hero facing west, 1 Nov 2026)', async () => {
    const project = await studio();
    await character(project, 'hero', 92);
    const fixture = fs.readFileSync(path.join(import.meta.dirname, 'fixtures/estimate-skeleton.json'), 'utf8');
    const fetchImpl = (async () => new Response(fixture, { status: 200, headers: { 'content-type': 'application/json' } })) as unknown as typeof fetch;
    const client = new PixelLabClient({ apiKey: 't', fetch: fetchImpl, pollInterval: 1 });
    const r = await estimateRest(project, Providers.of({ pixellab: client }), { assetId: 'hero', directions: ['w'] });
    expect(r.warnings).toEqual([]);

    const rest = project.asset('hero').rig!.rest.w;
    expect(Object.keys(rest.joints).sort()).toEqual([...JOINTS].sort());
    // left is the near side when facing west, so it's lower on screen, and the nose leads
    expect(rest.joints['LEFT LEG'].y).toBeGreaterThan(rest.joints['RIGHT LEG'].y);
    expect(rest.joints.NOSE.x).toBeLessThan(rest.joints.NECK.x);
    // fractional z_index (-3.5) comes back whole, as the v3 endpoint requires
    for (const j of Object.values(rest.joints)) expect(Number.isInteger(j.z)).toBe(true);
    expect(budgetStatus(project).session.units['pixellab:generations']).toBeCloseTo(0.1);

    // it drives a motion from that pose: the walk stays on the rest pose's own ground
    const frames = motionJoints(skeleton, MOTION_TEMPLATES['walk-8'](), rest.joints, { pitch: 30, direction: 'w' });
    expect(frames[0]['LEFT LEG'].x).toBeLessThan(rest.joints['LEFT LEG'].x);
    expect(frames[0]['LEFT LEG'].y).toBeCloseTo(rest.joints['LEFT LEG'].y, 5);
    expect(frames[4]['RIGHT LEG'].y).toBeCloseTo(rest.joints['RIGHT LEG'].y, 5);
  });

  it('reads labels and pixels it was not promised', async () => {
    const project = await studio();
    await character(project, 'hero');
    const fetchImpl = (async () =>
      new Response(JSON.stringify({ keypoints: [{ x: 32, y: 16, label: 'left_knee' }, { x: 'bad', y: 1, label: 'NECK' }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })) as unknown as typeof fetch;
    const client = new PixelLabClient({ apiKey: 't', fetch: fetchImpl, pollInterval: 1 });
    const r = await estimateRest(project, Providers.of({ pixellab: client }), { assetId: 'hero', directions: ['s'] });
    expect(project.asset('hero').rig!.rest.s.joints['LEFT KNEE']).toEqual({ x: 32, y: 16 });
    expect(r.warnings.join()).toMatch(/s: no NOSE|s: no NECK/);
  });

  it('keeps the directions it got when another one fails', async () => {
    const project = await studio();
    await character(project, 'hero');
    const { client } = fakePixelLabSkeleton({ failEstimates: [2] });
    const providers = Providers.of({ pixellab: client });
    const r = await estimateRest(project, providers, { assetId: 'hero' });
    expect(Object.keys(project.asset('hero').rig!.rest).sort()).toEqual(['n', 's']);
    expect(r.warnings[0]).toMatch(/^w: estimate failed: .*HTTP 500/);
    expect(r.warnings.at(-1)).toBe('Run skeleton_estimate again with directions: ["w"].');
    // the sheet still shows what worked, and the re-run fills the gap
    expect((await decode(r.sheet)).width).toBeGreaterThan(64);
    await estimateRest(project, providers, { assetId: 'hero', directions: ['w'] });
    expect(Object.keys(project.asset('hero').rig!.rest).sort()).toEqual(['n', 's', 'w']);
  });

  it('fails outright when every direction fails', async () => {
    const project = await studio();
    await character(project, 'hero');
    const { client } = fakePixelLabSkeleton({ failEstimates: [1, 2, 3] });
    await expect(estimateRest(project, Providers.of({ pixellab: client }), { assetId: 'hero' })).rejects.toThrow(/HTTP 500/);
  });

  it('says when no skeleton comes back', async () => {
    const project = await studio();
    await character(project, 'hero');
    const fetchImpl = (async () => new Response('{"keypoints":[]}', { status: 200, headers: { 'content-type': 'application/json' } })) as unknown as typeof fetch;
    const client = new PixelLabClient({ apiKey: 't', fetch: fetchImpl, pollInterval: 1 });
    const r = await estimateRest(project, Providers.of({ pixellab: client }), { assetId: 'hero', directions: ['s'] });
    expect(r.warnings).toEqual(['s: pixellab found no skeleton in the image.']);
    expect(project.asset('hero').rig!.rest.s).toBeUndefined();
  });

  it('fits a body for free when there is no PixelLab key', async () => {
    const project = await studio();
    await character(project, 'hero');
    const r = await estimateRest(project, Providers.of({}), { assetId: 'hero' });
    expect(project.asset('hero').rig!.rest.s.source).toBe('fit');
    expect(r.warnings[0]).toMatch(/typical body/);
    expect(budgetStatus(project).session.calls).toBe(0);
  });

  it('never marks an export stale', async () => {
    const project = await studio();
    await character(project, 'hero');
    project.record({ assetId: 'hero', op: 'export_asset' });
    const { client } = fakePixelLabSkeleton();
    await estimateRest(project, Providers.of({ pixellab: client }), { assetId: 'hero' });
    await estimateRest(project, Providers.of({}), { assetId: 'hero', method: 'fit' });
    expect(project.exportState('hero')).toMatchObject({ exported: true, stale: false });
  });

  it('refuses images the endpoints cannot take, before paying', async () => {
    const project = await studio();
    await character(project, 'hero', 300);
    const { client, calls } = fakePixelLabSkeleton();
    await expect(estimateRest(project, Providers.of({ pixellab: client }), { assetId: 'hero' })).rejects.toThrow(/up to 256/);
    expect(calls).toEqual([]);
  });
});

describe('skeleton_render_guides', () => {
  it('draws a motion on the character and saves the skeletons', async () => {
    const project = await studio();
    await character(project, 'hero');
    createSkeleton(project);
    await estimateRest(project, Providers.of({}), { assetId: 'hero', method: 'fit' });
    const r = await renderGuides(project, { assetId: 'hero', animation: 'walk' });
    expect(r.warnings).toEqual([]);
    expect(r.written).toHaveLength(8 * 3); // s, w and n: e is a flip
    expect(project.listFrameFiles('hero', 'guides', 'walk', 's')).toHaveLength(8);
    const guide = await decode(project.listFrameFiles('hero', 'guides', 'walk', 's')[0]);
    // a guide is the skeleton alone, on transparency
    expect(guide.data[3]).toBe(0);
  });

  it('keeps limbs that leave the frame in view', async () => {
    const project = await studio();
    createSkeleton(project);
    project.createAsset({ id: 'tight', description: 'a tight crop', canvas: { width: 32, height: 32 }, directions: ['s'] });
    project.writeFrames('tight', 'raw', 'stand', 's', [await figurePng({ size: 32, canvas: 32 })]);
    project.updateAsset('tight', { animations: { stand: { frames: 1, fps: 1 } } });
    const joints = fitRest({ left: 2, top: 1, right: 29, bottom: 31 }, 's', 30);
    project.updateAsset('tight', { rig: { skeleton: 'humanoid', rest: { s: { animation: 'stand', size: { width: 32, height: 32 }, joints, source: 'fit' } } } });
    await renderGuides(project, { assetId: 'tight', animation: 'walk' });
    const guide = await decode(project.listFrameFiles('tight', 'guides', 'walk', 's')[0]);
    // the heel reaches past the 32px still, so the guide is drawn on a bigger frame
    const scale = 6;
    expect(guide.width).toBeGreaterThan(32 * scale);
    expect(guide.width % scale).toBe(0);
  });

  it('shows a stand-in figure when there is no character', async () => {
    const project = await studio();
    createSkeleton(project);
    const r = await renderGuides(project, { animation: 'run', frames: 4 });
    expect(r.written).toEqual([]);
    expect((await decode(r.sheet)).width).toBeGreaterThan(100);
  });

  it('warns when a direction has no rest pose yet', async () => {
    const project = await studio();
    await character(project, 'hero');
    createSkeleton(project);
    const r = await renderGuides(project, { assetId: 'hero', animation: 'idle', directions: ['s'] });
    expect(r.warnings[0]).toMatch(/s: no rest pose/);
  });

  it('refuses to compare what was not drawn from a skeleton', async () => {
    const project = await studio();
    await character(project, 'hero');
    createSkeleton(project);
    await expect(renderGuides(project, { assetId: 'hero', animation: 'stand', over: 'raw' })).rejects.toThrow(/wasn't drawn from a skeleton/);
    await expect(renderGuides(project, { animation: 'walk', over: 'raw' })).rejects.toThrow(/needs an assetId/);
  });
});

describe('walk QA of skeleton animations', () => {
  async function swaying(sway: number, withSkeleton: boolean) {
    const project = await studio();
    await character(project, 'hero');
    const frames = [];
    for (let i = 0; i < 8; i++) frames.push(await figurePng({ size: 64, canvas: 64, ox: i % 2 ? sway : 0, phase: i }));
    project.writeFrames('hero', 'frames', 'walk', 'w', frames);
    project.updateAsset('hero', { animations: { walk: { frames: 8, ...(withSkeleton ? { skeleton: { id: 'humanoid', animation: 'walk', pad: 0 } } : {}) } } });
    if (withSkeleton) {
      createSkeleton(project);
      // a motion that carries the body from side to side, about 9 px
      setMotion(project, { animation: 'walk', tracks: { 'root.x': { stops: [{ progress: 0, value: 0 }, { progress: 0.5, value: 0.3 }, { progress: 1, value: 0 }] } } });
      await estimateRest(project, Providers.of({}), { assetId: 'hero', method: 'fit' });
    }
    return (await qaWalkCycle(project, { assetId: 'hero', animation: 'walk', direction: 'w' }))[0].issues.some(i => /sways/.test(i.message));
  }

  it('judges sway against what the motion asked for', async () => {
    expect(await swaying(8, false)).toBe(true);
    // what the motion asked for is no fault (live: 5.2 px asked, 5.5 drawn, over a 5.1 px limit)
    expect(await swaying(8, true)).toBe(false);
    // far past what was asked is still a fault
    expect(await swaying(20, true)).toBe(true);
  });

  it('catches a frame held inside the loop, not only at the seam', async () => {
    const project = await studio();
    await character(project, 'hero');
    const frames = [];
    for (const phase of [0, 1, 2, 3, 3, 4, 5, 6]) frames.push(await figurePng({ size: 64, canvas: 64, phase }));
    project.writeFrames('hero', 'frames', 'walk', 's', frames);
    project.updateAsset('hero', { animations: { walk: { frames: 8 } } });
    const issues = (await qaWalkCycle(project, { assetId: 'hero', animation: 'walk', direction: 's' }))[0].issues;
    expect(issues.map(i => i.message).join()).toMatch(/frame\(s\) (\d, )*4(, \d)* almost duplicate the frame before/);
  });

  async function wobbling(area: number) {
    const project = await studio();
    project.createAsset({ id: 'hero', description: 'hero', canvas: { width: 32, height: 32 }, directions: ['w'] });
    const frames = await Promise.all(
      [0, 1, 2, 3].map(async i => {
        const img = blank(32, 32);
        fillRect(img, 10, 10, 10, 20, [80, 80, 80]);
        if (i % 2) fillRect(img, 20, 10, area, 20, [80, 80, 80]);
        return encode(img);
      })
    );
    project.writeFrames('hero', 'frames', 'walk', 'w', frames);
    project.updateAsset('hero', { animations: { walk: { frames: 4 } } });
    return project;
  }
  const flagged = async (project: Project) => (await qaWalkCycle(project, { assetId: 'hero', animation: 'walk' }))[0].issues.some(i => /silhouette area/.test(i.message));

  it('allows the stride to open the outline, but still catches popping', async () => {
    const stride = await wobbling(2); // 20% of the body
    expect(await flagged(stride)).toBe(true);
    stride.updateAsset('hero', { animations: { walk: { skeleton: { id: 'humanoid', animation: 'walk', pad: 0 } } } });
    expect(await flagged(stride)).toBe(false);

    const popping = await wobbling(5); // 50%
    popping.updateAsset('hero', { animations: { walk: { skeleton: { id: 'humanoid', animation: 'walk', pad: 0 } } } });
    expect(await flagged(popping)).toBe(true);
  });
});

describe('animate_from_skeleton', () => {
  it('sends the v3 shape: the still, its skeleton, and one skeleton per frame', async () => {
    const project = await studio();
    await character(project, 'hero');
    // room around the figure, as PixelLab's own frames have
    for (const d of ['s', 'w', 'n']) project.writeFrames('hero', 'raw', 'stand', d, [await figurePng({ size: 32, canvas: 64, oy: -16 })]);
    const { client, calls } = fakePixelLabSkeleton();
    const providers = Providers.of({ pixellab: client });
    await estimateRest(project, providers, { assetId: 'hero' });
    const r = await animateFromSkeleton(project, providers, { assetId: 'hero', animation: 'walk', seed: 7, timeoutSec: 5 });
    expect(r.warnings).toEqual([]);
    expect(r.pending).toEqual([]);

    const sent = calls.filter(c => c.url.endsWith('/animate-with-skeleton-v3'));
    // the fake has one job slot, so a direction is sent again until it gets in
    expect([...new Set(sent.map(c => c.body.direction))]).toEqual(['south', 'west', 'north']);
    const body = sent[0].body;
    expect(body).toMatchObject({ description: 'a hero', action: 'walk', view: 'low top-down', seed: 7, no_background: true });
    expect(body.first_frame).toMatchObject({ type: 'base64', format: 'png' });
    expect(body.first_frame_keypoints.map((k: any) => k.label)).toEqual([...JOINTS]);
    expect(body.keypoints).toHaveLength(8);
    for (const pose of [body.first_frame_keypoints, ...body.keypoints]) {
      expect(pose).toHaveLength(18);
      for (const k of pose) {
        expect(k.x).toBeGreaterThanOrEqual(0);
        expect(k.x).toBeLessThanOrEqual(1);
        expect(k.y).toBeGreaterThanOrEqual(0);
        expect(k.y).toBeLessThanOrEqual(1);
      }
    }
    // the motion really moves the legs in the frames sent
    const leg = (i: number) => body.keypoints[i].find((k: any) => k.label === 'LEFT LEG').y;
    expect(leg(0)).not.toBeCloseTo(leg(5), 2);

    expect(body.first_frame.base64).toBe(fs.readFileSync(project.listFrameFiles('hero', 'raw', 'stand', 's')[0]).toString('base64'));

    const walk = project.asset('hero').animations.walk;
    expect(walk).toMatchObject({ frames: 8, fps: 10, mode: 'repeat', contacts: [0, 4], skeleton: { id: 'humanoid', animation: 'walk', pad: 0 } });
    const raw = project.framesOnDisk('hero', 'raw').walk;
    expect(Object.keys(raw).sort()).toEqual(['e', 'n', 's', 'w']);
    for (const d of Object.keys(raw)) expect(raw[d]).toHaveLength(8);

    // three directions at 3 generations each, on top of the estimates; v3 reports it on the job, not the submit
    expect(budgetStatus(project).session.units['pixellab:generations']).toBeCloseTo(9 + 0.3);
    expect(project.provenance('hero').filter(e => e.op === 'animate_from_skeleton')).toHaveLength(3);
  });

  it('Phase 3 gate: two different characters share one walk, and both pass QA', async () => {
    const project = await studio();
    await character(project, 'knight', 64);
    await character(project, 'goblin', 48);
    const { client, calls } = fakePixelLabSkeleton();
    const providers = Providers.of({ pixellab: client });
    createSkeleton(project);
    for (const id of ['knight', 'goblin']) {
      await estimateRest(project, providers, { assetId: id });
      const r = await animateFromSkeleton(project, providers, { assetId: id, animation: 'walk', timeoutSec: 5 });
      expect(r.warnings).toEqual([]);
      await normaliseAsset(project, { assetId: id });
      const report = await qaReport(project, id);
      expect(report.issues.filter(i => i.level === 'error')).toEqual([]);
      expect(report.status).not.toBe('fail');
    }
    // one motion: they were sent the same action, with different bodies in it
    const sent = calls.filter(c => c.url.endsWith('/animate-with-skeleton-v3') && c.body.direction === 'south');
    expect(sent.map(c => c.body.description)).toEqual(['a knight', 'a goblin']);
    for (const id of ['knight', 'goblin']) expect(project.asset(id).animations.walk.skeleton).toMatchObject({ id: 'humanoid', animation: 'walk' });
    expect(sent[0].body.keypoints[0]).not.toEqual(sent[1].body.keypoints[0]);
    expect(project.listSkeletons()).toEqual(['humanoid']);
  });

  it('adds a margin when the motion leaves the frame', async () => {
    const project = await studio();
    project.createAsset({ id: 'tight', description: 'a tight crop', canvas: { width: 32, height: 40 }, directions: ['s'] });
    project.writeFrames('tight', 'raw', 'stand', 's', [await figurePng({ size: 32, canvas: 32 })]);
    project.updateAsset('tight', { animations: { stand: { frames: 1, fps: 1 } } });
    const rest = fitRest({ left: 2, top: 1, right: 29, bottom: 31 }, 's', 30);
    project.updateAsset('tight', { rig: { skeleton: 'humanoid', rest: { s: { animation: 'stand', size: { width: 32, height: 32 }, joints: rest, source: 'fit' } } } });
    createSkeleton(project);
    const { client, calls } = fakePixelLabSkeleton();
    await animateFromSkeleton(project, Providers.of({ pixellab: client }), { assetId: 'tight', animation: 'walk', timeoutSec: 5 });

    const { pad } = project.asset('tight').animations.walk.skeleton!;
    expect(pad).toBeGreaterThan(0);
    const body = calls.find(c => c.url.endsWith('/animate-with-skeleton-v3'))!.body;
    expect(await imageSize(Buffer.from(body.first_frame.base64, 'base64'))).toEqual({ width: 32 + pad * 2, height: 32 + pad * 2 });
    // the rest skeleton moved with the sprite
    const neck = body.first_frame_keypoints.find((k: any) => k.label === 'NECK');
    expect(neck.y).toBeCloseTo((rest.NECK.y + pad) / (32 + pad * 2), 3);
    for (const k of body.keypoints.flat()) expect(k.y).toBeLessThan(1);

    // the overlay lines up with the padded frames
    const check = await renderGuides(project, { assetId: 'tight', animation: 'walk', over: 'raw' });
    expect(check.warnings).toEqual([]);
  });

  it('keeps the margin of the directions already drawn when redrawing one', async () => {
    const project = await studio();
    await character(project, 'hero');
    for (const d of ['s', 'w', 'n']) project.writeFrames('hero', 'raw', 'stand', d, [await figurePng({ size: 32, canvas: 64, oy: -16 })]);
    const { client, calls } = fakePixelLabSkeleton({ slots: 9 });
    const providers = Providers.of({ pixellab: client });
    await estimateRest(project, providers, { assetId: 'hero' });
    project.updateAsset('hero', { animations: { walk: { frames: 8, skeleton: { id: 'humanoid', animation: 'walk', pad: 6 } } } });

    await animateFromSkeleton(project, providers, { assetId: 'hero', animation: 'walk', directions: ['s'], timeoutSec: 5 });
    expect(project.asset('hero').animations.walk.skeleton!.pad).toBe(6);
    const body = calls.find(c => c.url.endsWith('-v3'))!.body;
    expect((await imageSize(Buffer.from(body.first_frame.base64, 'base64'))).width).toBe(64 + 12);

    // a different motion under the same name starts afresh
    await animateFromSkeleton(project, providers, { assetId: 'hero', animation: 'idle', as: 'walk', directions: ['s'], timeoutSec: 5 });
    expect(project.asset('hero').animations.walk.skeleton).toMatchObject({ animation: 'idle', pad: 0 });
  });

  it('shares job slots: a direction waits for a slot instead of failing', async () => {
    const project = await studio();
    await character(project, 'hero');
    const { client, calls } = fakePixelLabSkeleton({ slots: 1, donePolls: 3 });
    const providers = Providers.of({ pixellab: client });
    await estimateRest(project, providers, { assetId: 'hero' });
    const fresh = fakePixelLabSkeleton({ slots: 2, donePolls: 2 });
    const wide = await animateFromSkeleton(project, Providers.of({ pixellab: fresh.client }), { assetId: 'hero', animation: 'idle', timeoutSec: 5 });
    expect(wide.warnings.filter(w => /busy/.test(w))).toEqual([]);
    expect(calls).toHaveLength(3);
    expect(Object.keys(project.framesOnDisk('hero', 'raw').idle).sort()).toEqual(['e', 'n', 's', 'w']);
  });

  it('leaves slow jobs pending, and lists what was not sent', async () => {
    const project = await studio();
    await character(project, 'hero');
    const { client: quick } = fakePixelLabSkeleton();
    await estimateRest(project, Providers.of({ pixellab: quick }), { assetId: 'hero' });

    // one slot, jobs that won't finish inside the timeout
    const slow = fakePixelLabSkeleton({ slots: 1, donePolls: 50, pollInterval: 200 });
    const r = await animateFromSkeleton(project, Providers.of({ pixellab: slow.client }), { assetId: 'hero', animation: 'walk', timeoutSec: 0 });
    expect(r.pending).toHaveLength(1);
    expect(r.warnings.some(w => /Not sent within the 0s timeout: w, n/.test(w))).toBe(true);
    expect(r.warnings.some(w => /directions: \["w", "n"\]/.test(w))).toBe(true);
    expect(project.pending('hero')).toHaveLength(1);

    // the job survives, and job_wait picks it up
    const quickDone = Providers.of({ pixellab: new PixelLabClient({ apiKey: 't', fetch: slow.fetchImpl, pollInterval: 1 }) });
    const later = await collectPending(project, quickDone, 'hero', 5);
    expect(later.pending).toEqual([]);
    expect(project.listFrameFiles('hero', 'raw', 'walk', 's')).toHaveLength(8);
  });

  it('keeps what was sent when a later direction is refused', async () => {
    const project = await studio();
    await character(project, 'hero');
    const { client, calls } = fakePixelLabSkeleton({ reject: ['west'] });
    const providers = Providers.of({ pixellab: client });
    await estimateRest(project, providers, { assetId: 'hero' });
    const r = await animateFromSkeleton(project, providers, { assetId: 'hero', animation: 'walk', timeoutSec: 5 });
    expect(r.warnings.join()).toMatch(/w: animate request failed: .*bad direction/);
    expect(r.done).toHaveLength(2);
    expect(Object.keys(project.framesOnDisk('hero', 'raw').walk).sort()).toEqual(['n', 's']);
    expect(calls.filter(c => c.url.endsWith('-v3') && c.body.direction === 'west')).toHaveLength(1);
  });

  it('refuses early, before anything is paid for', async () => {
    const project = await studio();
    await character(project, 'hero');
    const { client, calls } = fakePixelLabSkeleton({ reject: ['south', 'west', 'north'] });
    const providers = Providers.of({ pixellab: client });
    await expect(animateFromSkeleton(project, providers, { assetId: 'hero', animation: 'walk' })).rejects.toThrow(/No rest pose for s, w, n/);
    await estimateRest(project, providers, { assetId: 'hero' });
    await expect(animateFromSkeleton(project, providers, { assetId: 'hero', animation: 'fly' })).rejects.toThrow(/no animation "fly"/);
    await expect(animateFromSkeleton(project, providers, { assetId: 'hero', animation: 'walk', frames: 2 })).rejects.toThrow(/3 to 15 frames/);
    await expect(animateFromSkeleton(project, providers, { assetId: 'hero', animation: 'walk', directions: ['x'] })).rejects.toThrow(/None of those directions/);
    expect(calls.filter(c => c.url.endsWith('-v3'))).toEqual([]);
    // the first request failing is an error, not a warning
    await expect(animateFromSkeleton(project, providers, { assetId: 'hero', animation: 'walk', directions: ['s'] })).rejects.toThrow(/bad direction/);
  });

  it('can name the animation on the asset, and resamples contacts with the frames', async () => {
    const project = await studio();
    await character(project, 'hero');
    const { client } = fakePixelLabSkeleton({ slots: 9 });
    const providers = Providers.of({ pixellab: client });
    await estimateRest(project, providers, { assetId: 'hero' });
    await animateFromSkeleton(project, providers, { assetId: 'hero', animation: 'walk', as: 'stroll', frames: 12, fps: 8, timeoutSec: 5 });
    expect(project.asset('hero').animations.stroll).toMatchObject({ frames: 12, fps: 8, contacts: [0, 6], skeleton: { animation: 'walk' } });
    expect(project.listFrameFiles('hero', 'raw', 'stroll', 's')).toHaveLength(12);
  });

  it('costs what the spec says', () => {
    expect([3, 8, 15].map(skeletonGenerations)).toEqual([2, 3, 4]);
    expect(
      Object.keys(
        PixelLabClient.skeletonBody({
          description: 'knight',
          action: 'walk',
          direction: 'south',
          firstFrame: Buffer.from('x'),
          firstFrameKeypoints: [],
          keypoints: [],
          templateId: 'dog',
        })
      ).sort()
    ).toEqual(['action', 'description', 'direction', 'first_frame', 'first_frame_keypoints', 'keypoints', 'no_background', 'template_id']);
  });
});

describe('MCP tools', () => {
  async function connect(root: string, providers: Providers) {
    const server = createServer(root, { providers });
    const client = new Client({ name: 'test', version: '0' });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    return client;
  }
  const textOf = (r: any) => r.content.filter((c: any) => c.type === 'text').map((c: any) => c.text).join('\n');
  const hasImage = (r: any) => r.content.some((c: any) => c.type === 'image');

  it('runs a character from skeleton to frames', async () => {
    const project = await studio();
    await character(project, 'hero');
    const fake = fakePixelLabSkeleton();
    const client = await connect(project.root, Providers.of({ pixellab: fake.client }));

    const created = await client.callTool({ name: 'skeleton_create', arguments: {} });
    expect(JSON.parse(textOf(created))).toMatchObject({ id: 'humanoid', file: 'art/skeletons/humanoid.json', added: ['walk', 'run', 'idle'] });

    const motion = await client.callTool({
      name: 'skeleton_animate',
      arguments: { animation: 'march', template: 'walk-8', duration: 1, keys: [{ at: 0, bones: { torso: -90 } }] },
    });
    expect(motion.isError).toBeFalsy();
    expect(textOf(motion)).toMatch(/march on humanoid: 8 frames over 1s/);

    const preview = await client.callTool({ name: 'skeleton_render_guides', arguments: { animation: 'march' } });
    expect(hasImage(preview)).toBe(true);

    const estimate = await client.callTool({ name: 'skeleton_estimate', arguments: { assetId: 'hero' } });
    expect(estimate.isError).toBeFalsy();
    expect(hasImage(estimate)).toBe(true);

    const animated = await client.callTool({ name: 'animate_from_skeleton', arguments: { assetId: 'hero', animation: 'march', timeoutSec: 5 } });
    expect(animated.isError).toBeFalsy();
    expect(textOf(animated)).toMatch(/Finished: gen_/);
    expect(hasImage(animated)).toBe(true);

    const check = await client.callTool({ name: 'skeleton_render_guides', arguments: { assetId: 'hero', animation: 'march', over: 'raw' } });
    expect(check.isError).toBeFalsy();
    expect(hasImage(check)).toBe(true);
  });

  it('reports errors as tool errors', async () => {
    const project = await studio();
    await character(project, 'hero');
    const client = await connect(project.root, Providers.of({}));
    const r = await client.callTool({ name: 'animate_from_skeleton', arguments: { assetId: 'hero', animation: 'walk' } });
    expect(r.isError).toBe(true);
  });
});

describe('skeleton QA', () => {
  /** A frame with a pose's limbs drawn on it, 3 px wide */
  function drawLimbs(pose: Joints, pad = 0) {
    const img = blank(64 + pad * 2, 64 + pad * 2);
    for (const side of ['LEFT', 'RIGHT']) {
      for (const [a, b] of [['SHOULDER', 'ELBOW'], ['ELBOW', 'ARM'], ['HIP', 'KNEE'], ['KNEE', 'LEG']]) {
        const [from, to] = [pose[`${side} ${a}`], pose[`${side} ${b}`]];
        for (let t = 0; t <= 1; t += 0.02) {
          fillRect(img, Math.floor(from.x + (to.x - from.x) * t) + pad - 1, Math.floor(from.y + (to.y - from.y) * t) + pad - 1, 3, 3, [90, 60, 40]);
        }
      }
    }
    return img;
  }

  async function drawn(frames: (pose: Joints, i: number, poses: Joints[]) => Joints, pad = 0) {
    const project = new Project(tempDir());
    project.init({ name: 'follow' });
    project.createAsset({ id: 'hero', kind: 'character', description: 'd', canvas: { width: 64, height: 64 }, directions: ['w'] });
    createSkeleton(project);
    const rest = body(20);
    project.updateAsset('hero', {
      rig: { skeleton: 'humanoid', rest: { w: { animation: 'stand', size: { width: 64, height: 64 }, joints: rest, source: 'estimate' } } },
      animations: { walk: { frames: 8, fps: 10, skeleton: { id: 'humanoid', animation: 'walk', pad } } },
    });
    const skeleton = project.skeleton('humanoid');
    const poses = motionJoints(skeleton, skeleton.animations.walk, rest, { pitch: cameraPitch(project), direction: 'w' });
    project.writeFrames('hero', 'raw', 'walk', 'w', await Promise.all(poses.map((p, i) => encode(drawLimbs(frames(p, i, poses), pad)))));
    return project;
  }

  it('counts the limbs on the sprite, not the joints', () => {
    const pose = body(20);
    expect(limbCoverage(drawLimbs(pose), pose)).toBe(1);
    expect(limbCoverage(blank(64, 64), pose)).toBe(0);
    // the arms are off the sprite, though the elbows and hands of the other pose are near it
    const moved = { ...pose, 'LEFT ARM': { x: 60, y: 10 }, 'RIGHT ARM': { x: 4, y: 10 } };
    const share = limbCoverage(drawLimbs(pose), moved);
    expect(share).toBeLessThan(0.8);
    expect(share).toBeGreaterThan(0.4);
  });

  it('passes frames that follow their skeletons, in a margin too', async () => {
    for (const pad of [0, 6]) {
      const project = await drawn(p => p, pad);
      const [report] = await qaSkeletonFollow(project, project.asset('hero'), 'walk');
      expect(report.direction).toBe('w');
      expect(report.coverage).toEqual(Array(8).fill(1));
      expect(report.issues).toEqual([]);
    }
  });

  it('flags a frame that ignored its pose, with the frame number', async () => {
    const project = await drawn((p, i, poses) => (i === 2 ? poses[6] : p));
    const report = await qaReport(project, 'hero');
    const [follow] = report.skeleton;
    expect(follow.coverage[2]).toBeLessThan(FOLLOW_WARN);
    expect(follow.coverage.filter((_, i) => i !== 2)).toEqual(Array(7).fill(1));
    expect(follow.issues[0].message).toMatch(/^frame\(s\) 2 left their pose/);
    expect(report.issues.map(i => i.message).join()).toMatch(/left their pose/);
  });

  it('skips what it cannot compare', async () => {
    const project = await drawn(p => p);
    const asset = project.asset('hero');
    expect(await qaSkeletonFollow(project, asset, 'stand')).toEqual([]);
    project.updateAsset('hero', { animations: { walk: { frames: 6 } } });
    expect(await qaSkeletonFollow(project, project.asset('hero'), 'walk')).toEqual([]);
  });
});

describe('human_pose', () => {
  async function posable() {
    const project = new Project(tempDir());
    project.init({ name: 'poses' });
    project.createAsset({ id: 'hero', kind: 'character', description: 'd', canvas: { width: 64, height: 64 }, directions: ['s', 'w', 'n', 'e'], mirror: { e: 'w' } });
    for (const d of ['s', 'w', 'n']) project.writeFrames('hero', 'raw', 'stand', d, [await figurePng({ size: 64 })]);
    createSkeleton(project);
    project.updateAsset('hero', { rig: { skeleton: 'humanoid', rest: { s: { animation: 'stand', size: { width: 64, height: 64 }, joints: body(20), source: 'estimate' } } } });
    return project;
  }
  const drawn = (joints: Joints) => Object.fromEntries(Object.entries(joints).map(([k, j]) => [k, { x: j.x, y: j.y }]));

  it('starts from the saved pose, or a typical body where there is none', async () => {
    const project = await posable();
    const req = await createPoseRequest(project, { assetId: 'hero', motion: 'walk' });
    const poses = req.payload.poses as Record<string, { source: string; joints: Joints; image: string }>;
    expect(Object.keys(poses)).toEqual(['s', 'w', 'n']); // e is a flip
    expect(poses.s).toMatchObject({ source: 'estimate', image: 'art/assets/hero/raw/stand/s/0001.png' });
    expect(poses.s.joints).toEqual(body(20));
    expect(poses.w.source).toBe('new');
    expect(Object.keys(poses.w.joints).sort()).toEqual([...JOINTS].sort());
    await expect(createPoseRequest(project, { assetId: 'hero', motion: 'moonwalk' })).rejects.toThrow(/no animation/);
    await expect(createPoseRequest(project, { assetId: 'hero', directions: ['up'] })).rejects.toThrow(/belong/);
  });

  it('previews a motion on joints that are not saved, through the real retargeting', async () => {
    const project = await posable();
    const req = await createPoseRequest(project, { assetId: 'hero', directions: ['s'] });
    const joints = body(24);
    const preview = posePreview(project, req, { direction: 's', joints: drawn(joints), motion: 'walk' });
    const motion = project.skeleton('humanoid').animations.walk;
    expect(preview.frames).toHaveLength(8);
    expect(preview.fps).toBe(10);
    expect(preview.frames[3]['LEFT KNEE'].y).toBeCloseTo(motionJoints(project.skeleton('humanoid'), motion, joints, { pitch: cameraPitch(project), direction: 's' })[3]['LEFT KNEE'].y);
  });

  it('saves what changed as human, keeps draw order, and leaves the rest alone', async () => {
    const project = await posable();
    project.updateAsset('hero', { rig: { rest: { s: { joints: { 'LEFT KNEE': { z: -3 } } } } } });
    await normaliseAndExport(project);
    const req = await createPoseRequest(project, { assetId: 'hero' });
    const poses = req.payload.poses as Record<string, { joints: Joints }>;
    const s = drawn(poses.s.joints);
    s['LEFT KNEE'] = { x: 30, y: 44 };
    const done = await submitRequest(project, req.id, { poses: { s, w: drawn(poses.w.joints) } });
    expect(done.result).toMatchObject({ changed: ['s'], saved: ['s', 'w'], redraw: [] });
    const rig = project.asset('hero').rig!;
    expect(rig.rest.s.source).toBe('human');
    expect(rig.rest.s.joints['LEFT KNEE']).toEqual({ x: 30, y: 44, z: -3 });
    // accepted as it was: kept, but it isn't anyone's reading of the sprite
    expect(rig.rest.w.source).toBe('fit');
    expect(rig.rest.n).toBeUndefined();
    expect(project.provenance('hero').at(-1)).toMatchObject({ op: 'human_pose', affectsExport: false });
    expect(project.exportState('hero')).toMatchObject({ stale: false });
  });

  it('refuses a pose with joints missing, or a direction it did not ask about', async () => {
    const project = await posable();
    const req = await createPoseRequest(project, { assetId: 'hero', directions: ['s'] });
    const s = drawn((req.payload.poses as Record<string, { joints: Joints }>).s.joints);
    await expect(submitRequest(project, req.id, { poses: { n: s } })).rejects.toThrow(/doesn't cover/);
    delete s.NECK;
    await expect(submitRequest(project, req.id, { poses: { s } })).rejects.toThrow(/no NECK/);
    expect(project.db().request(req.id)!.status).toBe('pending');
  });

  it('names the frames drawn from the old joints', async () => {
    const project = await posable();
    project.updateAsset('hero', { animations: { walk: { frames: 8, fps: 10, skeleton: { id: 'humanoid', animation: 'walk', pad: 0 } } } });
    project.writeFrames('hero', 'raw', 'walk', 's', [await figurePng({ size: 64 })]);
    const req = await createPoseRequest(project, { assetId: 'hero', directions: ['s'] });
    const s = drawn((req.payload.poses as Record<string, { joints: Joints }>).s.joints);
    s.NECK.x += 2;
    const done = await submitRequest(project, req.id, { poses: { s } });
    expect(done.result).toMatchObject({ redraw: ['walk/s'] });
  });
});

async function normaliseAndExport(project: Project) {
  await normaliseAsset(project, { assetId: 'hero', animation: 'stand' });
  await exportAsset(project, 'hero');
}
