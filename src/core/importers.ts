import { unzipSync } from 'fflate';
import { IDENTITY, add3, fromMatrix3, fromRotationVector, mul, rotX, rotate, slerp, type Quat, type V3 } from '../../web/render/quat.js';
import { parseGlb, readAccessor, type Gltf } from '../../web/render/gltf.js';
import { defaultBody } from '../../web/render/humanoid.js';
import type { SourceClip } from './retarget.js';

/**
 * Motion files into SourceClips (SPEC §12 Phase 8 step 2), for retarget():
 * glTF, GLB and VRMA read directly; FBX through three.js's FBXLoader, run in
 * Node; SMPL and SMPL-H parameters (AMASS's .npz, HY-Motion's output). BVH is
 * in retarget.ts.
 */

export const DEFAULT_FPS = 30;

// -----------------------------------------------------------------------------
// glTF, GLB, VRMA
// -----------------------------------------------------------------------------

/** A node's matrix as translation, rotation and uniform scale */
function decompose(m: number[]): { t: V3; q: Quat; s: number } {
  const col = (i: number) => [m[i * 4], m[i * 4 + 1], m[i * 4 + 2]];
  const sx = Math.hypot(...col(0));
  const sy = Math.hypot(...col(1));
  const sz = Math.hypot(...col(2));
  const r = [0, 1, 2].map(row => [m[row] / sx, m[4 + row] / sy, m[8 + row] / sz]);
  return { t: [m[12], m[13], m[14]], q: fromMatrix3(r), s: (sx + sy + sz) / 3 };
}

export type ClipInfo = { name: string; seconds: number };

/** The animations in a glTF, to choose from */
export function gltfClips(gltf: Gltf): ClipInfo[] {
  return (gltf.json.animations ?? []).map((a: { name?: string; samplers: { input: number }[] }, i: number) => ({
    name: a.name ?? `clip-${i + 1}`,
    seconds: Math.max(0, ...a.samplers.map(s => readAccessor(gltf, s.input).max?.[0] ?? Math.max(...readAccessor(gltf, s.input).data))),
  }));
}

/** One animation of a glTF, sampled at fps; a VRMA's humanoid map comes with it */
export function readGltfClip(input: Uint8Array | string, opts: { clip?: string | number; fps?: number } = {}): SourceClip & { clips: ClipInfo[] } {
  const gltf: Gltf = typeof input === 'string' ? { json: JSON.parse(input), bin: null } : input[0] === 0x7b ? { json: JSON.parse(new TextDecoder().decode(input)), bin: null } : parseGlb(input);
  const { json } = gltf;
  const clips = gltfClips(gltf);
  if (!clips.length) throw new Error('The file has no animations.');
  const which = opts.clip === undefined ? 0 : typeof opts.clip === 'number' ? opts.clip : clips.findIndex(c => c.name === opts.clip);
  const anim = json.animations?.[which];
  if (!anim) throw new Error(`No animation "${opts.clip}". It has: ${clips.map(c => c.name).join(', ')}.`);

  // nodes, parents first, from the scene's roots
  const nodes = json.nodes ?? [];
  const parentOf = new Map<number, number>();
  nodes.forEach((n: { children?: number[] }, i: number) => n.children?.forEach(c => parentOf.set(c, i)));
  const roots = json.scenes?.[json.scene ?? 0]?.nodes ?? nodes.map((_: unknown, i: number) => i).filter((i: number) => !parentOf.has(i));
  const order: number[] = [];
  const visit = (i: number) => {
    order.push(i);
    for (const c of nodes[i].children ?? []) visit(c);
  };
  roots.forEach(visit);
  const indexOf = new Map(order.map((n, i) => [n, i]));
  const bones = order.map(n => {
    const node = nodes[n];
    const rest = node.matrix ? decompose(node.matrix) : { t: (node.translation ?? [0, 0, 0]) as V3, q: (node.rotation ?? [0, 0, 0, 1]) as Quat, s: node.scale ? (node.scale[0] + node.scale[1] + node.scale[2]) / 3 : 1 };
    const p = parentOf.get(n);
    return { name: node.name ?? `node-${n}`, parent: p === undefined ? -1 : indexOf.get(p) ?? -1, ...rest };
  });

  const fps = opts.fps ?? DEFAULT_FPS;
  const seconds = clips[which].seconds;
  const frames = Math.max(1, Math.round(seconds * fps) + 1);
  const rot: (Quat[] | undefined)[] = bones.map(() => undefined);
  const pos: (V3[] | undefined)[] = bones.map(() => undefined);
  for (const ch of anim.channels as { sampler: number; target: { node?: number; path: string } }[]) {
    if (ch.target.node === undefined || (ch.target.path !== 'rotation' && ch.target.path !== 'translation')) continue;
    const bone = indexOf.get(ch.target.node);
    if (bone === undefined) continue;
    const sampler = anim.samplers[ch.sampler];
    const times = readAccessor(gltf, sampler.input).data;
    const out = readAccessor(gltf, sampler.output);
    const size = out.size;
    const cubic = sampler.interpolation === 'CUBICSPLINE';
    const value = (k: number) => Array.from(out.data.subarray((cubic ? k * 3 + 1 : k) * size, (cubic ? k * 3 + 1 : k) * size + size));
    const step = sampler.interpolation === 'STEP';
    const list: number[][] = [];
    for (let f = 0; f < frames; f++) {
      const t = f / fps;
      let k = 0;
      while (k < times.length - 1 && times[k + 1] <= t) k++;
      if (k >= times.length - 1 || t <= times[0] || step) {
        list.push(value(t <= times[0] ? 0 : k));
        continue;
      }
      const u = (t - times[k]) / (times[k + 1] - times[k]);
      const a = value(k);
      const b = value(k + 1);
      list.push(ch.target.path === 'rotation' ? slerp(a, b, u) : a.map((v, c) => v + (b[c] - v) * u));
    }
    if (ch.target.path === 'rotation') rot[bone] = list;
    else pos[bone] = list as V3[];
  }

  // VRM Animation names its humanoid bones
  const human = json.extensions?.VRMC_vrm_animation?.humanoid?.humanBones as Record<string, { node: number }> | undefined;
  const humanoid = human ? Object.fromEntries(Object.entries(human).flatMap(([b, v]) => (indexOf.has(v.node) ? [[b, indexOf.get(v.node)!]] : []))) : undefined;
  return { bones, fps, frames, rot, pos, name: anim.name ?? clips[which].name, humanoid, clips };
}

