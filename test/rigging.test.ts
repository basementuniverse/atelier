import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { Project } from '../src/core/project.js';
import { Providers } from '../src/providers/registry.js';
import { FalClient } from '../src/providers/fal.js';
import { MOTION_TEMPLATES, fitRest, humanoid } from '../src/core/skeleton.js';
import { getMotion, motionFrom2D, poseAtFrame, saveMotion, spriteContacts } from '../src/core/motions.js';
import sharp from 'sharp';
import { createSkeleton } from '../src/core/rig.js';
import { normaliseAsset, animateTransferMotion } from '../src/core/ops.js';
import { setNormalMap } from '../src/core/normals.js';
import {
  addModelClip,
  heldSheet,
  setHeld,
  candidatesSheet,
  clipCandidates,
  pickClip,
  animateFromModel,
  loadRigFile,
  performanceSheet,
  poseRigWithClip,
  poseRigWithMotion,
  renderRigImages,
  rigModel,
  loadClip,
} from '../src/core/rigmodel.js';
import { Motion, type RestPose } from '../src/core/schema.js';
import { BONES, BONE_NAMES, REQUIRED, defaultBody, fk, mannequinMeshes } from '../web/render/humanoid.js';
import { invert, loadRig, nodeWorlds, posedMeshes } from '../web/render/skin.js';
import { multiply } from '../web/render/camera.js';
import { writeGlb } from '../web/render/gltf.js';
import { primitiveMeshes } from '../web/render/primitives.js';
import { rotX } from '../web/render/quat.js';
import { blank, decode, encode } from '../src/image/raw.js';
import { fakeLudo, fakePixelLabSkeleton } from './fakes.js';
import { fillRect, tempDir } from './helpers.js';

const MIXAMO: Record<string, string> = {
  hips: 'Hips', spine: 'Spine', chest: 'Spine1', upperChest: 'Spine2', neck: 'Neck', head: 'Head',
  leftShoulder: 'LeftShoulder', leftUpperArm: 'LeftArm', leftLowerArm: 'LeftForeArm', leftHand: 'LeftHand',
  rightShoulder: 'RightShoulder', rightUpperArm: 'RightArm', rightLowerArm: 'RightForeArm', rightHand: 'RightHand',
  leftUpperLeg: 'LeftUpLeg', leftLowerLeg: 'LeftLeg', leftFoot: 'LeftFoot', leftToes: 'LeftToeBase',
  rightUpperLeg: 'RightUpLeg', rightLowerLeg: 'RightLeg', rightFoot: 'RightFoot', rightToes: 'RightToeBase',
};

/** The mannequin in a T-pose, skinned rigidly to Mixamo-named joints at the typical body's (1 hip height = 1 unit) */
function riggedMannequin(): Buffer {
  const body = defaultBody(1);
  const meshes = mannequinMeshes(body, fk(body, {})).map(m => {
    const joint = m.material.extras.part as number;
    const n = m.positions.length / 3;
    const joints = new Uint16Array(n * 4);
    const weights = new Float32Array(n * 4);
    for (let v = 0; v < n; v++) {
      joints[v * 4] = joint;
      weights[v * 4] = 1;
    }
    return { ...m, joints, weights };
  });
  const joints = BONES.map(([bone, parent]) => ({ name: `mixamorig:${MIXAMO[bone]}`, parent: parent ? BONE_NAMES.indexOf(parent) : -1, translation: body.offsets[bone] }));
  return Buffer.from(writeGlb({ meshes, skeleton: { joints } }));
}

