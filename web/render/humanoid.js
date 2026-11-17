/**
 * The humanoid motions move (SPEC §6.8, Phase 8): VRM 1.0 humanoid bones in
 * VRM's normalised space, where every bone's rotation is identity in a T-pose
 * facing +Z with +Y up and the character's left on +X. A motion is local
 * rotations per bone; a body is where each bone starts relative to its parent
 * in that T-pose. Forward kinematics, PixelLab's keypoints and a mannequin to
 * render are here, shared by Node and the browser.
 */

import { IDENTITY, add3, len3, mul, norm3, rotZ, rotate, scale3, sub3 } from './quat.js';

/** [bone, parent], parents first */
export const BONES = [
  ['hips', null],
  ['spine', 'hips'],
  ['chest', 'spine'],
  ['upperChest', 'chest'],
  ['neck', 'upperChest'],
  ['head', 'neck'],
  ['leftShoulder', 'upperChest'],
  ['leftUpperArm', 'leftShoulder'],
  ['leftLowerArm', 'leftUpperArm'],
  ['leftHand', 'leftLowerArm'],
  ['rightShoulder', 'upperChest'],
  ['rightUpperArm', 'rightShoulder'],
  ['rightLowerArm', 'rightUpperArm'],
  ['rightHand', 'rightLowerArm'],
  ['leftUpperLeg', 'hips'],
  ['leftLowerLeg', 'leftUpperLeg'],
  ['leftFoot', 'leftLowerLeg'],
  ['leftToes', 'leftFoot'],
  ['rightUpperLeg', 'hips'],
  ['rightLowerLeg', 'rightUpperLeg'],
  ['rightFoot', 'rightLowerLeg'],
  ['rightToes', 'rightFoot'],
];
export const BONE_NAMES = BONES.map(b => b[0]);
export const PARENT = Object.fromEntries(BONES);
/** VRM 1.0's required bones (chest, upperChest, neck, shoulders and toes are optional) */
export const REQUIRED = ['hips', 'spine', 'head', 'leftUpperArm', 'leftLowerArm', 'leftHand', 'rightUpperArm', 'rightLowerArm', 'rightHand', 'leftUpperLeg', 'leftLowerLeg', 'leftFoot', 'rightUpperLeg', 'rightLowerLeg', 'rightFoot'];

/** Left ↔ right */
export function mirrorName(bone) {
  return bone.startsWith('left') ? `right${bone.slice(4)}` : bone.startsWith('right') ? `left${bone.slice(5)}` : bone;
}

/**
 * A typical body in hip heights: the hips 1 above the ground, about 1.8 tall.
 * `offsets` are each bone's start relative to its parent's, in the T-pose;
 * `tips` where end bones end, relative to their start.
 */
export function defaultBody(hipHeight = 1) {
  const o = {
    hips: [0, 1, 0],
    spine: [0, 0.08, 0],
    chest: [0, 0.14, 0],
    upperChest: [0, 0.13, 0],
    neck: [0, 0.16, 0],
    head: [0, 0.08, 0],
    leftShoulder: [0.03, 0.11, 0],
    leftUpperArm: [0.13, 0, 0],
    leftLowerArm: [0.3, 0, 0],
    leftHand: [0.27, 0, 0],
    leftUpperLeg: [0.1, -0.04, 0],
    leftLowerLeg: [0, -0.45, 0],
    leftFoot: [0, -0.44, 0],
    leftToes: [0, -0.06, 0.13],
  };
  for (const b of Object.keys(o)) if (b.startsWith('left')) o[mirrorName(b)] = [-o[b][0], o[b][1], o[b][2]];
  const tips = { head: [0, 0.22, 0], leftHand: [0.1, 0, 0], rightHand: [-0.1, 0, 0], leftToes: [0, 0, 0.06], rightToes: [0, 0, 0.06] };
  const s = v => scale3(v, hipHeight);
  return {
    offsets: Object.fromEntries(Object.entries(o).map(([k, v]) => [k, s(v)])),
    tips: Object.fromEntries(Object.entries(tips).map(([k, v]) => [k, s(v)])),
  };
}

/** Standing, arms down: what a drawn rest pose looks like, and what a motion's moves are measured from */
export const STAND = {
  leftUpperArm: rotZ(-84),
  rightUpperArm: rotZ(84),
};

/**
 * Every bone's start and world rotation for local rotations (missing bones
 * are identity) and a hips position (default: the body's).
 */
export function fk(body, rotations = {}, hips) {
  const pos = {};
  const rot = {};
  for (const [bone, parent] of BONES) {
    const local = rotations[bone] ?? IDENTITY;
    if (!parent) {
      pos[bone] = hips ?? body.offsets.hips;
      rot[bone] = local;
      continue;
    }
    pos[bone] = add3(pos[parent], rotate(rot[parent], body.offsets[bone]));
    rot[bone] = mul(rot[parent], local);
  }
  return { pos, rot };
}

/** Where an end bone ends, or a bone's child starts */
export function boneEnd(body, f, bone) {
  if (body.tips[bone]) return add3(f.pos[bone], rotate(f.rot[bone], body.tips[bone]));
  const child = BONES.find(([, p]) => p === bone)?.[0];
  return child ? f.pos[child] : f.pos[bone];
}

/**
 * PixelLab's 18 keypoints in 3D. Eyes, ears and nose follow the head's own
 * orientation (Phase 3 had to guess them).
 */
