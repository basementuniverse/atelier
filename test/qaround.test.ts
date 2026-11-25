import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { Project } from '../src/core/project.js';
import { Providers } from '../src/providers/registry.js';
import { FalClient } from '../src/providers/fal.js';
import { MOTION_TEMPLATES, humanoid } from '../src/core/skeleton.js';
import {
  checkSeam,
  duplicateEnd,
  editMotion,
  findCycles,
  loopSpan,
  motionFacts,
  motionFrom2D,
  saveMotion,
  seamReport,
  spriteContacts,
  spriteFrameTime,
} from '../src/core/motions.js';
import { animateFromModel, assetRig, loadRigFile, qaHands, renderRigImages, skeletonFront } from '../src/core/rigmodel.js';
import { FACING_AWAY_CLAUSE, PROPORTION_CLAUSE, SEAM_CLAUSE, animateTransferMotion, normaliseAsset, retryClauses, transferDuration } from '../src/core/ops.js';
import { editImage } from '../src/core/generate.js';
import { generateModel, modelOf } from '../src/core/models.js';
import { revertAsset } from '../src/core/revert.js';
import { editModelTexture, readGlb, shareModel } from '../src/core/modeltools.js';
import { asPng } from '../src/core/pipeline.js';
import { SEAM_MAX, measureSeam, qaProportions, qaReport, qaWalkCycle, seamJumps } from '../src/core/qa.js';
import { checkEdit, compositeEdit } from '../src/image/composite.js';
import { Motion } from '../src/core/schema.js';
import { BONES, BONE_NAMES, defaultBody, fk, mannequinMeshes } from '../web/render/humanoid.js';
import { writeGlb } from '../web/render/gltf.js';
import { rotY, rotate } from '../web/render/quat.js';
import { blank, decode, encode, type Rgba } from '../src/image/raw.js';
import sharp from 'sharp';
import { fakeLudo } from './fakes.js';
import { fillRect, figurePng, tempDir, walkFrames } from './helpers.js';

const walkFramesFor = (n: number) => walkFrames(n, 96);

const MIXAMO: Record<string, string> = {
  hips: 'Hips', spine: 'Spine', chest: 'Spine1', upperChest: 'Spine2', neck: 'Neck', head: 'Head',
  leftShoulder: 'LeftShoulder', leftUpperArm: 'LeftArm', leftLowerArm: 'LeftForeArm', leftHand: 'LeftHand',
  rightShoulder: 'RightShoulder', rightUpperArm: 'RightArm', rightLowerArm: 'RightForeArm', rightHand: 'RightHand',
  leftUpperLeg: 'LeftUpLeg', leftLowerLeg: 'LeftLeg', leftFoot: 'LeftFoot', leftToes: 'LeftToeBase',
  rightUpperLeg: 'RightUpLeg', rightLowerLeg: 'RightLeg', rightFoot: 'RightFoot', rightToes: 'RightToeBase',
};

const turnY = (v: ArrayLike<number>, deg: number) => rotate(rotY(deg), [v[0], v[1], v[2]]);

/** The mannequin, optionally turned about Y (as a rigger may hand it back) or squashed front to back */
function mannequin(opts: { turn?: number; depth?: number; rigged?: boolean } = {}): Buffer {
  const body = defaultBody(1);
  const meshes = mannequinMeshes(body, fk(body, {})).map(m => {
    const p = Float32Array.from(m.positions);
    const nrm = m.normals ? Float32Array.from(m.normals) : null;
    for (let i = 0; i < p.length; i += 3) {
      const q = turnY([p[i], p[i + 1], p[i + 2] * (opts.depth ?? 1)], opts.turn ?? 0);
      p.set(q, i);
      if (nrm) nrm.set(turnY([nrm[i], nrm[i + 1], nrm[i + 2]], opts.turn ?? 0), i);
    }
    const n = p.length / 3;
    const joints = new Uint16Array(n * 4);
    const weights = new Float32Array(n * 4);
    for (let v = 0; v < n; v++) {
      joints[v * 4] = m.material.extras.part as number;
      weights[v * 4] = 1;
    }
    return { ...m, positions: p, normals: nrm, ...(opts.rigged ? { joints, weights } : {}) };
  });
  if (!opts.rigged) return Buffer.from(writeGlb({ meshes }));
  const joints = BONES.map(([bone, parent]) => ({ name: `mixamorig:${MIXAMO[bone]}`, parent: parent ? BONE_NAMES.indexOf(parent) : -1, translation: turnY(body.offsets[bone], opts.turn ?? 0) }));
  return Buffer.from(writeGlb({ meshes, skeleton: { joints } }));
}

