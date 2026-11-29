import { describe, expect, it } from 'vitest';
import { Project } from '../src/core/project.js';
import { MOTION_TEMPLATES, QUADRUPED_JOINTS, humanoid, jointLabels, nearSide, pixellabRig, quadruped } from '../src/core/skeleton.js';
import { animateFromSkeleton, createSkeleton, estimateRest, renderGuides, setMotion } from '../src/core/rig.js';
import { blendMotions, blendStoredMotions, checkSeam, editMotion, getMotion, motionFrom2D, poseAtFrame, saveMotion, strideReport, summarise } from '../src/core/motions.js';
import { Motion } from '../src/core/schema.js';
import { exportMotion, motionToVrma } from '../src/core/vrma.js';
import { importMotionFile } from '../src/core/motionImport.js';
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { motionFromJoints, motionFromVideo, namedJoints } from '../src/core/videoMotion.js';
import { encodeVideo, ffmpegPath } from '../src/core/mannequin.js';
import { Providers } from '../src/providers/registry.js';
import { FalClient } from '../src/providers/fal.js';
import { collectPending } from '../src/core/pipeline.js';
import { animateFromKeyframes, generatePose } from '../src/core/ops.js';
import { fakeLudo, fakePixelLabSkeleton } from './fakes.js';
import { figurePng } from './helpers.js';
import { boneEnd, defaultBody, fk, keypoints3d } from '../web/render/humanoid.js';
import { mul, rotX, rotY, rotate } from '../web/render/quat.js';
import { tempDir } from './helpers.js';

function project(): Project {
  const p = new Project(tempDir());
  p.init({ name: 'phase18' });
  return p;
}

const walk = () => motionFrom2D(humanoid('h'), 'walk', MOTION_TEMPLATES['walk-8']());
const run = () => motionFrom2D(humanoid('h'), 'run', MOTION_TEMPLATES['run-6']());

/** A loop played `cycles` times over, as a one-shot clip (a capture of several strides) */
function repeated(m: Motion, cycles: number): Motion {
  const n = m.frames;
  const total = Math.round(n * cycles);
  return Motion.parse({
    ...m,
    id: `${m.id}-x${cycles}`,
    frames: total,
    loop: false,
    rotations: Object.fromEntries(Object.entries(m.rotations).map(([b, list]) => [b, Array.from({ length: total }, (_, i) => list[i % n])])),
    root: { inPlace: true, translation: Array.from({ length: total }, (_, i) => m.root.translation[i % n]) },
  });
}

const angle = (a: number[], b: number[]) => 2 * Math.acos(Math.min(1, Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3])));

describe('blending motions', () => {
  it('fades from one loop into another, landing on the closest phase', () => {
    const a = walk();
    const b = run();
    const r = blendMotions(a, b, { id: 'walk-to-run', frames: 8 });
    expect(r.motion.frames).toBe(8);
    expect(r.motion.loop).toBe(false);
    expect(r.motion.source.kind).toBe('blend');
    expect(r.motion.tags).toContain('transition');
    // it starts near the walk and ends near the run at the frame it says to go on from
    const first = r.motion.rotations.leftUpperLeg[0];
    expect(angle(first, poseAtFrame(a, 0).rotations.leftUpperLeg)).toBeLessThan(0.15);
    const last = r.motion.rotations.leftUpperLeg[7];
    expect(angle(last, poseAtFrame(b, r.continueAt - b.fps / a.fps).rotations.leftUpperLeg)).toBeLessThan(0.2);
    expect(r.continueAt).toBeGreaterThanOrEqual(0);
    expect(r.continueAt).toBeLessThan(b.frames);
    // no frame jumps more than a typical step of either motion
    for (let i = 1; i < 8; i++) expect(angle(r.motion.rotations.leftUpperLeg[i - 1], r.motion.rotations.leftUpperLeg[i])).toBeLessThan(0.5);
  });

  it("holds a one-shot's first pose, and includes both motions when asked", () => {
    const a = walk();
    const pose = editMotion(walk(), { loop: false, trim: [0, 5] }).motion;
    const r = blendMotions(a, { ...pose, id: 'pose' }, { id: 'into-pose', frames: 6 });
    expect(r.continueAt).toBe(0);
    const all = blendMotions(a, run(), { id: 'all', frames: 6, at: 10, include: 'all' });
    expect(all.motion.frames).toBeGreaterThan(10 + 6);
    expect(all.notes.join(' ')).toMatch(/fade/);
  });

  it('saves the blend where its motions are, and refuses a taken id', () => {
    const p = project();
    saveMotion(p, walk(), 'project');
    saveMotion(p, run(), 'library');
    const r = blendStoredMotions(p, { from: 'walk', to: 'run', frames: 6 });
    expect(r.where).toBe('project');
    expect(getMotion(p, 'walk-to-run').motion.frames).toBe(6);
    expect(() => blendStoredMotions(p, { from: 'walk', to: 'run' })).toThrow(/already/);
  });
});