export function keypoints3d(body, f) {
  const L = len3(body.tips.head);
  const head = (x, y, z) => add3(f.pos.head, rotate(f.rot.head, [x * L, y * L, z * L]));
  const side = (s, name) => ({
    [`${name} SHOULDER`]: f.pos[`${s}UpperArm`],
    [`${name} ELBOW`]: f.pos[`${s}LowerArm`],
    [`${name} ARM`]: f.pos[`${s}Hand`],
    [`${name} HIP`]: f.pos[`${s}UpperLeg`],
    [`${name} KNEE`]: f.pos[`${s}LowerLeg`],
    [`${name} LEG`]: f.pos[`${s}Foot`],
  });
  return {
    NOSE: head(0, 0.35, 0.5),
    NECK: f.pos.neck,
    'LEFT EYE': head(0.18, 0.5, 0.42),
    'RIGHT EYE': head(-0.18, 0.5, 0.42),
    'LEFT EAR': head(0.42, 0.45, 0),
    'RIGHT EAR': head(-0.42, 0.45, 0),
    ...side('left', 'LEFT'),
    ...side('right', 'RIGHT'),
  };
}

// -----------------------------------------------------------------------------
// A mannequin to look at, or to render as a video for a provider
// -----------------------------------------------------------------------------

const COLOURS = {
  torso: [0.62, 0.62, 0.6, 1],
  head: [0.86, 0.8, 0.72, 1],
  left: [0.35, 0.55, 0.85, 1],
  right: [0.9, 0.55, 0.3, 1],
};

/** A box from a to b, `w` wide along `side` and `d` deep, with flat normals */
function segment(a, b, w, d, side) {
  const axis = norm3(sub3(b, a));
  // side made square to the axis, then depth square to both
  let s = sub3(side, scale3(axis, side[0] * axis[0] + side[1] * axis[1] + side[2] * axis[2]));
  if (len3(s) < 1e-6) s = Math.abs(axis[0]) < 0.9 ? [1, 0, 0] : [0, 0, 1];
  s = norm3(s);
  const t = norm3([axis[1] * s[2] - axis[2] * s[1], axis[2] * s[0] - axis[0] * s[2], axis[0] * s[1] - axis[1] * s[0]]);
  const corner = (end, i, j) => add3(add3(end, scale3(s, (i ? 1 : -1) * w / 2)), scale3(t, (j ? 1 : -1) * d / 2));
  const c = [corner(a, 0, 0), corner(a, 1, 0), corner(a, 1, 1), corner(a, 0, 1), corner(b, 0, 0), corner(b, 1, 0), corner(b, 1, 1), corner(b, 0, 1)];
  const faces = [
    [[0, 1, 2, 3], scale3(axis, -1)],
    [[4, 7, 6, 5], axis],
    [[0, 4, 5, 1], scale3(t, -1)],
    [[1, 5, 6, 2], s],
    [[2, 6, 7, 3], t],
    [[3, 7, 4, 0], scale3(s, -1)],
  ];
  const positions = [];
  const normals = [];
  const indices = [];
  for (const [quad, n] of faces) {
    const base = positions.length / 3;
    for (const k of quad) {
      positions.push(...c[k]);
      normals.push(...n);
    }
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  return { positions, normals, indices };
}

/**
 * Meshes of a posed mannequin (one per bone, named after it, so `parts`
 * passes and cut-outs can tell them apart), in the body's units.
 */
export function mannequinMeshes(body, f) {
  const H = body.offsets.hips[1] || 1;
  const parts = [];
  const add = (name, a, b, w, d, colour, sideBone) => {
    const side = rotate(f.rot[sideBone ?? name], [1, 0, 0]);
    const g = segment(a, b, w * H, d * H, side);
    parts.push({
      name,
      positions: Float32Array.from(g.positions),
      normals: Float32Array.from(g.normals),
      uvs: null,
      colors: null,
      indices: Uint32Array.from(g.indices),
      material: { color: colour, texture: null, texCoord: 0, alphaMode: 'OPAQUE', alphaCutoff: 0.5, doubleSided: true, extras: { part: BONE_NAMES.indexOf(name) } },
    });
  };
  const end = bone => boneEnd(body, f, bone);
  add('hips', f.pos.leftUpperLeg, f.pos.rightUpperLeg, 0.16, 0.18, COLOURS.torso, 'hips');
  add('spine', f.pos.hips, f.pos.chest, 0.26, 0.16, COLOURS.torso);
  add('chest', f.pos.chest, f.pos.neck, 0.32, 0.2, COLOURS.torso);
  add('neck', f.pos.neck, f.pos.head, 0.07, 0.07, COLOURS.head);
  add('head', f.pos.head, end('head'), 0.17, 0.2, COLOURS.head);
  for (const [s, colour] of [['left', COLOURS.left], ['right', COLOURS.right]]) {
    add(`${s}UpperArm`, f.pos[`${s}UpperArm`], f.pos[`${s}LowerArm`], 0.08, 0.08, colour);
    add(`${s}LowerArm`, f.pos[`${s}LowerArm`], f.pos[`${s}Hand`], 0.07, 0.07, colour);
    add(`${s}Hand`, f.pos[`${s}Hand`], end(`${s}Hand`), 0.07, 0.03, colour);
    add(`${s}UpperLeg`, f.pos[`${s}UpperLeg`], f.pos[`${s}LowerLeg`], 0.12, 0.12, colour);
    add(`${s}LowerLeg`, f.pos[`${s}LowerLeg`], f.pos[`${s}Foot`], 0.09, 0.09, colour);
    add(`${s}Foot`, f.pos[`${s}Foot`], f.pos[`${s}Toes`], 0.08, 0.06, colour);
  }
  return parts;
}