/** A walk, n frames a cycle, `cycles` times over, the last frame repeating the first, the hips sinking `drift` hip heights a cycle */
function walk(opts: { cycles?: number; drift?: number; duplicate?: boolean } = {}): Motion {
  const one = motionFrom2D(humanoid('h'), 'walk', MOTION_TEMPLATES['walk-8']());
  const n = one.frames;
  const total = n * (opts.cycles ?? 1) + (opts.duplicate ? 1 : 0);
  const at = (i: number) => i % n;
  return Motion.parse({
    ...one,
    id: 'clip',
    frames: total,
    loop: true,
    rotations: Object.fromEntries(Object.entries(one.rotations).map(([b, l]) => [b, Array.from({ length: total }, (_, i) => l[at(i)])])),
    root: { inPlace: true, translation: Array.from({ length: total }, (_, i) => [0, 1 + 0.02 * Math.sin((i / n) * 4 * Math.PI) - (opts.drift ?? 0) * (i / n), 0]) },
  });
}

describe('motions: seams, cycles and drift', () => {
  it('finds a cycle, a duplicated end frame, and the drift per cycle', () => {
    const m = walk({ cycles: 2, drift: 0.09, duplicate: true });
    const n = motionFrom2D(humanoid('h'), 'walk', MOTION_TEMPLATES['walk-8']()).frames;
    expect(findCycles(m)[0].period).toBe(n);
    // the bones repeat the first pose; the hips drifting on top is a jump of its own
    expect(duplicateEnd(m)).toBe(true);
    expect(seamReport(m).steps).toBeGreaterThan(1.5);
    const facts = motionFacts(m);
    expect(facts.cycle!.period).toBe(n);
    expect(facts.drift!.height).toBeCloseTo(-0.09, 2);
    const copy = walk({ duplicate: true });
    expect(duplicateEnd(copy)).toBe(true);
    expect(loopSpan(copy)).toBe(copy.frames - 1);
    expect(spriteFrameTime(copy, 8, 16)).toBeCloseTo((copy.frames - 1) / 2, 5);
  });

  it('keeps one cycle and spreads the drift, where a cross-fade made it worse', () => {
    const m = walk({ cycles: 2, drift: 0.09 });
    // the hips sink: the loop jumps
    expect(seamReport(m).steps).toBeGreaterThan(1.5);
    expect(() => checkSeam(m, { paid: true })).toThrow(/acceptSeam/);
    expect(checkSeam(m, { paid: false })).toMatch(/jumps/);
    const r = editMotion(m, { cycle: true });
    expect(r.motion.frames).toBe(m.frames / 2);
    expect(r.motion.loop).toBe(true);
    expect(seamReport(r.motion).steps).toBeLessThan(1.5);
    expect(checkSeam(r.motion, { paid: true })).toBeUndefined();
    // a cross-fade of a clip two cycles long, cut short: it says to use cycle instead
    const faded = editMotion(m, { trim: [0, Math.round(m.frames * 0.7)], loop: 4 });
    expect(faded.notes.join(' ')).toMatch(/cycle: true/);
  });

  it('resamples to a frame count, retimes to a duration, and takes out a constant turn', () => {
    const m = walk();
    const thirtyTwo = editMotion(m, { frames: 32 }).motion;
    expect(thirtyTwo.frames).toBe(32);
    expect(thirtyTwo.frames / thirtyTwo.fps).toBeCloseTo(m.frames / m.fps, 6);
    const two = editMotion(m, { duration: 2.07 }).motion;
    expect(two.frames / two.fps).toBeCloseTo(2.07, 6);
    // a 17° forward bend on the neck, every frame
    const bent = Motion.parse({ ...m, rotations: { ...m.rotations, neck: m.rotations.spine.map(() => [Math.sin((17 * Math.PI) / 360), 0, 0, Math.cos((17 * Math.PI) / 360)]) } });
    const r = editMotion(bent, { neutralise: { neck: 0 } });
    expect(r.notes.join()).toMatch(/neck's constant 17° turn taken out/);
    for (const q of r.motion.rotations.neck) expect(Math.abs(q[3])).toBeGreaterThan(0.9999);
  });
});

/** A character with a still in s, w and n, a model, and a rig turned 90° from it */
function character(p: Project, opts: { rigTurn?: number } = {}) {
  p.createAsset({ id: 'kid', kind: 'character', description: 'a kid', canvas: { width: 96, height: 96 }, pivot: { x: 48, y: 84 }, baselineY: 84, directions: '8' });
  const dir = path.join(p.assetDir('kid'), 'models');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'base.glb'), mannequin());
  fs.writeFileSync(path.join(dir, 'rig.glb'), mannequin({ rigged: true, turn: opts.rigTurn ?? 0 }));
  p.updateAsset('kid', { model: { file: 'models/base.glb', source: 'test', rig: { file: 'models/rig.glb', source: 'test', type: 'humanoid', humanoid: true } } });
}