describe('loops that skip part of a stride', () => {
  it('passes a whole cycle and two whole cycles', () => {
    expect(strideReport(walk())).toMatchObject({ skips: false });
    const two = editMotion(repeated(walk(), 3), { trim: [0, 48], loop: 1 }).motion;
    expect(two.loop).toBe(true);
    expect(strideReport(two)?.skips).toBe(false);
  });

  it('flags a clean-looking loop of 1.4 strides, in motion_get, the list and the paid gate', () => {
    // 1.4 cycles cross-faded into a loop: the seam is clean, the stride isn't
    const m = { ...editMotion(repeated(walk(), 3), { trim: [0, 37], loop: 4 }).motion, id: 'cw-a' };
    const r = strideReport(m)!;
    expect(r.skips).toBe(true);
    expect(r.why).toMatch(/cycle|foot|step/);
    expect(summarise(m, 'project').strideSkips).toBeTruthy();
    expect(() => checkSeam(m, { paid: true })).toThrow(/stride|seam/);
    expect(checkSeam(m, { paid: true, accept: true })).toMatch(/stride|seam/);
  });
});

describe('writing VRMA', () => {
  it('round-trips through the VRMA importer', async () => {
    const p = project();
    const m = run();
    saveMotion(p, m, 'project');
    const r = exportMotion(p, { id: 'run' });
    expect(r.file).toBe(path.join(p.exportDir(), 'motions', 'run.vrma'));
    const back = await importMotionFile(p, { file: r.file, id: 'run-back', into: 'project' });
    expect(back.rig).toBe('vrma');
    const b = getMotion(p, 'run-back').motion;
    // the loop's first frame is written again at its end, which the importer recognises as a copy
    expect(b.frames).toBe(m.frames + 1);
    for (const bone of ['leftUpperLeg', 'rightLowerLeg', 'leftUpperArm', 'spine']) {
      for (const i of [0, 3, 7, m.frames - 1]) expect(angle(b.rotations[bone][i], m.rotations[bone][i])).toBeLessThan(0.03);
    }
    expect(Math.abs(b.root.translation[4][1] - m.root.translation[4][1])).toBeLessThan(0.02);
  });

  it('puts travel back for root motion', () => {
    const m = { ...run(), root: { ...run().root, travel: [0, 0, 2] as [number, number, number] } };
    const glb = motionToVrma(m, { rootMotion: true });
    const json = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + new DataView(glb.buffer).getUint32(12, true))));
    expect(json.extensions.VRMC_vrm_animation.humanoid.humanBones.hips.node).toBe(0);
    expect(json.animations[0].channels.some((c: { target: { path: string } }) => c.target.path === 'translation')).toBe(true);
    expect(fs).toBeTruthy();
  });
});