// -----------------------------------------------------------------------------
// FBX (three.js's FBXLoader, in Node)
// -----------------------------------------------------------------------------

/**
 * An FBX's animation. Textures are never loaded: three.js would reach for the
 * DOM, and motions don't need them. Bones are every object in the file,
 * parents first, at the pose it opens in (Mixamo's is its T-pose).
 */
export async function readFbxClip(bytes: Uint8Array, opts: { clip?: string | number; fps?: number } = {}): Promise<SourceClip & { clips: ClipInfo[] }> {
  const THREE = await import('three');
  const { FBXLoader } = await import('three/examples/jsm/loaders/FBXLoader.js');
  const load = THREE.TextureLoader.prototype.load;
  THREE.TextureLoader.prototype.load = function () {
    return new THREE.Texture();
  };
  let group: import('three').Group;
  try {
    const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    group = new FBXLoader().parse(buffer, '');
  } finally {
    THREE.TextureLoader.prototype.load = load;
  }
  const clips = (group.animations ?? []).map(a => ({ name: a.name, seconds: a.duration }));
  if (!clips.length) throw new Error('The FBX has no animation.');
  const which = opts.clip === undefined ? 0 : typeof opts.clip === 'number' ? opts.clip : clips.findIndex(c => c.name === opts.clip);
  const clip = group.animations[which];
  if (!clip) throw new Error(`No animation "${opts.clip}". It has: ${clips.map(c => c.name).join(', ')}.`);

  const objects: import('three').Object3D[] = [];
  group.traverse(o => {
    if (o !== group) objects.push(o);
  });
  const index = new Map(objects.map((o, i) => [o, i]));
  const bones = objects.map(o => ({
    name: o.name || `node-${index.get(o)}`,
    parent: o.parent && o.parent !== group ? index.get(o.parent) ?? -1 : -1,
    t: [o.position.x, o.position.y, o.position.z] as V3,
    q: [o.quaternion.x, o.quaternion.y, o.quaternion.z, o.quaternion.w] as Quat,
    s: (o.scale.x + o.scale.y + o.scale.z) / 3,
  }));
  const fps = opts.fps ?? DEFAULT_FPS;
  const frames = Math.max(1, Math.round(clip.duration * fps) + 1);
  const rot: (Quat[] | undefined)[] = bones.map(() => undefined);
  const pos: (V3[] | undefined)[] = bones.map(() => undefined);
  const byName = new Map<string, number>();
  objects.forEach((o, i) => {
    if (o.name && !byName.has(o.name)) byName.set(o.name, i);
  });
  for (const track of clip.tracks) {
    const { nodeName, propertyName } = THREE.PropertyBinding.parseTrackName(track.name);
    const bone = byName.get(nodeName);
    if (bone === undefined || (propertyName !== 'quaternion' && propertyName !== 'position')) continue;
    // three.js has it on every track, though its types leave it out
    const interp = (track as unknown as { createInterpolant(): { evaluate(t: number): ArrayLike<number> } }).createInterpolant();
    const list: number[][] = [];
    for (let f = 0; f < frames; f++) list.push(Array.from(interp.evaluate(f / fps) as ArrayLike<number>));
    // a track with no keys (seen on a toe) evaluates to nothing usable: keep the rest pose
    const size = propertyName === 'quaternion' ? 4 : 3;
    if (list.some(v => v.length !== size || v.some(x => !Number.isFinite(x)))) continue;
    if (propertyName === 'quaternion') rot[bone] = list;
    else pos[bone] = list as V3[];
  }
  return { bones, fps, frames, rot, pos, name: clip.name, clips };
}

