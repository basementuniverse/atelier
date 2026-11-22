import fs from 'node:fs';
import path from 'node:path';
import { zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { Project } from '../src/core/project.js';
import { Providers } from '../src/providers/registry.js';
import { FalClient } from '../src/providers/fal.js';
import { MOTION_TEMPLATES, fitRest, humanoid, motionJoints, type Joints } from '../src/core/skeleton.js';
import {
  MotionExistsError,
  deleteMotion,
  editMotion,
  editStoredMotion,
  historySummary,
  readHistory,
  stepHistory,
  getMotion,
  hasMotion,
  libraryDir,
  listMotions,
  motionFrom2D,
  poseAtFrame,
  saveMotion,
  seamError,
  spriteContacts,
  useMotion,
} from '../src/core/motions.js';
import { bodyFromRest, motionJoints3d } from '../src/core/motion3d.js';
import { mapBones, parseBvh, retarget } from '../src/core/retarget.js';
import { readGltfClip, readSmplParams, smplClip } from '../src/core/importers.js';
import { estimateBodyFromRest, estimateBodySam3d, importMeshy, importMotionFile, bodyFromKeypoints } from '../src/core/motionImport.js';
import { encodeVideo, ffmpegPath, mannequinFrames, mannequinGlb, motionSheet } from '../src/core/mannequin.js';
import { animateFromSkeleton, createSkeleton, renderGuides, resolveMotion } from '../src/core/rig.js';
import { buildCutout } from '../src/core/cutout.js';
import { animateTransferMotion, normaliseAsset } from '../src/core/ops.js';
import { Motion, type RestPose } from '../src/core/schema.js';
import { defaultBody, fk, keypoints3d } from '../web/render/humanoid.js';
import { fromEuler, fromTo, mul, rotX, rotZ, rotate, slerp } from '../web/render/quat.js';
import { loadScene } from '../web/render/gltf.js';
import { encode, blank } from '../src/image/raw.js';
import { fakeLudo, fakePixelLabSkeleton } from './fakes.js';
import { fillRect, tempDir } from './helpers.js';

const close = (a: number[], b: number[], eps = 1e-6) => a.forEach((v, i) => expect(Math.abs(v - b[i])).toBeLessThan(eps));
const quatClose = (a: number[], b: number[], eps = 1e-3) => {
  const d = Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3]);
  expect(1 - d).toBeLessThan(eps);
};

/** A Mixamo-named BVH in centimetres: the left knee bends 60° over 31 frames; the rest of the body holds still */
function bvh(opts: { apose?: boolean; turn?: 'back' | 'zup' } = {}): string {
  const T = (v: number[]) => {
    if (opts.turn === 'back') return [-v[0], v[1], -v[2]];
    if (opts.turn === 'zup') return [v[0], -v[2], v[1]];
    return v;
  };
  const off = (v: number[]) => `OFFSET ${T(v).join(' ')}`;
  const ch = 'CHANNELS 3 Zrotation Xrotation Yrotation';
  const arm = (s: number, name: string) => {
    const dir = opts.apose ? [Math.SQRT1_2 * s, -Math.SQRT1_2, 0] : [s, 0, 0];
    const along = (len: number) => off(dir.map(d => d * len));
    return `JOINT ${name}Shoulder { ${off([3 * s, 10, 0])} ${ch}
      JOINT ${name}Arm { ${off([12 * s, 0, 0])} ${ch}
        JOINT ${name}ForeArm { ${along(28)} ${ch}
          JOINT ${name}Hand { ${along(26)} ${ch} End Site { ${along(8)} } } } } }`;
  };
  const leg = (s: number, name: string) => `JOINT ${name}UpLeg { ${off([9 * s, -4, 0])} ${ch}
    JOINT ${name}Leg { ${off([0, -43, 0])} ${ch}
      JOINT ${name}Foot { ${off([0, -42, 0])} ${ch}
        JOINT ${name}ToeBase { ${off([0, -6, 12])} ${ch} End Site { ${off([0, 0, 5])} } } } } }`;
  const hierarchy = `HIERARCHY
ROOT Hips { ${off([0, 0, 0])} CHANNELS 6 Xposition Yposition Zposition Zrotation Xrotation Yrotation
  JOINT Spine { ${off([0, 10, 0])} ${ch}
    JOINT Spine1 { ${off([0, 14, 0])} ${ch}
      JOINT Spine2 { ${off([0, 13, 0])} ${ch}
        JOINT Neck { ${off([0, 15, 0])} ${ch} JOINT Head { ${off([0, 8, 0])} ${ch} End Site { ${off([0, 20, 0])} } } }
        ${arm(1, 'Left')}
        ${arm(-1, 'Right')} } } }
  ${leg(1, 'Left')}
  ${leg(-1, 'Right')} }`;
  // joints in file order: Hips, Spine, Spine1, Spine2, Neck, Head, LeftShoulder…LeftHand, RightShoulder…RightHand, LeftUpLeg…LeftToeBase, Right…
  const names = ['Spine', 'Spine1', 'Spine2', 'Neck', 'Head', 'LeftShoulder', 'LeftArm', 'LeftForeArm', 'LeftHand', 'RightShoulder', 'RightArm', 'RightForeArm', 'RightHand', 'LeftUpLeg', 'LeftLeg', 'LeftFoot', 'LeftToeBase', 'RightUpLeg', 'RightLeg', 'RightFoot', 'RightToeBase'];
  const frames = 31;
  const rows: string[] = [];
  for (let f = 0; f < frames; f++) {
    const root = [...T([0, 95, 0]), 0, 0, 0];
    const joints = names.flatMap(n => (n === 'LeftLeg' ? (opts.turn ? [0, 0, 0] : [0, (60 * f) / (frames - 1), 0]) : [0, 0, 0]));
    rows.push([...root, ...joints].join(' '));
  }
  return `${hierarchy}\nMOTION\nFrames: ${frames}\nFrame Time: ${1 / 30}\n${rows.join('\n')}\n`;
}