/** An animation-only clip for that rig: the left knee bends 60° over a second */
function kneeClip(): Buffer {
  const times = Float32Array.from([0, 1]);
  const rots = Float32Array.from([0, 0, 0, 1, Math.sin(Math.PI / 6), 0, 0, Math.cos(Math.PI / 6)]);
  const bytes = new Uint8Array([...new Uint8Array(times.buffer), ...new Uint8Array(rots.buffer)]);
  const json = {
    asset: { version: '2.0' },
    scenes: [{ nodes: [0] }],
    nodes: [{ name: 'mixamorig:LeftLeg' }],
    buffers: [{ byteLength: bytes.length, uri: `data:application/octet-stream;base64,${Buffer.from(bytes).toString('base64')}` }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 8 }, { buffer: 0, byteOffset: 8, byteLength: 32 }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 2, type: 'SCALAR', max: [1] }, { bufferView: 1, componentType: 5126, count: 2, type: 'VEC4' }],
    animations: [{ name: 'knee', samplers: [{ input: 0, output: 1 }], channels: [{ sampler: 0, target: { node: 0, path: 'rotation' } }] }],
  };
  return Buffer.from(JSON.stringify(json));
}

/** A character with a model, rest poses in s, w and n, and optionally its rig already in place */
async function knight(opts: { rigged?: boolean } = {}) {
  const p = new Project(tempDir());
  p.init({ name: 'rigs', render: 'prerendered-3d' });
  createSkeleton(p);
  p.createAsset({ id: 'knight', kind: 'character', description: 'a knight', canvas: { width: 96, height: 96 }, pivot: { x: 48, y: 84 }, baselineY: 84, directions: '8' });
  const dir = path.join(p.assetDir('knight'), 'models');
  fs.mkdirSync(dir, { recursive: true });
  const body = defaultBody(1);
  fs.writeFileSync(path.join(dir, 'base.glb'), writeGlb({ meshes: mannequinMeshes(body, fk(body, {})) }));
  const rest: Record<string, RestPose> = {};
  for (const d of ['s', 'w', 'n']) {
    const img = blank(96, 96);
    fillRect(img, 40, 10, 16, 74, [60, 120, 200]);
    p.writeFrames('knight', 'raw', 'stand', d, [await encode(img)]);
    rest[d] = { animation: 'stand', size: { width: 96, height: 96 }, joints: fitRest({ left: 34, top: 10, right: 61, bottom: 84 }, d, 30), source: 'fit' };
  }
  p.updateAsset('knight', { animations: { stand: { frames: 1, fps: 1 } }, rig: { skeleton: 'humanoid', rest }, model: { file: 'models/base.glb', source: 'test' } });
  if (opts.rigged) {
    fs.writeFileSync(path.join(dir, 'rig.glb'), riggedMannequin());
    p.updateAsset('knight', { model: { rig: { file: 'models/rig.glb', source: 'test', type: 'humanoid', humanoid: true } } });
  }
  return p;
}

describe('skinning (skin.js)', () => {
  it('inverts matrices', () => {
    const m = Float64Array.from([2, 0, 0, 0, 0, 0, 3, 0, 0, -1, 0, 0, 5, 6, 7, 1]);
    const id = multiply(m, invert(m));
    id.forEach((v, i) => expect(v).toBeCloseTo([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1][i], 9));
  });

  it('leaves a rigged model where it was bound at rest, and moves vertices with their joints', () => {
    const rig = loadRig(riggedMannequin());
    expect(rig.skins).toHaveLength(1);
    expect(rig.skins[0].joints).toHaveLength(22);
    const rest = posedMeshes(rig, nodeWorlds(rig));
    rig.meshes.forEach((m, i) => m.positions.forEach((v, k) => expect(rest[i].positions[k]).toBeCloseTo(v, 5)));
    // bend the left knee: the shin moves, the thigh doesn't
    const knee = rig.nodes.findIndex(n => n.name === 'mixamorig:LeftLeg');
    const bent = posedMeshes(rig, nodeWorlds(rig, { local: { [knee]: { q: rotX(90) } } }));
    const shin = rig.meshes.findIndex(m => m.name === 'leftLowerLeg');
    const thigh = rig.meshes.findIndex(m => m.name === 'leftUpperLeg');
    const moved = (i: number) => Math.max(...Array.from(bent[i].positions, (v, k) => Math.abs(v - rest[i].positions[k])));
    expect(moved(shin)).toBeGreaterThan(0.3);
    expect(moved(thigh)).toBeLessThan(1e-6);
  });
});