const widthOf = (img: Rgba) => {
  let left = img.width, right = -1;
  for (let y = 0; y < img.height; y++) for (let x = 0; x < img.width; x++) {
    if (img.data[(y * img.width + x) * 4 + 3] <= 127) continue;
    left = Math.min(left, x);
    right = Math.max(right, x);
  }
  return right - left + 1;
};

describe('the rig has its own front', () => {
  it('measures it from the skeleton, so a rig turned 90° from its model renders facing s', async () => {
    const p = new Project(tempDir());
    p.init({ name: 'rigfront', render: 'prerendered-3d' });
    character(p, { rigTurn: 90 });
    // the static model's front isn't the rig's
    p.updateAsset('kid', { model: { front: { yaw: -90, source: 'manual' } } });
    expect(p.asset('kid').model!.front.source).toBe('human');
    const L = await loadRigFile(path.join(p.assetDir('kid'), 'models/rig.glb'));
    expect(skeletonFront(L)).toBe(-90);
    const { front } = await assetRig(p, p.asset('kid'));
    expect(front).toBe(-90);
    expect(p.asset('kid').model!.rig!.front).toMatchObject({ yaw: -90, source: 'measured' });
    // from s the rig is as wide as the unturned mannequin from s, not as deep
    p.updateAsset('kid', { model: { front: { yaw: 0, source: 'human' } } });
    const [s] = await renderRigImages(p, { assetId: 'kid', direction: 's', size: 128 });
    const [w] = await renderRigImages(p, { assetId: 'kid', direction: 'w', size: 128 });
    expect(widthOf(await decode(s.png))).toBeGreaterThan(widthOf(await decode(w.png)) * 1.3);
  });

  it('renders a still of the rig at rest (frames: 1), and shows a mask white on black', async () => {
    const p = new Project(tempDir());
    p.init({ name: 'still', render: 'prerendered-3d' });
    character(p);
    await animateFromModel(p, new Providers(), { assetId: 'kid', output: 'direct', directions: ['s', 'w'], frames: 1 });
    expect(p.listFrameFiles('kid', 'raw', 'stand', 's')).toHaveLength(1);
    expect(p.asset('kid').animations.stand.rendered).toMatchObject({ rig: true, output: 'direct' });
    const [mask] = await renderRigImages(p, { assetId: 'kid', direction: 's', passes: ['mask'], size: 64 });
    const m = await decode(mask.png);
    expect(m.data[3]).toBe(255);
    expect(m.data[0]).toBe(0);
  });
});

describe('the hands check', () => {
  it('warns when a motion holds the hands forward and the side view has nothing there', async () => {
    const p = new Project(tempDir());
    p.init({ name: 'carry', render: 'painted' });
    character(p);
    const base = walk();
    // both arms straight out in front, every frame
    const carry = Motion.parse({
      ...base,
      id: 'carry',
      rotations: { ...base.rotations, leftUpperArm: base.rotations.spine.map(() => rotY(-90)), rightUpperArm: base.rotations.spine.map(() => rotY(90)), leftLowerArm: base.rotations.spine.map(() => [0, 0, 0, 1]), rightLowerArm: base.rotations.spine.map(() => [0, 0, 0, 1]) },
    });
    saveMotion(p, carry, 'project');
    // drawn with the arms down: a plain upright figure
    const armsDown = await figurePng({ size: 70, canvas: 96 });
    p.writeFrames('kid', 'raw', 'carry', 'w', [armsDown, armsDown, armsDown, armsDown]);
    p.updateAsset('kid', { animations: { carry: { frames: 4, fps: 8, action: 'model:motion:carry' } } });
    const reports = await qaHands(p, p.asset('kid'), 'carry');
    expect(reports.find(r => r.direction === 'w')!.issues[0].message).toMatch(/arms may be down/);
    // the rig's own render has its hands where they are
    await animateFromModel(p, new Providers(), { assetId: 'kid', motion: 'carry', animation: 'carry', output: 'direct', directions: ['w'], frames: 4 });
    p.updateAsset('kid', { animations: { carry: { action: 'model:motion:carry' } } });
    expect((await qaHands(p, p.asset('kid'), 'carry')).find(r => r.direction === 'w')!.issues).toEqual([]);
  });

  it('warns when a front view holds one arm out to the side, where the motion holds both hands in front', async () => {
    const p = new Project(tempDir());
    p.init({ name: 'carry-front', render: 'painted' });
    character(p);
    const base = walk();
    saveMotion(p, Motion.parse({
      ...base,
      id: 'carry',
      rotations: { ...base.rotations, leftUpperArm: base.rotations.spine.map(() => rotY(-90)), rightUpperArm: base.rotations.spine.map(() => rotY(90)), leftLowerArm: base.rotations.spine.map(() => [0, 0, 0, 1]), rightLowerArm: base.rotations.spine.map(() => [0, 0, 0, 1]) },
    }), 'project');
    // the rig's own render passes
    await animateFromModel(p, new Providers(), { assetId: 'kid', motion: 'carry', animation: 'carry', output: 'direct', directions: ['s'], frames: 4 });
    p.updateAsset('kid', { animations: { carry: { action: 'model:motion:carry' } } });
    expect((await qaHands(p, p.asset('kid'), 'carry')).find(r => r.direction === 's')!.issues).toEqual([]);
    // the same frames with an arm held straight out to one side, from the shoulder to the hand's height
    const out: Buffer[] = [];
    for (const f of p.listFrameFiles('kid', 'raw', 'carry', 's')) {
      const img = await decode(f);
      let top = img.height, bottom = 0, right = 0;
      for (let y = 0; y < img.height; y++) for (let x = 0; x < img.width; x++) {
        if (img.data[(y * img.width + x) * 4 + 3] <= 64) continue;
        top = Math.min(top, y);
        bottom = Math.max(bottom, y);
        right = Math.max(right, x);
      }
      const h = bottom - top;
      fillRect(img, right, Math.round(top + 0.25 * h), Math.min(img.width - right - 1, Math.round(0.3 * h)), Math.round(0.2 * h), [200, 160, 120]);
      out.push(await encode(img));
    }
    p.writeFrames('kid', 'raw', 'carry', 's', out);
    const s = (await qaHands(p, p.asset('kid'), 'carry')).find(r => r.direction === 's')!;
    expect(s.issues[0]?.message).toMatch(/one arm may be held out to the side/);
  });
});