function project(): Project {
  const p = new Project(tempDir());
  p.init({ name: 'motions' });
  return p;
}

describe('quaternions and the humanoid', () => {
  it('compose like three.js and turn the way their names say', () => {
    close(rotate(rotZ(-90), [1, 0, 0]), [0, -1, 0]);
    close(rotate(rotX(90), [0, 1, 0]), [0, 0, 1]);
    // ZXY channels: Rz · Rx · Ry
    quatClose(fromEuler([30, 40, 50], 'ZXY'), mul(mul(rotZ(30), rotX(40)), [0, Math.sin((50 * Math.PI) / 360), 0, Math.cos((50 * Math.PI) / 360)]));
    close(rotate(fromTo([1, 0, 0], [0, 0, -2]), [1, 0, 0]), [0, 0, -1]);
    quatClose(slerp(rotX(0), rotX(90), 0.5), rotX(45));
  });

  it('stands the typical body 1 hip height up, about 1.8 tall, with its left on +x', () => {
    const body = defaultBody(1);
    const f = fk(body, {});
    expect(f.pos.hips[1]).toBe(1);
    expect(f.pos.leftFoot[1]).toBeCloseTo(0.07, 6);
    expect(f.pos.leftHand[0]).toBeGreaterThan(0.6);
    expect(f.pos.rightHand[0]).toBeLessThan(-0.6);
    const k = keypoints3d(body, f);
    expect(k.NOSE[2]).toBeGreaterThan(0);
    expect(k['LEFT EYE'][0]).toBeGreaterThan(0);
  });
});

describe("Phase 3's motions in 3D", () => {
  const skeleton = humanoid('humanoid');
  const box = { left: 20, top: 8, right: 43, bottom: 60 };

  it('project to the joints Phase 3 drew, through the 3D path', () => {
    for (const [t, tolerance] of [['walk-8', 0.6], ['idle', 0.1], ['run-6', 2.5]] as const) {
      const anim = MOTION_TEMPLATES[t]();
      const m3 = motionFrom2D(skeleton, t, anim);
      for (const pitch of [0, 30]) {
        const rests: Record<string, RestPose> = {};
        for (const d of ['s', 'w', 'n', 'se']) rests[d] = { animation: 'stand', size: { width: 64, height: 64 }, joints: fitRest(box, d, pitch), source: 'fit' };
        const body = bodyFromRest(rests, pitch);
        for (const direction of ['s', 'w', 'se', 'n']) {
          const rest = rests[direction].joints;
          const a = motionJoints(skeleton, anim, rest, { pitch, direction });
          const b = motionJoints3d(body, m3, rest, { pitch, direction }, anim.frames);
          for (const [i, frame] of a.entries()) {
            for (const label of Object.keys(frame)) {
              expect(Math.hypot(frame[label].x - b[i][label].x, frame[label].y - b[i][label].y), `${t} ${pitch}° ${direction} ${i} ${label}`).toBeLessThan(tolerance);
            }
          }
        }
      }
    }
  });

  it('carry a draw order: the far shoulder is behind the near one, seen from the side', () => {
    const m3 = motionFrom2D(skeleton, 'walk', MOTION_TEMPLATES['walk-8']());
    const rests: Record<string, RestPose> = { w: { animation: 'stand', size: { width: 64, height: 64 }, joints: fitRest(box, 'w', 30), source: 'fit' } };
    const frames = motionJoints3d(bodyFromRest(rests, 30), m3, rests.w.joints, { pitch: 30, direction: 'w' }, 8);
    // facing west (screen-left), the character's left side is towards the camera
    expect(frames[0]['LEFT SHOULDER'].z!).toBeGreaterThan(frames[0]['RIGHT SHOULDER'].z!);
    expect(Math.max(...Object.values(frames[0]).map(j => j.z ?? -99))).toBe(0);
  });
});

describe('the motion library', () => {
  it('keeps motions shared by every game, and copies one into a game when it is used', () => {
    expect(libraryDir()).toBe(process.env.ATELIER_LIBRARY_DIR);
    const p = project();
    const m = motionFrom2D(humanoid('h'), 'walk-lib', MOTION_TEMPLATES['walk-8']());
    saveMotion(undefined, { ...m, source: { kind: 'other', license: 'test licence', redistributable: false } }, 'library');
    expect(hasMotion(p, 'walk-lib')).toBe('library');
    expect(listMotions(p).find(x => x.id === 'walk-lib')).toMatchObject({ where: 'library', loop: true });
    useMotion(p, 'walk-lib');
    expect(hasMotion(p, 'walk-lib')).toBe('project');
    expect(getMotion(p, 'walk-lib').motion.source).toMatchObject({ license: 'test licence', redistributable: false });
    expect(listMotions(p).find(x => x.id === 'walk-lib')?.where).toBe('both');
    expect(p.provenance().some(e => e.op === 'motion_use')).toBe(true);
    expect(() => getMotion(p, 'nope')).toThrow(/No motion "nope"/);
  });

  it('stores rotations compactly: identity bones left out, 4 decimals', () => {
    const p = project();
    const m = motionFrom2D(humanoid('h'), 'idle-c', MOTION_TEMPLATES.idle());
    const file = saveMotion(p, m, 'project');
    const stored = JSON.parse(fs.readFileSync(file, 'utf8'));
    expect(stored.rotations.leftToes).toBeUndefined();
    expect(String(stored.rotations.leftUpperArm[0][0]).split('.')[1]?.length ?? 0).toBeLessThanOrEqual(4);
  });
});