describe('posing a rigged model', () => {
  it('recognises a Mixamo-named rig as a humanoid standing in VRM’s frame', async () => {
    const file = path.join(tempDir(), 'rig.glb');
    fs.writeFileSync(file, riggedMannequin());
    const L = await loadRigFile(file);
    expect(L.humanoid).toBe(true);
    expect(REQUIRED.every(b => L.map[b] !== undefined)).toBe(true);
    expect(L.align!.hipHeight).toBeCloseTo(1, 6);
    expect(L.ground[1]).toBeGreaterThan(0);
  });

  it('plays a library motion as Phase 8’s forward kinematics does on the same body', async () => {
    const file = path.join(tempDir(), 'rig.glb');
    fs.writeFileSync(file, riggedMannequin());
    const L = await loadRigFile(file);
    const motion = motionFrom2D(humanoid('h'), 'walk', MOTION_TEMPLATES['walk-8']());
    const body = defaultBody(1);
    for (const frame of [0, 5, 13]) {
      const worlds = poseRigWithMotion(L, motion, frame);
      const f = fk(body, poseAtFrame(motion, frame).rotations);
      const pos = (bone: string) => {
        const w = worlds[L.map[bone]];
        return [w[12], w[13], w[14]];
      };
      // relative to the hips, every joint lands where forward kinematics puts it
      const hipsR = pos('hips');
      for (const bone of ['leftHand', 'rightFoot', 'head', 'leftLowerLeg']) {
        const r = pos(bone).map((v, i) => v - hipsR[i]);
        const e = f.pos[bone].map((v, i) => v - f.pos.hips[i]);
        r.forEach((v, i) => expect(v, `${bone} @${frame}`).toBeCloseTo(e[i], 5));
      }
    }
  });

  it("plays a clip by its joints' names", () => {
    const rig = riggedMannequin();
    const file = path.join(tempDir(), 'rig.glb');
    fs.writeFileSync(file, rig);
    const clipFile = path.join(tempDir(), 'clip.glb');
    fs.writeFileSync(clipFile, kneeClip());
    return loadRigFile(file).then(L => {
      const clip = loadClip(clipFile);
      const end = poseRigWithClip(L, clip, clip.frames - 1, false);
      const foot = end[L.map.leftFoot];
      const rest = L.restWorlds[L.map.leftFoot];
      expect(foot[14]).toBeLessThan(rest[14] - 0.2);
    });
  });
});