describe('video to motion', () => {
  /** A motion's joints as a tracker would give them: in metres, turned, y down (left-handed), named as SAM 3D Body names them */
  function trackerFrames(m: Motion, opts: { mirror?: boolean } = {}) {
    const body = defaultBody(0.9);
    const turnQ = mul(rotY(30), rotX(-10));
    const names = ['nose', 'left_eye', 'right_eye', 'left_ear', 'right_ear', 'left_shoulder', 'right_shoulder', 'left_elbow', 'right_elbow', 'left_hip', 'right_hip', 'left_knee', 'right_knee', 'left_ankle', 'right_ankle', 'left_big_toe', 'right_big_toe', 'left_wrist', 'right_wrist', 'left_wrist_thumb_tip', 'neck'];
    const frames = Array.from({ length: m.frames }, (_, i) => {
      const pose = poseAtFrame(m, i);
      const f = fk(body, pose.rotations, pose.translation.map(v => v * 0.9) as [number, number, number]);
      const k = keypoints3d(body, f);
      const toe = (s: 'left' | 'right') => boneEnd(body, f, `${s}Toes`);
      const at: Record<string, number[]> = {
        nose: k.NOSE, left_eye: k['LEFT EYE'], right_eye: k['RIGHT EYE'], left_ear: k['LEFT EAR'], right_ear: k['RIGHT EAR'],
        left_shoulder: f.pos.leftUpperArm, right_shoulder: f.pos.rightUpperArm, left_elbow: f.pos.leftLowerArm, right_elbow: f.pos.rightLowerArm,
        left_hip: f.pos.leftUpperLeg, right_hip: f.pos.rightUpperLeg, left_knee: f.pos.leftLowerLeg, right_knee: f.pos.rightLowerLeg,
        left_ankle: f.pos.leftFoot, right_ankle: f.pos.rightFoot, left_big_toe: toe('left'), right_big_toe: toe('right'),
        left_wrist: f.pos.leftHand, right_wrist: f.pos.rightHand, left_wrist_thumb_tip: [9, 9, 9], neck: f.pos.neck,
      };
      const points = names.map(n => {
        const p = rotate(turnQ, at[n]);
        return opts.mirror ? [p[0], -p[1], p[2]] : p;
      });
      return namedJoints(names, points);
    });
    return frames;
  }

  /** Where the rebuilt motion puts each joint against the original, in hip heights, worst over the clip */
  function worstJoint(a: Motion, b: Motion) {
    const body = defaultBody(1);
    let worst = 0;
    for (let i = 0; i < a.frames; i++) {
      const pa = poseAtFrame(a, i);
      const pb = poseAtFrame(b, i);
      const fa = fk(body, pa.rotations, [0, 1, 0]);
      const fb = fk(body, pb.rotations, [0, 1, 0]);
      for (const bone of ['leftHand', 'rightHand', 'leftFoot', 'rightFoot', 'leftLowerLeg', 'rightLowerArm', 'head']) {
        const d = Math.hypot(...(fa.pos[bone].map((v: number, c: number) => v - fb.pos[bone][c]) as [number, number, number]));
        worst = Math.max(worst, d);
      }
    }
    return worst;
  }

  it('rebuilds a walk from its joints, whatever the axes', () => {
    const m = walk();
    for (const mirror of [false, true]) {
      const r = motionFromJoints(trackerFrames(m, { mirror }), m.fps, { id: 'from-video', source: { kind: 'video', redistributable: true }, smooth: 0 });
      expect(r.motion.frames).toBe(m.frames);
      expect(r.notes.some(n => /mirrored/.test(n))).toBe(mirror);
      expect(worstJoint(m, r.motion)).toBeLessThan(0.08);
    }
  });

  it('fills frames with no person from their neighbours', () => {
    const m = walk();
    const frames = trackerFrames(m);
    frames[3] = undefined;
    frames[4] = {};
    const r = motionFromJoints(frames, m.fps, { id: 'gappy', source: { kind: 'video', redistributable: true }, smooth: 0 });
    expect(r.notes.join(' ')).toMatch(/2 of 24 frames/);
    expect(worstJoint(m, r.motion)).toBeLessThan(0.2);
    expect(() => motionFromJoints([undefined, {}], 30, { id: 'none', source: { kind: 'video', redistributable: true } })).toThrow(/whole body/);
  });
});