describe('importing', () => {
  it('reads a BVH, recognises a Mixamo-named rig and keeps a knee bend as a knee bend', () => {
    const clip = parseBvh(bvh());
    expect(clip.frames).toBe(31);
    expect(clip.fps).toBe(30);
    expect(mapBones(clip.bones.map(b => b.name)).rig).toBe('mixamo');
    const { motion, unmapped } = retarget(clip, { id: 'knee', source: { kind: 'bvh', redistributable: true } });
    expect(unmapped).toEqual([]);
    quatClose(motion.rotations.leftLowerLeg[30], rotX(60));
    expect(motion.rotations.rightLowerLeg).toBeDefined();
    quatClose(motion.rotations.rightLowerLeg[30], [0, 0, 0, 1]);
    expect(motion.root.translation[0][1]).toBeCloseTo(1, 1);
    // the right foot never moves; the left one lifts as the knee bends
    expect(motion.contacts.rightFoot).toEqual([[0, 30]]);
    expect(motion.contacts.leftFoot[0][0]).toBe(0);
    expect(motion.contacts.leftFoot[0][1]).toBeLessThan(30);
  });

  it("handles a rig in an A-pose: its arms come out hanging as they were", () => {
    const { motion } = retarget(parseBvh(bvh({ apose: true })), { id: 'a', source: { kind: 'bvh', redistributable: true } });
    const pose = poseAtFrame(motion, 0);
    const f = fk(defaultBody(1), pose.rotations);
    const arm = [f.pos.leftLowerArm[0] - f.pos.leftUpperArm[0], f.pos.leftLowerArm[1] - f.pos.leftUpperArm[1]];
    expect(arm[1] / arm[0]).toBeCloseTo(-1, 2);
  });

  it('stands up and turns round a rig built facing away, or with z up', () => {
    for (const turn of ['back', 'zup'] as const) {
      const { motion } = retarget(parseBvh(bvh({ turn })), { id: turn, source: { kind: 'bvh', redistributable: true } });
      const f = fk(defaultBody(1), poseAtFrame(motion, 0).rotations);
      expect(f.pos.head[1], turn).toBeGreaterThan(f.pos.hips[1] + 0.4);
      expect(f.pos.leftUpperLeg[0], turn).toBeGreaterThan(0);
      expect(motion.root.translation[0][1], turn).toBeCloseTo(1, 1);
    }
  });

  it('imports a file into the library, marking Mixamo files not redistributable', async () => {
    const dir = tempDir();
    const file = path.join(dir, 'Knee Bend.bvh');
    fs.writeFileSync(file, bvh().replace(/Hips/g, 'mixamorig:Hips'));
    const r = await importMotionFile(undefined, { file });
    expect(r.motion).toMatchObject({ id: 'knee-bend', where: 'library', frames: 31 });
    expect(r.motion.source).toMatchObject({ kind: 'bvh', redistributable: false });
    await expect(importMotionFile(undefined, { file })).rejects.toThrow(/already in the library/);
    const clash = await importMotionFile(undefined, { file }).catch(e => e);
    expect(clash).toBeInstanceOf(MotionExistsError);
    expect(clash).toMatchObject({ id: 'knee-bend', where: 'library', free: 'knee-bend-2' });
  });

  it('reads a glTF animation, and a VRMA through its own humanoid map', () => {
    // two nodes, hips and a "knee" child, with a rotation track; named oddly, mapped by the VRMA extension
    const times = Float32Array.from([0, 1]);
    const rots = Float32Array.from([0, 0, 0, 1, Math.sin(Math.PI / 6), 0, 0, Math.cos(Math.PI / 6)]);
    const bytes = new Uint8Array([...new Uint8Array(times.buffer), ...new Uint8Array(rots.buffer)]);
    const json = {
      asset: { version: '2.0' },
      scenes: [{ nodes: [0] }],
      nodes: [{ name: 'a', translation: [0, 1, 0], children: [1] }, { name: 'b', translation: [0, -0.5, 0] }],
      buffers: [{ byteLength: bytes.length, uri: `data:application/octet-stream;base64,${Buffer.from(bytes).toString('base64')}` }],
      bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 8 }, { buffer: 0, byteOffset: 8, byteLength: 32 }],
      accessors: [{ bufferView: 0, componentType: 5126, count: 2, type: 'SCALAR', max: [1] }, { bufferView: 1, componentType: 5126, count: 2, type: 'VEC4' }],
      animations: [{ name: 'bend', samplers: [{ input: 0, output: 1, interpolation: 'LINEAR' }], channels: [{ sampler: 0, target: { node: 1, path: 'rotation' } }] }],
      extensions: { VRMC_vrm_animation: { humanoid: { humanBones: { hips: { node: 0 }, leftLowerLeg: { node: 1 } } } } },
    };
    const clip = readGltfClip(JSON.stringify(json), { fps: 10 });
    expect(clip.frames).toBe(11);
    expect(clip.humanoid).toEqual({ hips: 0, leftLowerLeg: 1 });
    quatClose(clip.rot[1]![10], rotX(60));
    quatClose(clip.rot[1]![5], rotX(30));
    expect(clip.clips).toEqual([{ name: 'bend', seconds: 1 }]);
  });

  it('reads SMPL parameters from an .npz, standing a z-up capture up', () => {
    const npy = (shape: number[], values: number[]) => {
      let header = `{'descr': '<f4', 'fortran_order': False, 'shape': (${shape.join(', ')}${shape.length === 1 ? ',' : ''}), }`;
      while ((10 + header.length + 1) % 64) header += ' ';
      header += '\n';
      const head = new Uint8Array([0x93, ...Buffer.from('NUMPY'), 1, 0, header.length & 255, header.length >> 8, ...Buffer.from(header)]);
      return new Uint8Array([...head, ...new Uint8Array(Float32Array.from(values).buffer)]);
    };
    const frames = 4;
    const poses: number[] = [];
    for (let f = 0; f < frames; f++) {
      const row = new Array(72).fill(0);
      // AMASS: the body lies along z until the root turns it, 90° about x
      row[0] = Math.PI / 2;
      // the left knee (joint 4) bends a little more each frame
      row[12] = (f / (frames - 1)) * (Math.PI / 3);
      poses.push(...row);
    }
    const zip = zipSync({ 'poses.npy': npy([frames, 72], poses), 'trans.npy': npy([frames, 3], new Array(frames * 3).fill(0)), 'mocap_framerate.npy': npy([], [60]) });
    const params = readSmplParams(zip);
    expect(params).toMatchObject({ frames: 4, posesPerFrame: 72, fps: 60 });
    const { motion } = retarget(smplClip(params), { id: 'smpl', source: { kind: 'smpl', redistributable: true } });
    const f = fk(defaultBody(1), poseAtFrame(motion, 0).rotations);
    expect(f.pos.head[1]).toBeGreaterThan(f.pos.hips[1] + 0.4);
    quatClose(motion.rotations.leftLowerLeg[3], rotX(60), 2e-3);
  });
});