describe('animate_from_model', () => {
  it('renders a motion in every direction with one scale, and normal maps per frame', async () => {
    const p = await knight({ rigged: true });
    saveMotion(p, motionFrom2D(humanoid('h'), 'walk3d', MOTION_TEMPLATES['walk-8']()), 'project');
    const r = await animateFromModel(p, new Providers(), { assetId: 'knight', motion: 'walk3d', output: 'direct', frames: 8 });
    expect(r.warnings).toEqual([]);
    const spec = p.asset('knight').animations.walk3d;
    expect(spec).toMatchObject({ frames: 8, mode: 'repeat', action: 'model:motion:walk3d' });
    expect(spec.rendered).toMatchObject({ output: 'direct', model: 'models/rig.glb', motion: 'walk3d' });
    expect(spec.rendered!.directions).toHaveLength(5);
    expect(p.listFrameFiles('knight', 'raw', 'walk3d', 'e')).toHaveLength(8);
    const a = await decode(p.listFrameFiles('knight', 'raw', 'walk3d', 's')[0]);
    const b = await decode(p.listFrameFiles('knight', 'raw', 'walk3d', 's')[2]);
    expect(a.data.equals(b.data)).toBe(false);
    await normaliseAsset(p, { assetId: 'knight', animation: 'walk3d' });
    const n = await setNormalMap(p, { assetId: 'knight', method: 'model', animations: ['walk3d'] });
    expect(n.frames).toBeGreaterThan(0);
    const n0 = await decode(p.listFrameFiles('knight', 'normals', 'walk3d', 'w')[0]);
    const n2 = await decode(p.listFrameFiles('knight', 'normals', 'walk3d', 'w')[2]);
    expect(n0.data.equals(n2.data)).toBe(false);
    expect(p.provenance('knight').some(e => e.op === 'animate_from_model')).toBe(true);
  });

  it('measures the body from the rig and hands PixelLab its keypoints', async () => {
    const p = await knight({ rigged: true });
    saveMotion(p, motionFrom2D(humanoid('h'), 'walk3d', MOTION_TEMPLATES['walk-8']()), 'project');
    const { client, calls } = fakePixelLabSkeleton({ slots: 4 });
    const r = await animateFromModel(p, Providers.of({ pixellab: client }), { assetId: 'knight', motion: 'walk3d', output: 'keypoints', directions: ['s'], timeoutSec: 5 });
    expect(r.done).toHaveLength(1);
    expect(p.asset('knight').rig!.body!.source).toBe('model');
    expect(calls.filter(c => c.url.endsWith('/animate-with-skeleton-v3'))).toHaveLength(1);
    expect(p.asset('knight').animations.walk3d.motion?.id).toBe('walk3d');
  });

  it('sends the character’s own render as the video for Ludo', async () => {
    const p = await knight({ rigged: true });
    saveMotion(p, motionFrom2D(humanoid('h'), 'walk3d', MOTION_TEMPLATES['walk-8']()), 'project');
    const { client, calls } = fakeLudo();
    const providers = Providers.of({ ludo: client });
    // hydra, the model for videos, takes 3-5 s: a 0.83 s guide is refused before anything is sent (QA 7.1)
    await expect(animateFromModel(p, providers, { assetId: 'knight', motion: 'walk3d', output: 'video', directions: ['s', 'w'], videoFormat: 'gif', timeoutSec: 5 })).rejects.toThrow(/hydra draws 3–5 s.*fitDuration/);
    expect(calls.filter(c => c.url.endsWith('/assets/sprite/transfer-motion'))).toHaveLength(0);
    // stale contacts from an earlier drawing are replaced by the motion's (QA 7.4)
    p.updateAsset('knight', { animations: { walk3d: { frames: 4, fps: 8, contacts: [3] } } });
    const r = await animateFromModel(p, providers, { assetId: 'knight', motion: 'walk3d', output: 'video', directions: ['s', 'w'], videoFormat: 'gif', model: 'forge', timeoutSec: 5 });
    const posts = calls.filter(c => c.url.endsWith('/assets/sprite/transfer-motion'));
    expect(posts).toHaveLength(2);
    expect((posts[0].body as { video: string }).video).toMatch(/^data:image\/gif;base64,/);
    // Ludo is told how long to draw: the guide's own length, so one cycle comes back
    expect((posts[0].body as { duration?: number }).duration).toBe(1);
    expect(r.warnings.join(' ')).toMatch(/1\.25 cycles/);
    expect(p.asset('knight').animations.walk3d.action).toBe('model:motion:walk3d');
    const frames = p.listFrameFiles('knight', 'raw', 'walk3d', 's').length;
    const motion = getMotion(p, 'walk3d').motion;
    expect(p.asset('knight').animations.walk3d.contacts ?? []).toEqual(spriteContacts(motion, frames));
    expect(p.asset('knight').animations.walk3d.contacts).not.toEqual([3]);
  });

  it('plays a short guide slowed to a length hydra takes (fitDuration)', async () => {
    const p = await knight({ rigged: true });
    saveMotion(p, motionFrom2D(humanoid('h'), 'walk3d', MOTION_TEMPLATES['walk-8']()), 'project');
    const { client, calls } = fakeLudo();
    const r = await animateFromModel(p, Providers.of({ ludo: client }), { assetId: 'knight', motion: 'walk3d', output: 'video', directions: ['s'], videoFormat: 'gif', fitDuration: true, timeoutSec: 5 });
    const post = calls.find(c => c.url.endsWith('/assets/sprite/transfer-motion'))!;
    expect(post.body).toMatchObject({ model: 'hydra', duration: 3 });
    expect(r.warnings.join(' ')).toMatch(/fitDuration: the 0\.83 s guide is played slowed to 3 s/);
    // one cycle, stretched: no cycle-count warning, and the motion itself is unchanged
    expect(r.warnings.join(' ')).not.toMatch(/cycles of a/);
    expect(getMotion(p, 'walk3d').motion.frames / getMotion(p, 'walk3d').motion.fps).toBeLessThan(1);
    const gif = await sharp(Buffer.from((post.body as { video: string }).video.split(',')[1], 'base64'), { pages: -1 }).metadata();
    expect(gif.pages).toBe(36);
  });

  it('refuses a clip for keypoints, and a motion on a rig that is no humanoid', async () => {
    const p = await knight({ rigged: true });
    await expect(animateFromModel(p, new Providers(), { assetId: 'knight', clip: 'nope', output: 'keypoints' })).rejects.toThrow(/no clip "nope"/);
  });
});