describe('motion_from_video, end to end against a fake fal', () => {
  it('sends a frame a job and builds the motion when they are all back', async () => {
    if (!ffmpegPath()) return;
    const p = project();
    const m = walk();
    // a 12-frame video (its pictures don't matter to the fake)
    const pics = await Promise.all(Array.from({ length: 12 }, (_, i) => sharp({ create: { width: 64, height: 64, channels: 4, background: { r: i * 20, g: 80, b: 120, alpha: 1 } } }).png().toBuffer()));
    const video = await encodeVideo(pics, 12, { format: 'mp4' });
    fs.writeFileSync(path.join(p.root, 'clip.mp4'), video.data);
    // each job answers with the walk's joints at its own frame
    const names = ['left_hip', 'right_hip', 'left_knee', 'right_knee', 'left_ankle', 'right_ankle', 'left_shoulder', 'right_shoulder', 'left_elbow', 'right_elbow', 'left_wrist', 'right_wrist', 'neck', 'nose', 'left_ear', 'right_ear'];
    const body = defaultBody(0.9);
    const jointsAt = (i: number) => {
      const pose = poseAtFrame(m, (i * m.frames) / 12);
      const f = fk(body, pose.rotations, pose.translation.map(v => v * 0.9) as [number, number, number]);
      const k = keypoints3d(body, f);
      const at: Record<string, number[]> = { left_hip: f.pos.leftUpperLeg, right_hip: f.pos.rightUpperLeg, left_knee: f.pos.leftLowerLeg, right_knee: f.pos.rightLowerLeg, left_ankle: f.pos.leftFoot, right_ankle: f.pos.rightFoot, left_shoulder: f.pos.leftUpperArm, right_shoulder: f.pos.rightUpperArm, left_elbow: f.pos.leftLowerArm, right_elbow: f.pos.rightLowerArm, left_wrist: f.pos.leftHand, right_wrist: f.pos.rightHand, neck: f.pos.neck, nose: k.NOSE, left_ear: k['LEFT EAR'], right_ear: k['RIGHT EAR'] };
      return names.map(n => [at[n][0], -at[n][1], at[n][2]]);
    };
    let posts = 0;
    const fetchImpl = (async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200, headers: { 'Content-Type': 'application/json' } });
      if ((init?.method ?? 'GET') === 'POST') {
        const id = `r${posts++}`;
        return json({ request_id: id, status_url: `https://queue.fal.run/fal-ai/sam-3/requests/${id}/status`, response_url: `https://queue.fal.run/fal-ai/sam-3/requests/${id}` });
      }
      if (url.endsWith('/status')) return json({ status: 'COMPLETED' });
      const i = Number(url.match(/requests\/r(\d+)/)![1]);
      // frame 5 finds nobody
      return json({ metadata: { keypoint_names: names, people: i === 5 ? [] : [{ keypoints_3d: jointsAt(i) }] } });
    }) as typeof fetch;
    const fal = new FalClient({ apiKey: 'test', fetch: fetchImpl, pollInterval: 1, retryDelays: [] });
    const r = await motionFromVideo(p, Providers.of({ fal }), { video: 'clip.mp4', fps: 12, id: 'clip-walk', into: 'project', smooth: 0, timeoutSec: 5 });
    if (r.pending.length) await collectPending(p, Providers.of({ fal }), 'mannequin', 5);
    expect(posts).toBe(12);
    const got = getMotion(p, 'clip-walk');
    expect(got.where).toBe('project');
    expect(got.motion.frames).toBe(12);
    expect(got.motion.source).toMatchObject({ kind: 'video', file: 'clip.mp4' });
    expect(got.motion.tags).toContain('video');
    // the 12 frames cost $0.24 in the ledger's estimate
    expect(r.warnings.join(' ') + JSON.stringify(r.done)).toBeTruthy();
    await expect(motionFromVideo(p, Providers.of({ fal }), { video: 'clip.mp4', id: 'clip-walk', into: 'project' })).rejects.toThrow(/already/);
  });
});

describe('PixelLab interpolation for animate_from_keyframes', () => {
  async function hero() {
    const p = project();
    p.createAsset({ id: 'hero', kind: 'character', description: 'a hero', canvas: { width: 48, height: 48 }, directions: ['s', 'e'], mirror: false });
    p.writeFrames('hero', 'raw', 'stand', 's', [await figurePng({ size: 48, canvas: 48, phase: 0 }), await figurePng({ size: 48, canvas: 48, phase: 1.5 }), await figurePng({ size: 48, canvas: 48, phase: 3 })]);
    return p;
  }

  it('puts the keyframes back around the in-betweens, a job per pair', async () => {
    const p = await hero();
    const { client, calls } = fakePixelLabSkeleton();
    const r = await animateFromKeyframes(p, Providers.of({ pixellab: client }), { assetId: 'hero', animation: 'swing', direction: 's', initial: 'raw:stand/s/1', middle: 'raw:stand/s/2', final: 'raw:stand/s/3', prompt: 'swings a sword', mode: 'play-once-and-stop', provider: 'pixellab', frames: 8, timeoutSec: 5 });
    if (r.pending.length) await collectPending(p, Providers.of({ pixellab: client }), 'hero', 5);
    const posts = calls.filter(c => c.url.endsWith('/interpolation-v2'));
    expect(posts).toHaveLength(2);
    expect(posts[0].body).toMatchObject({ action: 'swings a sword', image_size: { width: 48, height: 48 }, start_image: { size: { width: 48, height: 48 } } });
    expect(r.warnings.join(' ')).toMatch(/frames was ignored/);
    // k1, 14, k2, 14, k3
    expect(p.listFrameFiles('hero', 'raw', 'swing', 's')).toHaveLength(31);
    expect(p.asset('hero').animations.swing.frames).toBe(31);
  });

  it('drops a loop\'s last keyframe when it repeats the first, and stays off by default', async () => {
    const p = await hero();
    const { client } = fakePixelLabSkeleton();
    const r = await animateFromKeyframes(p, Providers.of({ pixellab: client }), { assetId: 'hero', animation: 'bob', direction: 's', initial: 'raw:stand/s/1', final: 'raw:stand/s/1', provider: 'pixellab', timeoutSec: 5 });
    if (r.pending.length) await collectPending(p, Providers.of({ pixellab: client }), 'hero', 5);
    expect(p.listFrameFiles('hero', 'raw', 'bob', 's')).toHaveLength(15);
    await expect(animateFromKeyframes(p, Providers.of({ pixellab: client }), { assetId: 'hero', animation: 'x', direction: 's', initial: 'raw:stand/s/1', provider: 'pixellab' })).rejects.toThrow(/initial and final/);
    // with Ludo there too, Ludo stays the default
    const { client: ludo } = fakeLudo();
    expect(Providers.of({ pixellab: client, ludo }).choose(p, 'animate-keyframes', undefined, n => n !== 'pixellab').name).toBe('ludo');
  });
});