describe('transfer motion', () => {
  it("guides Ludo with the character's own rig, says how long to draw, and gates a jumpy seam", async () => {
    const p = new Project(tempDir());
    p.init({ name: 'transfer', render: 'painted' });
    character(p);
    for (const d of ['s', 'w']) p.writeFrames('kid', 'raw', 'stand', d, [await figurePng({ size: 80, canvas: 96 })]);
    p.updateAsset('kid', { animations: { stand: { frames: 1, fps: 1 } } });
    saveMotion(p, walk({ cycles: 2, drift: 0.09 }), 'project');
    const { client, calls } = fakeLudo();
    const providers = Providers.of({ ludo: client });
    await expect(animateTransferMotion(p, providers, { assetId: 'kid', animation: 'walk', motion: 'clip', directions: ['s'], videoFormat: 'gif', timeoutSec: 5 })).rejects.toThrow(/acceptSeam/);
    expect(calls.filter(c => c.url.endsWith('/transfer-motion'))).toHaveLength(0);
    // a 1.58 s guide is too short for hydra: refused before sending, naming both fixes
    await expect(animateTransferMotion(p, providers, { assetId: 'kid', animation: 'walk', motion: 'clip', directions: ['s'], videoFormat: 'gif', acceptSeam: true, timeoutSec: 5 })).rejects.toThrow(/motion_edit \{ id: 'clip', duration: 3, saveAs \}.*fitDuration: true/);
    await expect(animateTransferMotion(p, providers, { assetId: 'kid', animation: 'walk', motion: 'clip', directions: ['s'], videoFormat: 'gif', acceptSeam: true, duration: 2, timeoutSec: 5 })).rejects.toThrow(/hydra draws 3–5 s in half seconds, not 2 s/);
    expect(calls.filter(c => c.url.endsWith('/transfer-motion'))).toHaveLength(0);
    const r = await animateTransferMotion(p, providers, { assetId: 'kid', animation: 'walk', motion: 'clip', directions: ['s'], videoFormat: 'gif', acceptSeam: true, fitDuration: true, timeoutSec: 5 });
    expect(r.warnings.join(' ')).toMatch(/own rigged model/);
    const post = calls.find(c => c.url.endsWith('/transfer-motion'))!;
    expect((post.body as { duration: number }).duration).toBe(3);
  });

  it('measures each direction against its still after import (qa), and redraws small heads', async () => {
    const p = new Project(tempDir());
    p.init({ name: 'qa', render: 'painted' });
    character(p);
    // a still with a head far wider than the fake's drawings
    const big = blank(96, 96);
    fillRect(big, 18, 6, 60, 30, [230, 200, 170]);
    fillRect(big, 36, 36, 24, 52, [60, 90, 200]);
    p.writeFrames('kid', 'raw', 'stand', 's', [await encode(big)]);
    p.updateAsset('kid', { animations: { stand: { frames: 1, fps: 1 } } });
    saveMotion(p, walk(), 'project');
    const { client, calls } = fakeLudo();
    const r = await animateTransferMotion(p, Providers.of({ ludo: client }), { assetId: 'kid', animation: 'walk', motion: 'clip', directions: ['s'], videoFormat: 'gif', fitDuration: true, qa: { retries: 1 }, timeoutSec: 5 });
    expect(r.warnings.join(' ')).toMatch(/Head width against the still: s 0\.\d+ \(small: s\)/);
    const posts = calls.filter(c => c.url.endsWith('/transfer-motion'));
    expect(posts).toHaveLength(2);
    expect(r.warnings.join(' ')).toMatch(/Redrew s/);
    // the retry says what to keep (QA 7.2), where the first try had no prompt
    expect((posts[0].body as { prompt?: string }).prompt).toBeUndefined();
    expect((posts[1].body as { prompt: string }).prompt).toContain(PROPORTION_CLAUSE);
    expect(r.warnings.join(' ')).toMatch(/Retried s with the prompt/);
  }, 20_000);

  it('refuses a typical adult mannequin for a big-headed character with no rest poses', async () => {
    const p = new Project(tempDir());
    p.init({ name: 'chibi', render: 'painted' });
    p.createAsset({ id: 'chibi', kind: 'character', description: 'a chibi', canvas: { width: 96, height: 96 }, directions: '4' });
    const img = blank(96, 96);
    fillRect(img, 20, 10, 56, 40, [230, 200, 170]); // a head as wide as the shoulders and more
    fillRect(img, 36, 50, 24, 40, [60, 90, 200]);
    p.writeFrames('chibi', 'raw', 'stand', 's', [await encode(img)]);
    saveMotion(p, walk(), 'project');
    const providers = Providers.of({ ludo: fakeLudo().client });
    await expect(animateTransferMotion(p, providers, { assetId: 'chibi', animation: 'walk', motion: 'clip', directions: ['s'], videoFormat: 'gif' })).rejects.toThrow(/typical adult's/);
  });
});

describe('Phase 11: durations, retries, seams and contacts', () => {
  it("checks a length against Ludo's model before sending, and fits a guide to one it takes", () => {
    const hydra = { model: 'hydra', durations: [3, 3.5, 4, 4.5, 5] };
    const forge = { model: 'forge', durations: [1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5] };
    // the QA round's 2.09 s loop: hydra refuses it, naming both fixes
    expect(() => transferDuration({ guide: 2.09, limits: hydra, what: "motion_edit { id: 'carry', duration: <s>, saveAs }" })).toThrow(/hydra draws 3–5 s in half seconds.*duration: 3, saveAs.*fitDuration: true/);
    expect(transferDuration({ guide: 2.09, limits: hydra, fit: true, what: '' })).toEqual({ duration: 3, retime: 3 });
    // slowed to the nearest length at or above, never cut
    expect(transferDuration({ guide: 3.2, limits: hydra, fit: true, what: '' })).toEqual({ duration: 3.5, retime: 3.5 });
    expect(transferDuration({ guide: 3.02, limits: hydra, fit: true, what: '' })).toEqual({ duration: 3 });
    expect(transferDuration({ guide: 3.2, limits: hydra, what: '' })).toEqual({ duration: 3 });
    expect(transferDuration({ guide: 2.09, limits: forge, what: '' })).toEqual({ duration: 2 });
    expect(() => transferDuration({ given: 2, limits: hydra, what: '' })).toThrow(/not 2 s/);
    expect(transferDuration({ given: 4, guide: 2.09, limits: hydra, fit: true, what: '' })).toEqual({ duration: 4, retime: 4 });
    expect(transferDuration({ preset: 2.2, limits: forge, what: '' })).toEqual({ duration: 2 });
  });

  it('says what a retry should keep: the proportions, the facing from behind, a seamless loop', () => {
    expect(retryClauses('s', { head: true, seam: false })).toEqual([PROPORTION_CLAUSE]);
    expect(retryClauses('n', { head: true, seam: false })).toEqual([PROPORTION_CLAUSE, FACING_AWAY_CLAUSE]);
    expect(retryClauses('nw', { head: true, seam: false })).toContain(FACING_AWAY_CLAUSE);
    expect(retryClauses('w', { head: false, seam: true })).toEqual([SEAM_CLAUSE]);
  });

  it('measures a seam as qa_walk_cycle does', async () => {
    const frames = [];
    for (let i = 0; i < 6; i++) {
      const img = blank(64, 64);
      fillRect(img, 10 + i * 4, 10, 10, 40, [200, 80, 80]);
      frames.push(img);
    }
    const drift = measureSeam(frames);
    expect(drift.ratio).toBeGreaterThan(SEAM_MAX);
    expect(seamJumps(drift)).toBe(true);
    expect(seamJumps(drift, drift.ratio + 1)).toBe(false);
    const steady = measureSeam([frames[0], frames[1], frames[0], frames[1]]);
    expect(seamJumps(steady)).toBe(false);
  });

  it('redraws a direction whose loop jumps in the same call (qa.maxSeam)', async () => {
    const p = new Project(tempDir());
    p.init({ name: 'seam', render: 'painted' });
    character(p);
    p.writeFrames('kid', 'raw', 'stand', 's', [await figurePng({ size: 80, canvas: 96 })]);
    p.updateAsset('kid', { animations: { stand: { frames: 1, fps: 1 } } });
    saveMotion(p, walk(), 'project');
    const { client, calls } = fakeLudo({ seamJumps: 1 });
    const r = await animateTransferMotion(p, Providers.of({ ludo: client }), { assetId: 'kid', animation: 'walk', motion: 'clip', directions: ['s'], videoFormat: 'gif', fitDuration: true, qa: { minHeadRatio: 0.5, retries: 1 }, timeoutSec: 5 });
    const posts = calls.filter(c => c.url.endsWith('/transfer-motion'));
    expect(posts).toHaveLength(2);
    expect(r.warnings.join(' ')).toMatch(/Loop seam in typical steps \(at most 1\.75\): s \d+(\.\d+)? \(jumps: s\)/);
    expect((posts[1].body as { prompt: string }).prompt).toBe(SEAM_CLAUSE);
    expect(r.warnings.join(' ')).toMatch(/Redrew s \(.*seam 1(\.\d+)?\)/);
    // a loop that passes isn't sent again
    const again = fakeLudo();
    await animateTransferMotion(p, Providers.of({ ludo: again.client }), { assetId: 'kid', animation: 'walk', motion: 'clip', directions: ['s'], videoFormat: 'gif', fitDuration: true, qa: { minHeadRatio: 0.5 }, timeoutSec: 5 });
    expect(again.calls.filter(c => c.url.endsWith('/transfer-motion'))).toHaveLength(1);
  });

  it("takes an animation's contacts from its 3D motion in qa_walk_cycle, for every direction", async () => {
    const p = new Project(tempDir());
    p.init({ name: 'contacts', render: 'painted' });
    character(p);
    const m = Motion.parse({ ...walk(), contacts: { leftFoot: [[0, 2]], rightFoot: [[4, 6]] } });
    saveMotion(p, m, 'project');
    for (const d of ['s', 'w']) p.writeFrames('kid', 'raw', 'walk', d, await walkFramesFor(8));
    p.updateAsset('kid', { animations: { walk: { frames: 8, fps: 8, action: 'model:motion:clip' } } });
    const reports = await qaWalkCycle(p, { assetId: 'kid', animation: 'walk', stage: 'raw' });
    const want = spriteContacts(m, 8);
    expect(want.length).toBeGreaterThan(0);
    expect(p.asset('kid').animations.walk.contacts).toEqual(want);
    for (const r of reports) expect(r.contacts).toEqual(want);
    expect(p.provenance('kid').some(e => e.op === 'qa_contacts' && /from motion clip/.test(e.note ?? ''))).toBe(true);
  });
});

describe('edits are put back on their frame', () => {
  it('keeps the frame outside the mask, and refuses an edit that redrew the figure', async () => {
    const original = blank(64, 64);
    fillRect(original, 20, 8, 24, 52, [40, 80, 200]);
    const edited = blank(64, 64);
    fillRect(edited, 20, 8, 24, 52, [200, 40, 40]);
    const mask = blank(64, 64);
    fillRect(mask, 0, 30, 64, 10, [255, 255, 255]);
    expect(checkEdit(original, edited, mask).moved).toBe(false);
    const out = compositeEdit(original, edited, mask);
    expect([...out.data.subarray((10 * 64 + 30) * 4, (10 * 64 + 30) * 4 + 3)]).toEqual([40, 80, 200]);
    expect([...out.data.subarray((35 * 64 + 30) * 4, (35 * 64 + 30) * 4 + 3)]).toEqual([200, 40, 40]);
    const taller = blank(64, 64);
    fillRect(taller, 26, 0, 12, 63, [200, 40, 40]);
    expect(checkEdit(original, taller, mask).moved).toBe(true);
  });

  it('leaves the frame and keeps a moved edit as a candidate', async () => {
    const p = new Project(tempDir());
    p.init({ render: 'painted' });
    p.createAsset({ id: 'hero', description: 'fox', canvas: { width: 64, height: 64 }, directions: '4' });
    const frame = await figurePng({ size: 60, canvas: 64 });
    p.writeFrames('hero', 'raw', 'stand', 's', [frame]);
    const maskFile = path.join(p.root, 'mask.png');
    const m = blank(64, 64);
    fillRect(m, 0, 20, 64, 20, [255, 255, 255]);
    fs.writeFileSync(maskFile, await encode(m));
    // the fake draws a figure half the canvas tall: a redraw, not an edit
    const r = await editImage(p, Providers.of({ ludo: fakeLudo({ imageSize: 128 }).client }), { assetId: 'hero', animation: 'stand', direction: 's', prompt: 'hat', mask: 'mask.png', timeoutSec: 5 });
    expect(r.warnings.join(' ')).toMatch(/redrew the figure/);
    expect(fs.readFileSync(p.listFrameFiles('hero', 'raw', 'stand', 's')[0]).equals(frame)).toBe(true);
    expect(fs.existsSync(path.join(p.candidatesDir('hero', r.done[0]), '01.png'))).toBe(true);
  });

  it('saves a WebP sheet as a PNG', async () => {
    const webp = await sharp({ create: { width: 4, height: 4, channels: 4, background: '#ff0000' } }).webp().toBuffer();
    const png = await asPng(webp);
    expect(png.readUInt32BE(0)).toBe(0x89504e47);
  });
});

describe('proportions against the stand', () => {
  it('flags a direction drawn with a small head, and normalises only the directions asked for', async () => {
    const p = new Project(tempDir());
    p.init({ render: 'painted' });
    p.createAsset({ id: 'kid', kind: 'character', description: 'a kid', canvas: { width: 64, height: 64 }, directions: '4' });
    const figure = async (head: number) => {
      const img = blank(64, 64);
      fillRect(img, 32 - head / 2, 4, head, 20, [230, 200, 170]);
      fillRect(img, 24, 24, 16, 36, [60, 90, 200]);
      return encode(img);
    };
    for (const d of ['s', 'w', 'n']) p.writeFrames('kid', 'raw', 'stand', d, [await figure(30)]);
    for (const d of ['s', 'w', 'n']) p.writeFrames('kid', 'raw', 'carry', d, [await figure(d === 'w' ? 20 : 30), await figure(d === 'w' ? 20 : 30)]);
    p.updateAsset('kid', { animations: { stand: { frames: 1, fps: 1 }, carry: { frames: 2, fps: 8 } } });
    await normaliseAsset(p, { assetId: 'kid' });
    const reports = await qaProportions(p, p.asset('kid'), 'carry');
    expect(reports.find(r => r.direction === 'w')!.head).toBeLessThan(0.8);
    expect(reports.find(r => r.direction === 's')!.issues).toEqual([]);
    const qa = await qaReport(p, 'kid');
    expect(qa.issues.some(i => i.where === 'carry/w' && /head/.test(i.message))).toBe(true);
    const before = fs.readFileSync(p.listFrameFiles('kid', 'frames', 'carry', 's')[0]);
    p.writeFrames('kid', 'raw', 'carry', 's', [await figure(26), await figure(26)]);
    p.writeFrames('kid', 'raw', 'carry', 'w', [await figure(30), await figure(30)]);
    const results = await normaliseAsset(p, { assetId: 'kid', animation: 'carry', directions: ['w'] });
    expect(results.map(r => r.direction)).toContain('w');
    expect(results.map(r => r.direction)).not.toContain('s');
    expect(fs.readFileSync(p.listFrameFiles('kid', 'frames', 'carry', 's')[0]).equals(before)).toBe(true);
  });
});

/** fal returning a mannequin GLB (or a flat one) for every model call */
function fal(glbs: Buffer[]) {
  let n = 0;
  const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  const fetchImpl = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const m = url.match(/files\/(\d+)\//);
    if (m) return new Response(new Uint8Array(glbs[Number(m[1])]), { status: 200 });
    if (init?.method === 'POST') {
      const id = `r${n++}`;
      return json({ request_id: id, status_url: `https://queue.fal.run/fal-ai/trellis-2/requests/${id}/status` });
    }
    if (url.endsWith('/status')) return json({ status: 'COMPLETED' });
    const id = Number(url.split('/').pop()!.slice(1));
    return json({ model_glb: { url: `https://v3.fal.media/files/${id}/model.glb`, content_type: 'model/gltf-binary', file_name: 'model.glb' } });
  }) as typeof fetch;
  return new FalClient({ apiKey: 'k', fetch: fetchImpl, pollInterval: 1, retryDelays: [] });
}