describe('editing', () => {
  const walk = () => motionFrom2D(humanoid('h'), 'walk', MOTION_TEMPLATES['walk-8']());

  it('trims, mirrors, turns, changes speed and resamples', () => {
    const m = walk();
    const trimmed = editMotion(m, { trim: [2, 12] }).motion;
    expect(trimmed.frames).toBe(11);
    expect(trimmed.loop).toBe(false);
    const mirrored = editMotion(m, { mirror: true }).motion;
    quatClose(mirrored.rotations.rightUpperLeg[5], [m.rotations.leftUpperLeg[5][0], -m.rotations.leftUpperLeg[5][1], -m.rotations.leftUpperLeg[5][2], m.rotations.leftUpperLeg[5][3]]);
    const faster = editMotion(m, { speed: 2 }).motion;
    expect(faster.fps).toBe(m.fps * 2);
    const resampled = editMotion(m, { fps: 15 }).motion;
    expect(resampled.frames).toBe(Math.round(m.frames / 2));
    expect(resampled.fps).toBe(15);
    const turned = editMotion(m, { turn: 90 }).motion;
    const f = rotate(turned.rotations.hips[0], [0, 0, 1]);
    close(f, [1, 0, 0], 1e-3);
    expect(editMotion(turned, { turn: 'front' }).notes[0]).toMatch(/turned -90°/);
  });

  it('cross-fades a seam into a loop', () => {
    const m = editMotion(walk(), { trim: [0, 20] }).motion;
    const before = seamError({ ...m, loop: true });
    const looped = editMotion(m, { loop: 4 });
    expect(looped.motion.loop).toBe(true);
    expect(looped.motion.frames).toBe(17);
    expect(seamError(looped.motion)).toBeLessThan(before);
    expect(looped.notes[0]).toMatch(/loops \(seam/);
  });

  it('edits a stored motion where it is, renames it, or saves it as another', () => {
    const p = project();
    saveMotion(p, walk(), 'project');
    editStoredMotion(p, { id: 'walk', addTags: ['gait'], saveAs: 'walk-fast', speed: 1.5 });
    expect(getMotion(p, 'walk-fast').motion.tags).toContain('gait');
    expect(getMotion(p, 'walk').motion.fps).toBe(30);
    editStoredMotion(p, { id: 'walk', newId: 'stroll' });
    expect(hasMotion(p, 'walk')).toBeUndefined();
    expect(hasMotion(p, 'stroll')).toBe('project');
  });

  it('keeps every edit, so it can be undone, redone or reverted to the original', () => {
    const p = project();
    saveMotion(p, walk(), 'project');
    const file = path.join(p.art, 'motions', 'walk.json');
    const original = fs.readFileSync(file, 'utf8');
    expect(() => stepHistory(p, 'walk', 'undo')).toThrow(/Nothing to undo/);
    editStoredMotion(p, { id: 'walk', trim: [2, 20] });
    const trimmed = fs.readFileSync(file, 'utf8');
    editStoredMotion(p, { id: 'walk', loop: 4 });
    editStoredMotion(p, { id: 'walk', tags: ['gait'] });
    // a change to nothing isn't a step
    editStoredMotion(p, { id: 'walk', tags: ['gait'] });
    expect(historySummary(p, 'walk', 'project').steps).toEqual(['trimmed to frames 2–20', expect.stringMatching(/^loops \(seam/), 'tags changed']);
    expect(getMotion(p, 'walk').motion.frames).toBe(15);

    stepHistory(p, 'walk', 'undo');
    expect(getMotion(p, 'walk').motion.tags).not.toContain('gait');
    const r = stepHistory(p, 'walk', 'undo');
    expect(r.notes[0]).toMatch(/^undid: loops/);
    // replaying from the original gives back the file each edit wrote
    expect(fs.readFileSync(file, 'utf8')).toBe(trimmed);
    expect(historySummary(p, 'walk', 'project').undone).toEqual([expect.stringMatching(/^loops/), 'tags changed']);
    stepHistory(p, 'walk', 'redo');
    expect(getMotion(p, 'walk').motion.loop).toBe(true);

    // revert is undone by redo, a step at a time
    expect(stepHistory(p, 'walk', 'revert').notes[0]).toMatch(/2 edits undone/);
    expect(fs.readFileSync(file, 'utf8')).toBe(original);
    expect(historySummary(p, 'walk', 'project')).toEqual({ steps: [], undone: ['trimmed to frames 2–20', expect.stringMatching(/^loops/), 'tags changed'] });
    stepHistory(p, 'walk', 'redo');
    expect(fs.readFileSync(file, 'utf8')).toBe(trimmed);
    // a new edit clears what's left to redo
    editStoredMotion(p, { id: 'walk', mirror: true });
    expect(historySummary(p, 'walk', 'project')).toEqual({ steps: ['trimmed to frames 2–20', 'mirrored'], undone: [] });
    expect(() => stepHistory(p, 'walk', 'redo')).toThrow(/Nothing to redo/);

    // a rename carries the history; saveAs gives the copy one too, and leaves the source's alone
    editStoredMotion(p, { id: 'walk', newId: 'stroll' });
    expect(historySummary(p, 'stroll', 'project').steps).toHaveLength(2);
    expect(fs.existsSync(path.join(p.art, 'motions', '.history', 'walk.json'))).toBe(false);
    editStoredMotion(p, { id: 'stroll', speed: 2, saveAs: 'stroll-fast' });
    expect(historySummary(p, 'stroll-fast', 'project').steps).toHaveLength(3);
    expect(historySummary(p, 'stroll', 'project').steps).toHaveLength(2);
    stepHistory(p, 'stroll-fast', 'revert');
    expect(fs.readFileSync(path.join(p.art, 'motions', 'stroll-fast.json'), 'utf8')).toBe(original.replace('"id":"walk"', '"id":"stroll-fast"'));
    // the history folder isn't a motion
    expect(listMotions(p, { where: 'project' }).map(m => m.id).sort()).toEqual(['stroll', 'stroll-fast']);

    // a file changed some other way (imported again, edited by hand) starts a new history
    saveMotion(p, walk(), 'project');
    expect(readHistory(p, 'walk', 'project')).toBeUndefined();
    fs.writeFileSync(path.join(p.art, 'motions', 'stroll.json'), original.replace('"id":"walk"', '"id":"stroll"'));
    expect(readHistory(p, 'stroll', 'project')).toBeUndefined();
    expect(() => stepHistory(p, 'stroll', 'revert')).toThrow(/Nothing to revert/);
  });

  it("a game's copy of a library motion keeps the library's history", () => {
    const p = project();
    saveMotion(undefined, walk(), 'library');
    editStoredMotion(undefined, { id: 'walk', trim: [0, 10] });
    useMotion(p, 'walk');
    expect(historySummary(p, 'walk', 'project').steps).toEqual(['trimmed to frames 0–10']);
    stepHistory(p, 'walk', 'revert', 'project');
    expect(getMotion(p, 'walk').motion.frames).toBe(walk().frames);
    expect(getMotion(undefined, 'walk').motion.frames).toBe(11);
  });

  it('deletes a motion and its history, and says what was drawn from it', async () => {
    const p = project();
    saveMotion(undefined, walk(), 'library');
    saveMotion(p, walk(), 'project');
    editStoredMotion(p, { id: 'walk', trim: [0, 10] });
    p.createAsset({ id: 'hero', kind: 'character', description: 'a knight', canvas: { width: 64, height: 64 } });
    p.updateAsset('hero', { animations: { walk: { frames: 8, fps: 10, motion: { id: 'walk', pad: 0 } } } });
    // the game's copy first
    expect(deleteMotion(p, 'walk')).toEqual({ where: 'project', notes: [expect.stringMatching(/library's copy is still there/)] });
    expect(fs.existsSync(path.join(p.art, 'motions', '.history', 'walk.json'))).toBe(false);
    expect(hasMotion(p, 'walk')).toBe('library');
    const r = deleteMotion(p, 'walk');
    expect(r.where).toBe('library');
    expect(r.notes.join(' ')).toMatch(/Drawn from it: hero\/walk/);
    expect(hasMotion(p, 'walk')).toBeUndefined();
    expect(() => deleteMotion(p, 'walk')).toThrow(/No motion "walk"/);
    expect(p.provenance().filter(e => e.op === 'motion_delete')).toHaveLength(2);
  });
});

/** A character with rest poses in s, w and n, its stills drawn round them */
async function character(p: Project) {
  createSkeleton(p);
  p.createAsset({ id: 'hero', kind: 'character', description: 'a knight', canvas: { width: 64, height: 64 }, directions: ['s', 'w', 'n', 'e'], mirror: { e: 'w' } });
  const box = { left: 22, top: 8, right: 41, bottom: 60 };
  const rest: Record<string, RestPose> = {};
  for (const d of ['s', 'w', 'n']) {
    const img = blank(64, 64);
    fillRect(img, 27, 8, 10, 12, [230, 190, 150]);
    fillRect(img, 24, 20, 16, 21, [60, 120, 200]);
    fillRect(img, 26, 41, 4, 20, [40, 40, 40]);
    fillRect(img, 34, 41, 4, 20, [40, 40, 40]);
    p.writeFrames('hero', 'raw', 'stand', d, [await encode(img)]);
    rest[d] = { animation: 'stand', size: { width: 64, height: 64 }, joints: fitRest(box, d, 30), source: 'fit' };
  }
  p.updateAsset('hero', { animations: { stand: { frames: 1, fps: 1 } }, rig: { skeleton: 'humanoid', rest } });
  return p;
}

describe('3D motions on characters', () => {
  it('measure a body from the rest poses (body_estimate)', async () => {
    const p = await character(project());
    const body = estimateBodyFromRest(p, 'hero');
    expect(body.source).toBe('rest');
    expect(body.from.sort()).toEqual(['n', 's', 'w']);
    expect(body.hipHeight).toBeGreaterThan(20);
    expect(p.provenance('hero').find(e => e.op === 'body_estimate')?.affectsExport).toBe(false);
  });

  it('draw through animate_from_skeleton { motion }: copied into the game, recorded on the animation, z sent', async () => {
    const p = await character(project());
    saveMotion(undefined, motionFrom2D(humanoid('h'), 'lib-walk', MOTION_TEMPLATES['walk-8']()), 'library');
    const { client, calls } = fakePixelLabSkeleton({ slots: 4 });
    const r = await animateFromSkeleton(p, Providers.of({ pixellab: client }), { assetId: 'hero', motion: 'lib-walk', directions: ['s', 'w'], timeoutSec: 5 });
    expect(r.done).toHaveLength(2);
    expect(hasMotion(p, 'lib-walk')).toBe('project');
    const spec = p.asset('hero').animations['lib-walk'];
    expect(spec).toMatchObject({ action: 'motion:lib-walk', motion: { id: 'lib-walk' }, frames: 8 });
    expect(spec.skeleton).toBeUndefined();
    const sent = calls.find(c => c.url.endsWith('/animate-with-skeleton-v3'))!.body as { keypoints: { z_index: number }[][] };
    expect(sent.keypoints).toHaveLength(8);
    expect(sent.keypoints[0].every(k => Number.isInteger(k.z_index))).toBe(true);
    // the guides and QA find the motion it was drawn from
    const guides = await renderGuides(p, { assetId: 'hero', animation: 'lib-walk', over: 'raw' });
    expect(guides.warnings).toEqual(expect.arrayContaining([expect.stringMatching(/^n: no raw frames/)]));
  });

  it('draw guides of a motion with no asset, on a stand-in figure', async () => {
    const p = project();
    saveMotion(p, motionFrom2D(humanoid('h'), 'wave', MOTION_TEMPLATES.idle()), 'project');
    const r = await renderGuides(p, { animation: 'wave', motion: 'wave', directions: ['s', 'se'] });
    expect(r.sheet).toBeInstanceOf(Buffer);
    expect(r.written).toEqual([]);
  });

  it('bake into cut-outs with a depth track per part', async () => {
    const p = await character(project());
    await normaliseAsset(p, { assetId: 'hero' });
    saveMotion(p, motionFrom2D(humanoid('h'), 'walk3d', MOTION_TEMPLATES['walk-8']()), 'project');
    const build = await buildCutout(p, p.asset('hero'), { animations: ['walk', 'walk3d'], directions: ['w'] });
    const tracks3d = Object.keys(build.rig.animations.walk3d.directions.w);
    expect(tracks3d.some(t => t.endsWith('.depth'))).toBe(true);
    expect(Object.keys(build.rig.animations.walk.directions.w).some(t => t.endsWith('.depth'))).toBe(false);
  });

  it('resolve as one thing to draw from, with contacts at the sprite frames', () => {
    const p = project();
    const m = motionFrom2D(humanoid('h'), 'walk', MOTION_TEMPLATES['walk-8']());
    saveMotion(p, m, 'project');
    const r = resolveMotion(p, undefined, { motion: 'walk' });
    expect(r).toMatchObject({ kind: '3d', frames: 8, mode: 'repeat' });
    expect(spriteContacts(m, 8).length).toBeGreaterThanOrEqual(0);
  });
});

describe('the mannequin', () => {
  it('plays a motion as frames and a video, and stands in a T-pose for Meshy', async () => {
    const m = motionFrom2D(humanoid('h'), 'walk', MOTION_TEMPLATES['walk-8']());
    const { frames, fps } = await mannequinFrames(m, undefined, 'se', { pitch: 30, size: 96 });
    expect(frames.length).toBe(Math.round(0.8 * 12));
    const gif = await encodeVideo(frames, fps, { format: 'gif' });
    expect(gif.mime).toBe('image/gif');
    if (ffmpegPath()) expect((await encodeVideo(frames, fps)).mime).toBe('video/mp4');
    const scene = loadScene(mannequinGlb());
    expect(scene.meshes.length).toBeGreaterThan(15);
    expect(await motionSheet(m, { pitch: 30, count: 3 })).toBeInstanceOf(Buffer);
  });

  it("guides Ludo's transfer motion with a video per direction", async () => {
    const p = await character(project());
    saveMotion(p, motionFrom2D(humanoid('h'), 'swing', MOTION_TEMPLATES.idle()), 'project');
    const { client, calls } = fakeLudo();
    const r = await animateTransferMotion(p, Providers.of({ ludo: client }), { assetId: 'hero', animation: 'swing', motion: 'swing', videoFormat: 'gif', directions: ['s', 'w'], timeoutSec: 5 });
    const posts = calls.filter(c => c.url.endsWith('/assets/sprite/transfer-motion'));
    expect(posts).toHaveLength(2);
    const videos = posts.map(c => (c.body as { video: string }).video);
    expect(videos.every(v => v.startsWith('data:image/gif;base64,'))).toBe(true);
    expect(videos[0]).not.toBe(videos[1]);
    expect(r.warnings.join(' ')).not.toMatch(/untested/);
    expect(p.asset('hero').animations.swing.action).toBe('motion:swing');
    const gen = r.done[0] ?? r.pending[0]?.id;
    expect(fs.readdirSync(p.sourcesDir('hero', gen)).filter(f => f.startsWith('video-'))).toEqual(['video-s.gif', 'video-w.gif']);
  });
});

/** fal's queue, answering Meshy and SAM 3D Body */
function fakeFal(result: (endpoint: string, body: Record<string, unknown>) => unknown, files: Record<string, Uint8Array> = {}) {
  const calls: { method: string; url: string; body?: Record<string, unknown> }[] = [];
  const posted = new Map<string, { endpoint: string; body: Record<string, unknown> }>();
  let n = 0;
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const fetchImpl = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, url, body });
    if (files[url]) return new Response(Buffer.from(files[url]), { status: 200 });
    const u = new URL(url);
    const parts = u.pathname.slice(1).split('/');
    if (method === 'POST') {
      const id = `r${++n}`;
      posted.set(id, { endpoint: u.pathname.slice(1), body });
      return json(200, { request_id: id, status_url: `${u.origin}/${parts.slice(0, 2).join('/')}/requests/${id}/status` });
    }
    const id = parts[3];
    if (parts[4] === 'status') return json(200, { status: 'COMPLETED' });
    const p = posted.get(id)!;
    return json(200, result(p.endpoint, p.body));
  }) as typeof fetch;
  return { client: new FalClient({ apiKey: 'k', fetch: fetchImpl, pollInterval: 1, retryDelays: [] }), calls };
}

describe('paid sources (fake fal)', () => {
  it("imports clips of Meshy's library on the stock mannequin, priced at submit", async () => {
    const p = project();
    // a clip file as Meshy would return it: a glTF of a mixamo-named rig
    const clip = {
      asset: { version: '2.0' },
      scenes: [{ nodes: [0] }],
      nodes: [
        { name: 'mixamorig:Hips', translation: [0, 1, 0], children: [1, 6, 10, 14, 18] },
        { name: 'mixamorig:Spine', translation: [0, 0.1, 0], children: [2] },
        { name: 'mixamorig:Spine1', translation: [0, 0.14, 0], children: [3] },
        { name: 'mixamorig:Spine2', translation: [0, 0.13, 0], children: [4] },
        { name: 'mixamorig:Neck', translation: [0, 0.15, 0], children: [5] },
        { name: 'mixamorig:Head', translation: [0, 0.08, 0] },
        { name: 'mixamorig:LeftArm', translation: [0.15, 0.4, 0], children: [7] },
        { name: 'mixamorig:LeftForeArm', translation: [0.28, 0, 0], children: [8] },
        { name: 'mixamorig:LeftHand', translation: [0.26, 0, 0] },
        { name: 'unused' },
        { name: 'mixamorig:RightArm', translation: [-0.15, 0.4, 0], children: [11] },
        { name: 'mixamorig:RightForeArm', translation: [-0.28, 0, 0], children: [12] },
        { name: 'mixamorig:RightHand', translation: [-0.26, 0, 0] },
        { name: 'unused2' },
        { name: 'mixamorig:LeftUpLeg', translation: [0.09, -0.04, 0], children: [15] },
        { name: 'mixamorig:LeftLeg', translation: [0, -0.43, 0], children: [16] },
        { name: 'mixamorig:LeftFoot', translation: [0, -0.42, 0] },
        { name: 'unused3' },
        { name: 'mixamorig:RightUpLeg', translation: [-0.09, -0.04, 0], children: [19] },
        { name: 'mixamorig:RightLeg', translation: [0, -0.43, 0], children: [20] },
        { name: 'mixamorig:RightFoot', translation: [0, -0.42, 0] },
      ],
      buffers: [{ byteLength: 8, uri: `data:application/octet-stream;base64,${Buffer.from(new Uint8Array(Float32Array.from([0, 1]).buffer)).toString('base64')}` }],
      bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 8 }],
      accessors: [{ bufferView: 0, componentType: 5126, count: 2, type: 'SCALAR', max: [1] }],
      animations: [{ name: 'Armature|mixamo.com', samplers: [], channels: [] }],
    };
    const fileUrl = 'https://v3.fal.media/files/x/animation_42.glb';
    const { client, calls } = fakeFal(() => ({ rig_task_id: 't1', animations: [{ glb: { url: fileUrl, file_name: 'animation_42.glb' } }] }), { [fileUrl]: new TextEncoder().encode(JSON.stringify(clip)) });
    const r = await importMeshy(p, Providers.of({ fal: client }), { actionIds: [42], timeoutSec: 5 });
    expect(r.warnings.filter(w => !/Not in the file|No foot/.test(w))).toEqual([]);
    const post = calls.find(c => c.method === 'POST')!;
    expect(post.url).toBe('https://queue.fal.run/fal-ai/meshy/rigging/multi-animation');
    expect(post.body).toMatchObject({ animation_action_ids: [42], skeleton_template: 'mixamo' });
    expect(String(post.body!.model_url)).toMatch(/^data:model\/gltf-binary;base64,/);
    expect(getMotion(undefined, 'meshy-42').motion.source).toMatchObject({ kind: 'meshy', actionId: 42 });
    expect(p.db().ledger({}).map(l => l.usd)).toEqual([0.32]);
    expect(p.asset('mannequin').kind).toBe('reference');
  });

  it("measures a body with SAM 3D Body's keypoints, at the rest poses' size", async () => {
    const p = await character(project());
    const names = ['nose', 'left_shoulder', 'right_shoulder', 'left_elbow', 'right_elbow', 'left_wrist', 'right_wrist', 'left_hip', 'right_hip', 'left_knee', 'right_knee', 'left_ankle', 'right_ankle', 'neck'];
    const pts: Record<string, number[]> = {
      nose: [0, 1.65, 0.1], neck: [0, 1.5, 0],
      left_shoulder: [0.2, 1.45, 0], right_shoulder: [-0.2, 1.45, 0], left_elbow: [0.22, 1.15, 0], right_elbow: [-0.22, 1.15, 0],
      left_wrist: [0.23, 0.9, 0], right_wrist: [-0.23, 0.9, 0], left_hip: [0.1, 0.92, 0], right_hip: [-0.1, 0.92, 0],
      left_knee: [0.1, 0.5, 0], right_knee: [-0.1, 0.5, 0], left_ankle: [0.1, 0.08, 0], right_ankle: [-0.1, 0.08, 0],
    };
    const { client, calls } = fakeFal(() => ({ metadata: { keypoint_names: names, people: [{ keypoints_3d: names.map(n => pts[n]), keypoints_2d: [] }] } }));
    const r = await estimateBodySam3d(p, Providers.of({ fal: client }), { assetId: 'hero', timeoutSec: 5 });
    expect(r.done).toHaveLength(1);
    expect(calls[0].url).toBe('https://queue.fal.run/fal-ai/sam-3/3d-body');
    const body = p.asset('hero').rig!.body!;
    expect(body.source).toBe('sam3d');
    // the shoulders are 0.4 wide against legs of 0.84: in px at the rest poses' hip height
    const thigh = -body.offsets.leftLowerLeg[1];
    const shoulders = (body.offsets.leftUpperArm[0] + body.offsets.leftShoulder[0]) * 2;
    expect(shoulders / thigh).toBeCloseTo(0.4 / 0.42, 1);
    expect(p.db().ledger({}).map(l => l.usd)).toEqual([0.02]);
    const direct = bodyFromKeypoints(names, names.map(n => pts[n]), 100);
    expect(direct.hipHeight).toBe(100);
  });
});