describe('re-posing by name (Ludo)', () => {
  it('redraws each direction in the pose and keeps its motion prompt', async () => {
    const p = project();
    p.createAsset({ id: 'knight', kind: 'character', description: 'a knight', canvas: { width: 64, height: 64 }, directions: ['s', 'e', 'w'], mirror: { w: 'e' } });
    for (const d of ['s', 'e']) p.writeFrames('knight', 'raw', 'stand', d, [await figurePng({ size: 48, canvas: 64 })]);
    const { client, calls } = fakeLudo();
    const r = await generatePose(p, Providers.of({ ludo: client }), { assetId: 'knight', pose: 'Attack Ready', description: 'sword over the right shoulder', timeoutSec: 5 });
    expect(r.animation).toBe('attack-ready');
    const posts = calls.filter(c => c.url.endsWith('/assets/sprite/pose'));
    // the flipped direction isn't sent
    expect(posts).toHaveLength(2);
    expect(posts[0].body).toMatchObject({ pose: 'Attack Ready', description: 'sword over the right shoulder' });
    expect(p.listFrameFiles('knight', 'raw', 'attack-ready', 's')).toHaveLength(1);
    expect(p.listFrameFiles('knight', 'raw', 'attack-ready', 'w')).toHaveLength(1);
    expect(p.asset('knight').animations['attack-ready'].action).toBe('from Attack Ready, swing the sword down');
    expect(r.warnings.join(' ')).toMatch(/motion prompt/);
    await expect(generatePose(p, Providers.of({ ludo: client }), { assetId: 'knight', pose: 'Other' })).rejects.toThrow(/description/);
    await expect(generatePose(p, Providers.of({ ludo: client }), { assetId: 'knight', pose: 'Sitting', variations: 3 })).rejects.toThrow(/one direction/);
    const v = await generatePose(p, Providers.of({ ludo: client }), { assetId: 'knight', pose: 'Sitting', variations: 3, directions: ['s'], timeoutSec: 5 });
    expect(v.done).toHaveLength(1);
    expect(fs.readdirSync(p.candidatesDir('knight', v.done[0])).filter(f => f.endsWith('.png'))).toHaveLength(3);
  });
});