// -----------------------------------------------------------------------------
// SMPL and SMPL-H
// -----------------------------------------------------------------------------

/** SMPL's first 22 joints (the body; SMPL-H adds hands after them) */
export const SMPL_JOINTS = [
  'pelvis', 'left_hip', 'right_hip', 'spine1', 'left_knee', 'right_knee', 'spine2', 'left_ankle', 'right_ankle', 'spine3', 'left_foot',
  'right_foot', 'neck', 'left_collar', 'right_collar', 'head', 'left_shoulder', 'right_shoulder', 'left_elbow', 'right_elbow', 'left_wrist', 'right_wrist',
];
const SMPL_PARENTS = [-1, 0, 0, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 9, 9, 12, 13, 14, 16, 17, 18, 19];
/** SMPL's joint → the VRM bone at the same place in the typical body */
const SMPL_AS_VRM = ['hips', 'leftUpperLeg', 'rightUpperLeg', 'spine', 'leftLowerLeg', 'rightLowerLeg', 'chest', 'leftFoot', 'rightFoot', 'upperChest', 'leftToes', 'rightToes', 'neck', 'leftShoulder', 'rightShoulder', 'head', 'leftUpperArm', 'rightUpperArm', 'leftLowerArm', 'rightLowerArm', 'leftHand', 'rightHand'];
/** The hips' height of SMPL's neutral body, metres (about) */
export const SMPL_HIP_HEIGHT = 0.93;

/** A .npy array: little-endian float32 or float64, C order */
export function parseNpy(bytes: Uint8Array): { shape: number[]; data: Float64Array } {
  if (bytes[0] !== 0x93 || String.fromCharCode(...bytes.subarray(1, 6)) !== 'NUMPY') throw new Error('Not a .npy array');
  const major = bytes[6];
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const headerLen = major >= 2 ? dv.getUint32(8, true) : dv.getUint16(8, true);
  const start = major >= 2 ? 12 : 10;
  const header = new TextDecoder().decode(bytes.subarray(start, start + headerLen));
  const descr = /'descr':\s*'([^']+)'/.exec(header)?.[1];
  const shape = (/'shape':\s*\(([^)]*)\)/.exec(header)?.[1] ?? '').split(',').map(s => s.trim()).filter(Boolean).map(Number);
  if (/'fortran_order':\s*True/.test(header)) throw new Error('.npy in Fortran order isn\'t supported');
  const body = start + headerLen;
  const count = shape.reduce((a, b) => a * b, 1);
  const data = new Float64Array(count);
  const size = descr === '<f4' ? 4 : descr === '<f8' ? 8 : 0;
  if (!size) throw new Error(`.npy of type ${descr} isn't supported (float32 or float64 only)`);
  for (let i = 0; i < count; i++) data[i] = size === 4 ? dv.getFloat32(body + i * 4, true) : dv.getFloat64(body + i * 8, true);
  return { shape, data };
}