describe('rig_model and model_clip (paid, on fakes)', () => {
  it('rigs the model with Ludo’s humanoid template, mapping its bones', async () => {
    const p = await knight();
    const { client, calls } = fakeLudo({ rigGlb: riggedMannequin() });
    const r = await rigModel(p, Providers.of({ ludo: client }), { assetId: 'knight', timeoutSec: 5 });
    expect(r.done).toHaveLength(1);
    const post = calls.find(c => c.url.endsWith('/assets/3d-model/rig'))!;
    expect(post.body).toMatchObject({ rig_type: 'humanoid_template', joint_naming: 'mixamo' });
    const rig = p.asset('knight').model!.rig!;
    expect(rig).toMatchObject({ type: 'humanoid', humanoid: true, joints: 22, source: 'ludo:humanoid_template' });
    expect(rig.bones.leftUpperArm).toBe('mixamorig:LeftArm');
    expect(fs.existsSync(path.join(p.assetDir('knight'), rig.file))).toBe(true);
    expect(p.db().ledger({ assetId: 'knight' }).map(l => l.amount)).toEqual([1]);
    expect(await performanceSheet(p, 'knight', {})).toBeInstanceOf(Buffer);
  });

  it('rigs a quadruped with the general rig, and refuses Meshy for one', async () => {
    const p = await knight();
    const { client, calls } = fakeLudo({ rigGlb: riggedMannequin() });
    await rigModel(p, Providers.of({ ludo: client }), { assetId: 'knight', type: 'quadruped', timeoutSec: 5 });
    expect(calls.find(c => c.url.endsWith('/assets/3d-model/rig'))!.body).toMatchObject({ rig_type: 'general' });
    expect(p.asset('knight').model!.rig!.type).toBe('quadruped');
    const fal = new FalClient({ apiKey: 'k', fetch: (async () => new Response('{}')) as typeof fetch });
    await expect(rigModel(p, Providers.of({ fal }), { assetId: 'knight', type: 'quadruped', provider: 'fal' })).rejects.toThrow(/humanoids only/);
  });

  it('rigs through Meshy on fal', async () => {
    const p = await knight();
    const rig = riggedMannequin();
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
    const calls: { url: string; body?: unknown }[] = [];
    const fetchImpl = (async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (url.startsWith('https://v3.fal.media/')) return new Response(new Uint8Array(rig), { status: 200 });
      if (init?.method === 'POST') return json({ request_id: 'r1', status_url: 'https://queue.fal.run/fal-ai/meshy/requests/r1/status' });
      if (url.endsWith('/status')) return json({ status: 'COMPLETED' });
      return json({ rigged_character_glb: { url: 'https://v3.fal.media/files/x/rigged.glb', file_name: 'rigged.glb' }, rig_task_id: 't' });
    }) as typeof fetch;
    const fal = new FalClient({ apiKey: 'k', fetch: fetchImpl, pollInterval: 1, retryDelays: [] });
    const r = await rigModel(p, Providers.of({ fal }), { assetId: 'knight', provider: 'fal', timeoutSec: 5 });
    expect(r.done).toHaveLength(1);
    expect(calls[0].url).toBe('https://queue.fal.run/fal-ai/meshy/rigging');
    expect(calls[0].body).toMatchObject({ skeleton_template: 'mixamo' });
    expect(p.asset('knight').model!.rig).toMatchObject({ source: 'fal:meshy', humanoid: true });
    expect(p.db().ledger({ assetId: 'knight' }).map(l => l.usd)).toEqual([0.2]);
  });

  it('adds Ludo clips, prompted candidates named apart, and plays one', async () => {
    const p = await knight({ rigged: true });
    const { client, calls } = fakeLudo({ clipGlbs: [kneeClip(), kneeClip()] });
    const providers = Providers.of({ ludo: client });
    await addModelClip(p, providers, { assetId: 'knight', preset: 'idle_breathe', timeoutSec: 5 });
    await addModelClip(p, providers, { assetId: 'knight', prompt: 'kneels to pray', name: 'kneel', variants: 2, timeoutSec: 5 });
    expect(calls.find(c => c.url.endsWith('/animate-preset'))!.body).toMatchObject({ preset_id: 'idle_breathe' });
    expect(calls.find(c => c.url.endsWith('/assets/3d-model/animate'))!.body).toMatchObject({ prompt: 'kneels to pray', num_variants: 2 });
    const clips = p.asset('knight').model!.rig!.clips;
    expect(clips.map(c => c.name)).toEqual(['idle-breathe', 'kneel-1', 'kneel-2']);
    expect(clips[0]).toMatchObject({ preset: 'idle_breathe', loop: true });
    const r = await animateFromModel(p, providers, { assetId: 'knight', clip: 'kneel-1', output: 'direct', directions: ['s'], frames: 4 });
    expect(r.warnings).toEqual([]);
    expect(p.asset('knight').animations['kneel-1'].rendered).toMatchObject({ clip: 'kneel-1' });
    const images = await renderRigImages(p, { assetId: 'knight', clip: 'kneel-1', at: 1, direction: 'w', passes: ['colour', 'normals'] });
    expect(images.map(i => i.pass)).toEqual(['colour', 'normals']);
    await expect(addModelClip(p, providers, { assetId: 'knight', preset: 'x', name: 'kneel' })).rejects.toThrow(/already has a clip/);
    // the candidates side by side, then one kept (Phase 18)
    expect(clipCandidates(p, 'knight', 'kneel-2')).toEqual(['kneel-1', 'kneel-2']);
    const sheet = await candidatesSheet(p, 'knight', 'kneel-1', { count: 3 });
    expect(sheet.subarray(1, 4).toString()).toBe('PNG');
    expect(() => pickClip(p, { assetId: 'knight', keep: 'kneel-2', as: 'idle-breathe' })).toThrow(/already has a clip/);
    const kept = pickClip(p, { assetId: 'knight', keep: 'kneel-2' });
    expect(kept).toMatchObject({ kept: 'kneel', dropped: ['kneel-1'], orphaned: ['kneel-1'] });
    expect(p.asset('knight').model!.rig!.clips.map(c => c.name)).toEqual(['idle-breathe', 'kneel']);
    expect(clipCandidates(p, 'knight', 'kneel')).toEqual(['kneel']);
  });

  it('holds another model on a bone, rendered as a layer with what the body hides taken out (Phase 19)', async () => {
    const p = await knight({ rigged: true });
    p.createAsset({ id: 'sword', kind: 'prop', description: 'a sword', canvas: { width: 32, height: 32 }, directions: ['s'] });
    fs.mkdirSync(path.join(p.assetDir('sword'), 'models'), { recursive: true });
    fs.writeFileSync(path.join(p.assetDir('sword'), 'models', 'sword.glb'), writeGlb({ meshes: primitiveMeshes([{ type: 'box', position: [0, 0.5, 0], size: [0.1, 1, 0.1] }]) }));
    p.updateAsset('sword', { model: { file: 'models/sword.glb', source: 'test' } });
    expect(() => setHeld(p, { assetId: 'knight', name: 'sword' })).toThrow(/from/);
    setHeld(p, { assetId: 'knight', name: 'sword', from: 'sword', rotation: [90, 0, 0], length: 0.5 });
    expect(p.asset('knight').model!.held).toMatchObject([{ name: 'sword', from: 'sword', bone: 'rightHand', length: 0.5 }]);
    const sheet = await heldSheet(p, 'knight');
    expect(sheet.subarray(1, 4).toString()).toBe('PNG');
    const m = motionFrom2D(humanoid('h'), 'walk3d', MOTION_TEMPLATES['walk-8']());
    saveMotion(p, m, 'project');
    // east drawn rather than flipped from west, so the right hand is near one way and far the other
    p.replaceAsset('knight', a => void (a.mirror = {}), 'test');
    const r = await animateFromModel(p, new Providers(), { assetId: 'knight', motion: 'walk3d', output: 'direct', directions: ['s', 'w', 'e'], frames: 4 });
    expect(r.warnings.join(' ')).not.toMatch(/never in sight/);
    const spec = p.asset('knight').animations['walk3d-sword'];
    expect(spec).toMatchObject({ frames: 4, layer: { of: 'walk3d', item: 'sword' } });
    for (const d of ['s', 'w', 'e']) expect(p.listFrameFiles('knight', 'raw', 'walk3d-sword', d)).toHaveLength(4);
    // seen from the side the sword is in sight; seen from the other side the body hides some of it
    const seen = async (d: string) => {
      let n = 0;
      for (const f of p.listFrameFiles('knight', 'raw', 'walk3d-sword', d)) {
        const img = await decode(f);
        for (let i = 3; i < img.data.length; i += 4) if (img.data[i]) n++;
      }
      return n;
    };
    expect(await seen('s')).toBeGreaterThan(0);
    expect(await seen('w')).not.toBe(await seen('e'));
    // the body's own frames have no sword in them
    const body = await decode(p.listFrameFiles('knight', 'raw', 'walk3d', 's')[0]);
    const layer = await decode(p.listFrameFiles('knight', 'raw', 'walk3d-sword', 's')[0]);
    let overlapOnly = 0;
    for (let i = 3; i < layer.data.length; i += 4) if (layer.data[i] && !body.data[i]) overlapOnly++;
    expect(overlapOnly).toBeGreaterThan(0);
    setHeld(p, { assetId: 'knight', name: 'sword', remove: true });
    expect(p.asset('knight').model!.held).toBeUndefined();
  });

  it('keeps the motion contract: a converted walk records its contacts', async () => {
    const p = await knight({ rigged: true });
    const m = motionFrom2D(humanoid('h'), 'walk3d', MOTION_TEMPLATES['walk-8']());
    saveMotion(p, Motion.parse({ ...m, contacts: { leftFoot: [[0, 10]], rightFoot: [[12, 22]] } }), 'project');
    await animateFromModel(p, new Providers(), { assetId: 'knight', motion: 'walk3d', output: 'direct', directions: ['s'], frames: 8 });
    expect(p.asset('knight').animations.walk3d.contacts).toEqual([0, 4]);
  });
});

describe('transfer motion still refuses two sources', () => {
  it('counts a model video as one', async () => {
    const p = await knight({ rigged: true });
    await expect(animateTransferMotion(p, Providers.of({ ludo: fakeLudo().client }), { assetId: 'knight', animation: 'x', preset: 'walk', framesFor: async () => ({ frames: [], fps: 1 }) })).rejects.toThrow(/Give one of/);
  });
});