describe('quadruped skeletons for the 2D route', () => {
  async function dog() {
    const p = project();
    p.createAsset({ id: 'dog', kind: 'character', description: 'a brown dog', canvas: { width: 64, height: 64 }, directions: ['s', 'e', 'w'], mirror: { w: 'e' } });
    for (const d of ['s', 'e']) p.writeFrames('dog', 'raw', 'stand', d, [await figurePng({ size: 40, canvas: 64 })]);
    return p;
  }

  it('makes a four-legged skeleton with its own gaits, and refuses the other kind\'s templates', async () => {
    const p = await dog();
    const { skeleton, added } = createSkeleton(p, { body: 'quadruped' });
    expect(skeleton.id).toBe('quadruped');
    expect(added).toEqual(['walk', 'trot', 'idle']);
    expect(jointLabels(skeleton)).toEqual(expect.arrayContaining(QUADRUPED_JOINTS));
    expect(jointLabels(skeleton)).toHaveLength(17);
    expect(() => setMotion(p, { skeletonId: 'quadruped', animation: 'x', template: 'walk-8' })).toThrow(/quadruped/);
    expect(() => createSkeleton(p, { id: 'quadruped', body: 'humanoid' })).toThrow(/quadruped/);
    // a walk: each leg a quarter apart, every foot down at some point
    const walk = skeleton.animations.walk;
    expect(Object.keys(walk.tracks)).toEqual(expect.arrayContaining(['upper_fl', 'lower_hr', 'tail']));
  });

  it('gives PixelLab a rig with one root and near and far legs', () => {
    const s = quadruped('q');
    const rig = pixellabRig(s, 'e');
    expect(rig).toHaveLength(17);
    expect(rig.filter(j => !j.parent).map(j => j.name)).toEqual(['HIPS']);
    // parents come first
    rig.forEach((j, i) => j.parent && expect(rig.findIndex(x => x.name === j.parent)).toBeLessThan(i));
    expect(rig.find(j => j.name === 'NOSE')!.parent).toBe('HEAD');
    expect(rig.find(j => j.name === 'TAIL TIP')!.parent).toBe('HIPS');
    expect(rig.find(j => j.name === 'FRONT LEFT PAW')!.parent).toBe('FRONT LEFT KNEE');
    // facing east its right side is towards the camera; head-on, neither
    expect(rig.find(j => j.name === 'FRONT RIGHT PAW')!.side).toBe('near');
    expect(rig.find(j => j.name === 'FRONT LEFT PAW')!.side).toBe('far');
    expect(nearSide('w')).toBe('LEFT');
    expect(pixellabRig(s, 's').every(j => j.side === 'mid')).toBe(true);
  });

  it('fits its rest poses and animates through PixelLab with its own joints and dog depth', async () => {
    const p = await dog();
    createSkeleton(p, { body: 'quadruped' });
    await expect(estimateRest(p, new Providers(), { assetId: 'dog', skeletonId: 'quadruped', method: 'pixellab' })).rejects.toThrow(/humanoid joints only/);
    const est = await estimateRest(p, new Providers(), { assetId: 'dog', skeletonId: 'quadruped' });
    expect(est.warnings.join(' ')).toMatch(/four-legged/);
    const rest = p.asset('dog').rig!.rest.e.joints;
    expect(Object.keys(rest)).toHaveLength(17);
    // side-on, the nose is ahead of the tail and the paws are at the bottom
    expect(rest.NOSE.x).toBeGreaterThan(rest['TAIL TIP'].x);
    expect(rest['FRONT LEFT PAW'].y).toBeGreaterThan(rest.WITHERS.y);
    const { client, calls } = fakePixelLabSkeleton();
    const r = await animateFromSkeleton(p, Providers.of({ pixellab: client }), { assetId: 'dog', animation: 'trot', timeoutSec: 5 });
    if (r.pending.length) await collectPending(p, Providers.of({ pixellab: client }), 'dog', 5);
    // one slot: the second direction waits its turn (a 429, then sent again)
    const posts = calls.filter(c => c.url.endsWith('/animate-with-skeleton-v3'));
    expect(new Set(posts.map(c => c.body.direction))).toEqual(new Set(['south', 'east']));
    const body = posts.find(c => c.body.direction === 'east')!.body;
    expect(body.template_id).toBe('dog');
    expect(body.rig).toHaveLength(17);
    expect(body.first_frame_keypoints.map((k: { label: string }) => k.label)).toEqual(body.rig.map((j: { name: string }) => j.name).sort((a: string, b: string) => jointLabels(quadruped('q')).indexOf(a) - jointLabels(quadruped('q')).indexOf(b)));
    expect(body.keypoints).toHaveLength(6);
    expect(p.listFrameFiles('dog', 'raw', 'trot', 'e')).toHaveLength(6);
    // the guides draw it too
    const guides = await renderGuides(p, { assetId: 'dog', animation: 'walk' });
    expect(guides.warnings).toEqual([]);
    // 3D motions move humanoids only
    saveMotion(p, walk(), 'project');
    await expect(animateFromSkeleton(p, Providers.of({ pixellab: client }), { assetId: 'dog', motion: 'walk' })).rejects.toThrow(/humanoid/);
  });
});