export type SmplParams = { poses: Float64Array; posesPerFrame: number; trans: Float64Array; frames: number; fps: number };

/** AMASS-style parameters from an .npz (poses, trans, mocap_framerate) or a JSON of the same */
export function readSmplParams(bytes: Uint8Array): SmplParams {
  let arrays: Record<string, { shape: number[]; data: Float64Array }> = {};
  let fps: number | undefined;
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) {
    const files = unzipSync(bytes);
    for (const [name, data] of Object.entries(files)) {
      const key = name.replace(/\.npy$/, '');
      try {
        arrays[key] = parseNpy(data);
      } catch {
        // strings and objects (gender, model type) aren't needed
      }
    }
  } else {
    const json = JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>;
    const flat = (v: unknown): { shape: number[]; data: Float64Array } => {
      const rows = v as number[][];
      return { shape: [rows.length, rows[0]?.length ?? 0], data: Float64Array.from(rows.flat()) };
    };
    arrays = { poses: flat(json.poses), trans: flat(json.trans) };
    fps = Number(json.fps ?? json.mocap_framerate) || undefined;
  }
  const poses = arrays.poses ?? arrays.pose_body;
  if (!poses) throw new Error('No poses in the file (AMASS layout: poses, trans, mocap_framerate)');
  const frames = poses.shape[0];
  const rate = arrays.mocap_framerate ?? arrays.mocap_frame_rate ?? arrays.fps;
  return {
    poses: poses.data,
    posesPerFrame: poses.shape[1],
    trans: arrays.trans?.data ?? new Float64Array(frames * 3),
    frames,
    fps: fps ?? (rate ? rate.data[0] : 30),
  };
}

/**
 * SMPL parameters as a SourceClip. SMPL's rest pose is a T-pose with every
 * joint's frame aligned to the world, so its local rotations are already
 * VRM's normalised ones; its skeleton is the typical body's, at SMPL's size.
 * `up: 'auto'` stands a clip captured z-up (AMASS) the right way up.
 */
export function smplClip(p: SmplParams, opts: { up?: 'y' | 'z' | 'auto' } = {}): SourceClip {
  const body = defaultBody(SMPL_HIP_HEIGHT);
  const world: Record<string, V3> = {};
  const offsets = SMPL_AS_VRM.map((vrm, i) => {
    const parent = SMPL_PARENTS[i];
    world[vrm] = parent < 0 ? body.offsets.hips : add3(world[SMPL_AS_VRM[parent]], body.offsets[vrm]);
    return parent < 0 ? body.offsets.hips : body.offsets[vrm];
  });
  const rootAt = (f: number) => fromRotationVector([p.poses[f * p.posesPerFrame], p.poses[f * p.posesPerFrame + 1], p.poses[f * p.posesPerFrame + 2]]);
  const upNow = rotate(rootAt(0), [0, 1, 0]);
  const zUp = opts.up === 'z' || (opts.up !== 'y' && Math.abs(upNow[2]) > Math.abs(upNow[1]) && upNow[2] > 0);
  const fix: Quat = zUp ? rotX(-90) : IDENTITY;
  const rot: Quat[][] = SMPL_JOINTS.map(() => []);
  const pos: (V3[] | undefined)[] = SMPL_JOINTS.map(() => undefined);
  pos[0] = [];
  for (let f = 0; f < p.frames; f++) {
    for (let j = 0; j < SMPL_JOINTS.length; j++) {
      const k = f * p.posesPerFrame + j * 3;
      const q = fromRotationVector([p.poses[k], p.poses[k + 1], p.poses[k + 2]]);
      rot[j].push(j === 0 ? mul(fix, q) : q);
    }
    const t = rotate(fix, [p.trans[f * 3], p.trans[f * 3 + 1], p.trans[f * 3 + 2]]);
    // trans moves the body; the pelvis stands at its rest height above it
    pos[0]!.push(add3(t, [0, SMPL_HIP_HEIGHT, 0]));
  }
  return {
    bones: SMPL_JOINTS.map((name, i) => ({ name, parent: SMPL_PARENTS[i], t: offsets[i] as V3, q: IDENTITY, s: 1 })),
    fps: p.fps,
    frames: p.frames,
    rot,
    pos,
  };
}