describe('models: flat check, history, texture edits and sharing', () => {
  it('warns about a flat model, keeps the replaced one, and reverts to it with its rig', async () => {
    const p = new Project(tempDir());
    p.init({ name: 'models', render: 'prerendered-3d' });
    p.createAsset({ id: 'kid', kind: 'character', description: 'a kid', canvas: { width: 96, height: 96 }, directions: '4' });
    p.writeFrames('kid', 'raw', 'stand', 's', [await figurePng({ size: 80, canvas: 96 })]);
    const providers = Providers.of({ fal: fal([mannequin(), mannequin({ depth: 0.1 })]) });
    const first = await generateModel(p, providers, { assetId: 'kid', timeoutSec: 5 });
    // give it a rig, as rig_model would
    fs.writeFileSync(path.join(p.assetDir('kid'), 'models/rig-x.glb'), mannequin({ rigged: true }));
    p.updateAsset('kid', { model: { rig: { file: 'models/rig-x.glb', source: 'test', type: 'humanoid', humanoid: true } } });
    const second = await generateModel(p, providers, { assetId: 'kid', timeoutSec: 5, seed: 3 });
    expect(second.warnings.join(' ')).toMatch(/flat from the side/);
    expect(p.asset('kid').model!.rig).toBeUndefined();
    expect(p.asset('kid').modelHistory!.at(-1)!.rig!.file).toBe('models/rig-x.glb');
    const r = await revertAsset(p, { assetId: 'kid', genId: first.done[0] });
    expect(r.restored[0]).toMatch(/with its rig/);
    expect(p.asset('kid').model!.file).toBe(`models/${first.done[0]}.glb`);
    expect(p.asset('kid').model!.rig!.file).toBe('models/rig-x.glb');
    expect(p.asset('kid').modelHistory!.some(m => m.file === `models/${second.done[0]}.glb`)).toBe(true);
  });

  it('recolours a texture in the model and its rig, and shares a model between assets', async () => {
    const p = new Project(tempDir());
    p.init({ name: 'tex', render: 'prerendered-3d' });
    p.createAsset({ id: 'mannequin', kind: 'character', description: 'a mannequin', canvas: { width: 96, height: 96 }, directions: '4' });
    p.createAsset({ id: 'body', kind: 'character', description: 'a body', canvas: { width: 96, height: 96 }, directions: '4' });
    // a textured quad: half brown "hair", half skin
    const tex = blank(8, 8);
    fillRect(tex, 0, 0, 8, 4, [120, 70, 30]);
    fillRect(tex, 0, 4, 8, 4, [230, 190, 160]);
    const quad = {
      positions: Float32Array.from([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]),
      normals: Float32Array.from([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
      uvs: Float32Array.from([0, 1, 1, 1, 1, 0, 0, 0]),
      colors: null,
      indices: Uint32Array.from([0, 1, 2, 0, 2, 3]),
      material: { color: [1, 1, 1, 1], texture: 0 },
    };
    const glb = Buffer.from(writeGlb({ meshes: [quad], images: [{ mimeType: 'image/png', bytes: await encode(tex) }] }));
    const dir = path.join(p.assetDir('mannequin'), 'models');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'm.glb'), glb);
    fs.writeFileSync(path.join(dir, 'rig-m.glb'), glb);
    p.updateAsset('mannequin', { model: { file: 'models/m.glb', source: 'test', rig: { file: 'models/rig-m.glb', source: 'test', type: 'other' } } });
    const r = await editModelTexture(p, { assetId: 'mannequin', select: { hue: [15, 40], saturation: [0.5, 1], value: [0.3, 0.6] }, sample: { hue: [0, 40], saturation: [0.1, 0.4], value: [0.8, 1] }, grow: 0 });
    const rec = p.asset('mannequin').model!;
    expect(rec.file).not.toBe('models/m.glb');
    expect(rec.rig!.file).not.toBe('models/rig-m.glb');
    expect(r.notes.join(' ')).toMatch(/recoloured #e6bea0/);
    const { json, bin } = readGlb(fs.readFileSync(path.join(p.assetDir('mannequin'), rec.file)));
    const view = json.bufferViews[json.images![0].bufferView!];
    const img = await decode(bin.subarray(view.byteOffset ?? 0, (view.byteOffset ?? 0) + view.byteLength));
    expect(img.data[0]).toBeGreaterThan(200);
    expect(p.asset('mannequin').modelHistory!.at(-1)!.file).toBe('models/m.glb');

    const shared = shareModel(p, { from: 'mannequin', to: 'body' });
    expect(fs.existsSync(path.join(p.assetDir('body'), shared.record.file))).toBe(true);
    expect(fs.existsSync(path.join(p.assetDir('body'), shared.record.rig!.file))).toBe(true);
    expect(modelOf(p, p.asset('body'))!.rig!.type).toBe('other');
  });
});
