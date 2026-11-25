// Rig fixtures shared by the tests: the mannequin as a GLB (rigged or not), a walk motion, and a
// character with a model and a rigged model.
import fs from 'node:fs';
import path from 'node:path';
import type { Project } from '../src/core/project.js';
import { MOTION_TEMPLATES, humanoid } from '../src/core/skeleton.js';
import { motionFrom2D } from '../src/core/motions.js';
import { Motion } from '../src/core/schema.js';
import { BONES, BONE_NAMES, defaultBody, fk, mannequinMeshes } from '../web/render/humanoid.js';
import { writeGlb } from '../web/render/gltf.js';
import { rotY, rotate } from '../web/render/quat.js';

const MIXAMO: Record<string, string> = {
  hips: 'Hips', spine: 'Spine', chest: 'Spine1', upperChest: 'Spine2', neck: 'Neck', head: 'Head',
  leftShoulder: 'LeftShoulder', leftUpperArm: 'LeftArm', leftLowerArm: 'LeftForeArm', leftHand: 'LeftHand',
  rightShoulder: 'RightShoulder', rightUpperArm: 'RightArm', rightLowerArm: 'RightForeArm', rightHand: 'RightHand',
  leftUpperLeg: 'LeftUpLeg', leftLowerLeg: 'LeftLeg', leftFoot: 'LeftFoot', leftToes: 'LeftToeBase',
  rightUpperLeg: 'RightUpLeg', rightLowerLeg: 'RightLeg', rightFoot: 'RightFoot', rightToes: 'RightToeBase',
};

const turnY = (v: ArrayLike<number>, deg: number) => rotate(rotY(deg), [v[0], v[1], v[2]]);

/** The mannequin, optionally turned about Y (as a rigger may hand it back) or squashed front to back */
export function mannequin(opts: { turn?: number; depth?: number; rigged?: boolean } = {}): Buffer {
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
export function walk(opts: { cycles?: number; drift?: number; duplicate?: boolean } = {}): Motion {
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


/** A character with a still in s, w and n, a model, and a rig turned 90° from it */
export function character(p: Project, opts: { rigTurn?: number } = {}) {
  p.createAsset({ id: 'kid', kind: 'character', description: 'a kid', canvas: { width: 96, height: 96 }, pivot: { x: 48, y: 84 }, baselineY: 84, directions: '8' });
  const dir = path.join(p.assetDir('kid'), 'models');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'base.glb'), mannequin());
  fs.writeFileSync(path.join(dir, 'rig.glb'), mannequin({ rigged: true, turn: opts.rigTurn ?? 0 }));
  p.updateAsset('kid', { model: { file: 'models/base.glb', source: 'test', rig: { file: 'models/rig.glb', source: 'test', type: 'humanoid', humanoid: true } } });
}