describe('the schema', () => {
  it('refuses a motion whose tracks are the wrong length', () => {
    expect(() => Motion.parse({ id: 'x', fps: 30, frames: 2, root: { translation: [[0, 1, 0]] }, rotations: {} })).toThrow(/root.translation has 1 frames/);
  });
});

describe('the Motions page API', () => {
  it('lists, uploads, edits and previews motions on a character', async () => {
    const { startWebServer } = await import('../src/web/server.js');
    const p = await character(project());
    const web = await startWebServer(p, new Providers(), { port: 0 });
    try {
      const call = async (url: string, body?: unknown) => {
        const res = await fetch(`${web.url}/api/${url}`, body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        return { status: res.status, body: await res.json() };
      };
      const up = await call('motions/import', { name: 'bend.bvh', data: `data:text/plain;base64,${Buffer.from(bvh()).toString('base64')}`, into: 'project', id: 'bend' });
      expect(up.status).toBe(200);
      expect(up.body.motion).toMatchObject({ id: 'bend', where: 'project' });
      const list = await call('motions');
      expect(list.body.motions.map((m: { id: string }) => m.id)).toContain('bend');
      expect(list.body.characters).toEqual([{ id: 'hero', directions: ['s', 'w', 'n'], body: false }]);
      const one = await call('motions/bend');
      expect(one.body.motion.frames).toBe(31);
      const edited = await call('motions/bend/edit', { trim: [0, 15], where: 'project' });
      expect(edited.body.motion.frames).toBe(16);
      expect(edited.body.history).toEqual({ steps: ['trimmed to frames 0–15'], undone: [] });
      expect((await call('motions/bend')).body.history.steps).toHaveLength(1);
      const reverted = await call('motions/bend/history', { action: 'revert' });
      expect(reverted.body.motion.frames).toBe(31);
      expect(reverted.body.history).toEqual({ steps: [], undone: ['trimmed to frames 0–15'] });
      expect((await call('motions/bend/history', { action: 'undo' })).status).toBe(400);
      expect((await call('motions/bend/history', { action: 'redo' })).body.motion.frames).toBe(16);
      // importing over it: a conflict the page can resolve, then a replacement with a new history
      const again = { name: 'bend.bvh', data: `data:text/plain;base64,${Buffer.from(bvh()).toString('base64')}`, into: 'project', id: 'bend' };
      const clash = await call('motions/import', again);
      expect(clash.status).toBe(409);
      expect(clash.body.exists).toEqual({ id: 'bend', where: 'project', free: 'bend-2' });
      expect((await call('motions/import', { ...again, overwrite: true })).status).toBe(200);
      expect((await call('motions/bend')).body).toMatchObject({ motion: { frames: 31 }, history: { steps: [], undone: [] } });
      expect((await call('motions/import', { ...again, id: 'bend-2' })).status).toBe(200);
      const del = async (id: string, body: unknown) => {
        const res = await fetch(`${web.url}/api/motions/${id}`, { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        return { status: res.status, body: await res.json() };
      };
      expect(await del('bend-2', { where: 'project' })).toEqual({ status: 200, body: { where: 'project', notes: [] } });
      expect((await del('bend-2', {})).status).toBe(400);
      expect((await call('motions')).body.motions.map((m: { id: string }) => m.id)).not.toContain('bend-2');
      const preview = await call('motions/bend/preview', { assetId: 'hero', direction: 'w', frames: 4 });
      expect(preview.status).toBe(200);
      expect(preview.body.frames).toHaveLength(4);
      expect(preview.body.still).toMatch(/^\/files\/assets\/hero\/raw\/stand\/w\/0001\.png/);
      expect((await call('motions/import', { name: 'x.txt', data: 'data:text/plain;base64,eA==' })).status).toBe(400);
      expect((await call('motions/bend/preview', { assetId: 'hero', direction: 'se' })).status).toBe(400);
      // the joints page offers 3D motions next to the skeleton's
      const rig = await call('assets/hero/rig');
      expect(rig.body.motions).toContain('bend');
    } finally {
      await web.close();
    }
  });
});
