import { Motion } from './schema.js';
import { finishImport } from './motions.js';
import { BONES, BONE_NAMES, PARENT, REQUIRED, defaultBody } from '../../web/render/humanoid.js';
import { IDENTITY, add3, conj, fromEuler, fromFrames, fromTo, mul, normalize, rotate, scale3, sub3, type Quat, type V3 } from '../../web/render/quat.js';

/**
 * Motions from other rigs into normalised VRM rotations (SPEC §12 Phase 8
 * step 2). Every importer reads its file into a SourceClip (a skeleton's rest
 * pose and each bone's local rotation and translation per frame); retarget()
 * maps its bones to VRM humanoid bones and works out, per bone, how its rest
 * pose differs from VRM's T-pose, so a rig in an A-pose, with other axes or
 * other units, comes out the same.
 */

export type SourceBone = {
  name: string;
  /** index of the parent, −1 for a root */
  parent: number;
  /** rest local transform */
  t: V3;
  q: Quat;
  /** uniform scale */
  s: number;
};

export type SourceClip = {
  bones: SourceBone[];
  fps: number;
  frames: number;
  /** [bone][frame] local rotation; missing: the rest rotation */
  rot: (Quat[] | undefined)[];
  /** [bone][frame] local translation; missing: the rest translation */
  pos: (V3[] | undefined)[];
  name?: string;
  /** a map the file brings with it (VRMA): VRM bone → bone index */
  humanoid?: Record<string, number>;
};

// -----------------------------------------------------------------------------
// Bone names
// -----------------------------------------------------------------------------

/** Lower-case, without a rig prefix ("mixamorig:", "Armature|") or punctuation */
export function normaliseName(name: string): string {
  return name.replace(/^.*[:|]/, '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

const SIDES: [string][] = [['left'], ['right']];
const both = (table: Record<string, string>) => {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(table)) {
    if (!k.includes('{s}')) {
      out[k] = v;
      continue;
    }
    for (const [lower] of SIDES) {
      out[k.replace('{s}', lower)] = v.replace('{S}', lower);
      // short forms: lupleg, rhand
      out[k.replace('{s}', lower[0])] = v.replace('{S}', lower);
    }
  }
  return out;
};

/** Known rigs, by normalised bone name → VRM bone. Order matters: the first rig that explains the most names wins. */
export const BONE_MAPS: Record<string, Record<string, string>> = {
  // VRM, VRMA and Unity's humanoid use VRM's own names
  vrm: both({ hips: 'hips', spine: 'spine', chest: 'chest', upperchest: 'upperChest', neck: 'neck', head: 'head', '{s}shoulder': '{S}Shoulder', '{s}upperarm': '{S}UpperArm', '{s}lowerarm': '{S}LowerArm', '{s}hand': '{S}Hand', '{s}upperleg': '{S}UpperLeg', '{s}lowerleg': '{S}LowerLeg', '{s}foot': '{S}Foot', '{s}toes': '{S}Toes' }),
  // Mixamo, Rokoko (and Meshy's mixamo template)
  mixamo: both({ hips: 'hips', spine: 'spine', spine1: 'chest', spine2: 'upperChest', neck: 'neck', head: 'head', '{s}shoulder': '{S}Shoulder', '{s}arm': '{S}UpperArm', '{s}forearm': '{S}LowerArm', '{s}hand': '{S}Hand', '{s}upleg': '{S}UpperLeg', '{s}leg': '{S}LowerLeg', '{s}foot': '{S}Foot', '{s}toebase': '{S}Toes' }),
  // CMU's BVH: LowerBack, Spine, Spine1
  cmu: both({ hips: 'hips', lowerback: 'spine', spine: 'chest', spine1: 'upperChest', neck: 'neck', head: 'head', '{s}shoulder': '{S}Shoulder', '{s}arm': '{S}UpperArm', '{s}forearm': '{S}LowerArm', '{s}hand': '{S}Hand', '{s}upleg': '{S}UpperLeg', '{s}leg': '{S}LowerLeg', '{s}foot': '{S}Foot', '{s}toebase': '{S}Toes' }),
  // Unreal's mannequin: suffixes _l and _r
  unreal: Object.fromEntries(
    Object.entries({ pelvis: 'hips', spine01: 'spine', spine02: 'chest', spine03: 'upperChest', neck01: 'neck', head: 'head' }).concat(
      SIDES.flatMap(([lower]) =>
        Object.entries({ clavicle: 'Shoulder', upperarm: 'UpperArm', lowerarm: 'LowerArm', hand: 'Hand', thigh: 'UpperLeg', calf: 'LowerLeg', foot: 'Foot', ball: 'Toes' }).map(([k, v]) => [`${k}${lower[0]}`, `${lower}${v}`] as [string, string])
      )
    )
  ),
  // SMPL and SMPL-H joint names
  smpl: Object.fromEntries(
    Object.entries({ pelvis: 'hips', spine1: 'spine', spine2: 'chest', spine3: 'upperChest', neck: 'neck', head: 'head' }).concat(
      SIDES.flatMap(([lower]) =>
        Object.entries({ collar: 'Shoulder', shoulder: 'UpperArm', elbow: 'LowerArm', wrist: 'Hand', hip: 'UpperLeg', knee: 'LowerLeg', ankle: 'Foot', foot: 'Toes' }).map(([k, v]) => [`${lower}${k}`, `${lower}${v}`] as [string, string])
      )
    )
  ),
};

/** VRM bone → bone index, from a known rig's names, else by keywords, overridden by `given` (source name → VRM bone) */
export function mapBones(names: string[], given: Record<string, string> = {}): { map: Record<string, number>; rig: string } {
  const norm = names.map(normaliseName);
  let best = { rig: 'keywords', map: {} as Record<string, number>, score: 0 };
  for (const [rig, table] of Object.entries(BONE_MAPS)) {
    const map: Record<string, number> = {};
    norm.forEach((n, i) => {
      const bone = table[n];
      if (bone && map[bone] === undefined) map[bone] = i;
    });
    const score = Object.keys(map).length + REQUIRED.filter(b => map[b] !== undefined).length;
    if (score > best.score) best = { rig, map, score };
  }
  if (REQUIRED.some(b => best.map[b] === undefined)) {
    const kw = keywordMap(names);
    for (const [bone, i] of Object.entries(kw)) if (best.map[bone] === undefined && !Object.values(best.map).includes(i)) best.map[bone] = i;
    if (best.rig !== 'keywords' && Object.keys(kw).length) best.rig += '+keywords';
  }
  for (const [source, bone] of Object.entries(given)) {
    const i = names.indexOf(source);
    if (i < 0) throw new Error(`boneMap: no bone "${source}" in the file (it has ${names.slice(0, 40).join(', ')})`);
    if (!BONE_NAMES.includes(bone)) throw new Error(`boneMap: "${bone}" isn't a VRM humanoid bone (${BONE_NAMES.join(', ')})`);
    best.map[bone] = i;
  }
  return { map: best.map, rig: best.rig };
}

/** A last resort for rigs nobody listed: side and part from words in the name */
function keywordMap(names: string[]): Record<string, number> {
  const out: Record<string, number> = {};
  names.forEach((name, i) => {
    const n = name.replace(/^.*[:|]/, '').toLowerCase();
    const side = /(^|[^a-z])l([^a-z]|$)|left|_l$|\.l$/.test(n) ? 'left' : /(^|[^a-z])r([^a-z]|$)|right|_r$|\.r$/.test(n) ? 'right' : undefined;
    const part = (re: RegExp) => re.test(n);
    let bone: string | undefined;
    if (side) {
      if (part(/finger|thumb|index|middle|ring|pinky/)) bone = undefined;
      else if (part(/toe|ball/)) bone = 'Toes';
      else if (part(/foot|ankle/)) bone = 'Foot';
      else if (part(/thigh|upleg|upperleg|hip/)) bone = 'UpperLeg';
      else if (part(/calf|shin|knee|lowerleg|leg/)) bone = 'LowerLeg';
      else if (part(/hand|wrist/)) bone = 'Hand';
      else if (part(/forearm|lowerarm|elbow/)) bone = 'LowerArm';
      else if (part(/clavicle|collar|shoulder/)) bone = 'Shoulder';
      else if (part(/arm/)) bone = 'UpperArm';
      if (bone) bone = `${side}${bone}`;
    } else if (part(/head/) && !part(/top|end/)) bone = 'head';
    else if (part(/neck/)) bone = 'neck';
    else if (part(/hips|pelvis/)) bone = 'hips';
    else if (part(/spine|chest|torso/)) bone = out.spine === undefined ? 'spine' : out.chest === undefined ? 'chest' : out.upperChest === undefined ? 'upperChest' : undefined;
    if (bone && out[bone] === undefined) out[bone] = i;
  });
  return out;
}

// -----------------------------------------------------------------------------
// Retargeting
// -----------------------------------------------------------------------------

export type World = { p: V3[]; q: Quat[]; s: number[] };

function worldAt(clip: SourceClip, frame: number | undefined): World {
  const n = clip.bones.length;
  const p: V3[] = new Array(n);
  const q: Quat[] = new Array(n);
  const s: number[] = new Array(n);
  for (let i = 0; i < n; i++) {
    const b = clip.bones[i];
    const lq = frame === undefined ? b.q : clip.rot[i]?.[frame] ?? b.q;
    const lt = frame === undefined ? b.t : clip.pos[i]?.[frame] ?? b.t;
    if (b.parent < 0) {
      p[i] = scale3(lt, 1);
      q[i] = lq;
      s[i] = b.s;
    } else {
      // bones are parents first in every reader
      p[i] = add3(p[b.parent], rotate(q[b.parent], scale3(lt, s[b.parent])));
      q[i] = mul(q[b.parent], lq);
      s[i] = s[b.parent] * b.s;
    }
  }
  return { p, q, s };
}

const T_POSE = defaultBody(1);
const CHILD: Record<string, string> = {
  spine: 'chest',
  chest: 'upperChest',
  upperChest: 'neck',
  neck: 'head',
  leftShoulder: 'leftUpperArm',
  leftUpperArm: 'leftLowerArm',
  leftLowerArm: 'leftHand',
  leftUpperLeg: 'leftLowerLeg',
  leftLowerLeg: 'leftFoot',
  leftFoot: 'leftToes',
  rightShoulder: 'rightUpperArm',
  rightUpperArm: 'rightLowerArm',
  rightLowerArm: 'rightHand',
  rightUpperLeg: 'rightLowerLeg',
  rightLowerLeg: 'rightFoot',
  rightFoot: 'rightToes',
};

/** Where a bone points in the T-pose (towards its child, or its tip) */
function tposeDirection(bone: string): V3 | undefined {
  const child = CHILD[bone];
  if (child) return T_POSE.offsets[child];
  return T_POSE.tips[bone];
}

export type RestAlignment = {
  /** every bone's world transform at rest */
  rest: World;
  /** the rig's world into VRM's frame (+Y up, its left on +X) */
  G: Quat;
  g: (v: V3) => V3;
  /** VRM bone → how its rest pose sits relative to the T-pose, in VRM's frame */
  align: Record<string, Quat>;
  /** the hips at rest, in VRM's frame */
  hipsRest: V3;
  /** the hips' height above the ground, in the rig's units */
  hipHeight: number;
  /** the ankle's height above the ground, in hip heights (0.07) */
  ankleShare: number;
};

/**
 * How a rig's rest pose sits relative to VRM's normalised T-pose: the whole
 * rig turned into VRM's frame by its up and left, then each bone by where it
 * points. retarget() uses it to read a motion off a rig; posing a rigged
 * model (Phase 9) uses it the other way round.
 */
export function restAlignment(bones: SourceBone[], map: Record<string, number>): RestAlignment {
  const rest = worldAt({ bones, fps: 1, frames: 0, rot: [], pos: [] }, undefined);
  const has = (b: string) => map[b] !== undefined;
  const P = (w: World, b: string) => w.p[map[b]];

  // the whole rig into VRM's frame: up from the hips to the head, its left from the right hip to the left
  const up = sub3(P(rest, 'head'), P(rest, 'hips'));
  const left = sub3(P(rest, 'leftUpperLeg'), P(rest, 'rightUpperLeg'));
  const G = fromFrames(up, left, [0, 1, 0], [1, 0, 0]);
  const g = (v: V3) => rotate(G, v);

  // per bone, how its rest pose sits relative to the T-pose, in VRM's frame
  const align: Record<string, Quat> = {};
  for (const [bone] of BONES) {
    if (!has(bone)) continue;
    if (bone === 'hips' || bone === 'upperChest' || (bone === 'chest' && !has('upperChest')) || (bone === 'spine' && !has('chest') && !has('upperChest'))) {
      // bones with children either side: up and left together
      const top = bone === 'hips' ? (has('spine') ? 'spine' : 'head') : has('neck') ? 'neck' : 'head';
      const l = bone === 'hips' ? ['leftUpperLeg', 'rightUpperLeg'] : has('leftShoulder') && has('rightShoulder') ? ['leftShoulder', 'rightShoulder'] : ['leftUpperArm', 'rightUpperArm'];
      const su = g(sub3(P(rest, top), P(rest, bone)));
      const sl = g(sub3(P(rest, l[0]), P(rest, l[1])));
      align[bone] = fromFrames([0, 1, 0], [1, 0, 0], su, sl);
      continue;
    }
    const child = CHILD[bone];
    const dT = tposeDirection(bone);
    if (child && has(child) && dT) {
      align[bone] = fromTo(dT, g(sub3(P(rest, child), P(rest, bone))));
    } else {
      // an end bone (a hand, the head, toes): as its parent sits
      let p = PARENT[bone];
      while (p && !align[p]) p = PARENT[p];
      align[bone] = p ? align[p] : IDENTITY;
    }
  }

  // the hips' height above the ground, from the ankles (6.9% of a hip height above it in the typical body)
  const hipsRest = g(P(rest, 'hips'));
  const ankle = (g(P(rest, 'leftFoot'))[1] + g(P(rest, 'rightFoot'))[1]) / 2;
  // in the typical body the ankle sits hips + upper leg + lower leg + foot offsets above the ground (0.07)
  const ankleShare = 1 + T_POSE.offsets.leftUpperLeg[1] + T_POSE.offsets.leftLowerLeg[1] + T_POSE.offsets.leftFoot[1];
  const hipHeight = (hipsRest[1] - ankle) / (1 - ankleShare);
  if (!(hipHeight > 0)) throw new Error('The rig stands upside down or has no legs: its hips are below its ankles.');
  return { rest, G, g, align, hipsRest, hipHeight, ankleShare };
}

export type RetargetResult = { motion: Motion; rig: string; mapped: string[]; unmapped: string[] };

/**
 * A SourceClip as a motion. `id` and `source` describe it; finishImport then
 * faces it +Z, takes its travel out and finds its contacts.
 */
export function retarget(clip: SourceClip, opts: { id: string; name?: string; source: Motion['source']; boneMap?: Record<string, string>; face?: boolean; inPlace?: boolean; tags?: string[] }): RetargetResult {
  const names = clip.bones.map(b => b.name);
  const { map, rig } = clip.humanoid ? { map: clip.humanoid, rig: 'vrma' } : mapBones(names, opts.boneMap);
  const missing = REQUIRED.filter(b => map[b] === undefined);
  if (missing.length) {
    throw new Error(`Can't find ${missing.join(', ')} among the file's bones (${names.slice(0, 60).join(', ')}${names.length > 60 ? ' …' : ''}). Pass boneMap { "<their bone>": "<VRM bone>" }.`);
  }
  const { rest, G, g, align, hipsRest, hipHeight, ankleShare } = restAlignment(clip.bones, map);
  const P = (w: World, b: string) => w.p[map[b]];
  // the ground from the motion itself: its lowest ankle, standing its height above it. (A rest pose's root can sit
  // anywhere: BVH's is its offset, while its frames give the hips' real height.)
  let lowestAnkle = Infinity;
  for (let f = 0; f < clip.frames; f++) {
    const w = worldAt(clip, f);
    lowestAnkle = Math.min(lowestAnkle, g(P(w, 'leftFoot'))[1], g(P(w, 'rightFoot'))[1]);
  }
  const ground = lowestAnkle - ankleShare * hipHeight;

  const restInv: Record<string, Quat> = {};
  for (const bone of Object.keys(align)) restInv[bone] = conj(mul(G, rest.q[map[bone]]));

  const rotations: Record<string, [number, number, number, number][]> = Object.fromEntries(BONE_NAMES.map(b => [b, []]));
  const translation: [number, number, number][] = [];
  for (let f = 0; f < clip.frames; f++) {
    const w = worldAt(clip, f);
    const Wn: Record<string, Quat> = {};
    for (const [bone, parent] of BONES) {
      if (align[bone]) {
        // the world turn from rest, applied to where the bone sat at rest
        const delta = mul(mul(G, w.q[map[bone]]), restInv[bone]);
        Wn[bone] = mul(delta, align[bone]);
      } else {
        Wn[bone] = parent ? Wn[parent] : IDENTITY;
      }
      const local = parent ? mul(conj(Wn[parent]), Wn[bone]) : Wn[bone];
      rotations[bone].push(normalize(local) as [number, number, number, number]);
    }
    const hp = g(P(w, 'hips'));
    translation.push([(hp[0] - hipsRest[0]) / hipHeight, (hp[1] - ground) / hipHeight, (hp[2] - hipsRest[2]) / hipHeight]);
  }
  const motion = Motion.parse({
    id: opts.id,
    name: opts.name ?? clip.name ?? opts.id,
    fps: clip.fps,
    frames: clip.frames,
    loop: false,
    root: { inPlace: false, translation },
    rotations,
    source: opts.source,
    tags: opts.tags ?? [],
  });
  return {
    motion: finishImport(motion, { face: opts.face, inPlace: opts.inPlace }),
    rig,
    mapped: Object.keys(map),
    unmapped: BONE_NAMES.filter(b => map[b] === undefined),
  };
}

// -----------------------------------------------------------------------------
// BVH
// -----------------------------------------------------------------------------

/** A BVH file: any channel order, rotations in degrees, offsets in its own units */
export function parseBvh(text: string): SourceClip {
  const tokens = text.split(/\s+/).filter(Boolean);
  let i = 0;
  const next = () => tokens[i++];
  const expect = (word: string) => {
    const t = next();
    if (t?.toUpperCase() !== word) throw new Error(`BVH: expected ${word}, found ${t ?? 'the end'}`);
  };
  type Joint = { name: string; parent: number; offset: V3; channels: string[] };
  const joints: Joint[] = [];
  expect('HIERARCHY');
  const readJoint = (parent: number, end: boolean) => {
    const name = end ? `${joints[parent].name}_end` : next();
    expect('{');
    expect('OFFSET');
    const offset: V3 = [Number(next()), Number(next()), Number(next())];
    let channels: string[] = [];
    let index = -1;
    if (!end) {
      expect('CHANNELS');
      const n = Number(next());
      channels = Array.from({ length: n }, () => next());
      index = joints.length;
      joints.push({ name, parent, offset, channels });
    }
    for (;;) {
      const t = next();
      if (t === '}') break;
      if (t?.toUpperCase() === 'JOINT') readJoint(index, false);
      else if (t?.toUpperCase() === 'END') {
        next(); // Site
        // an end site only gives a direction; it isn't a bone
        expect('{');
        expect('OFFSET');
        next();
        next();
        next();
        expect('}');
      } else throw new Error(`BVH: unexpected "${t}" in ${name}`);
    }
  };
  for (;;) {
    const t = next();
    if (t?.toUpperCase() === 'ROOT') readJoint(-1, false);
    else if (t?.toUpperCase() === 'MOTION') break;
    else throw new Error(`BVH: expected ROOT or MOTION, found ${t ?? 'the end'}`);
  }
  if (next()?.replace(':', '').toUpperCase() !== 'FRAMES') throw new Error('BVH: no Frames: line');
  const frames = Number(next());
  if (next()?.toUpperCase() !== 'FRAME' || next()?.replace(':', '').toUpperCase() !== 'TIME') throw new Error('BVH: no Frame Time: line');
  const frameTime = Number(next());
  const perFrame = joints.reduce((t, j) => t + j.channels.length, 0);
  const data = tokens.slice(i).map(Number);
  if (data.length < frames * perFrame) throw new Error(`BVH: ${frames} frames of ${perFrame} channels need ${frames * perFrame} numbers; the file has ${data.length}`);
  const rot: Quat[][] = joints.map(() => []);
  const pos: (V3[] | undefined)[] = joints.map(j => (j.channels.some(c => /position/i.test(c)) ? [] : undefined));
  for (let f = 0; f < frames; f++) {
    let k = f * perFrame;
    for (const [ji, j] of joints.entries()) {
      const angles: number[] = [];
      let order = '';
      const p: V3 = [...j.offset];
      for (const c of j.channels) {
        const v = data[k++];
        const axis = c[0].toUpperCase();
        if (/rotation/i.test(c)) {
          angles.push(v);
          order += axis;
        } else {
          p['XYZ'.indexOf(axis)] = v;
        }
      }
      rot[ji].push(order ? fromEuler(angles, order) : IDENTITY);
      pos[ji]?.push(p);
    }
  }
  return {
    bones: joints.map(j => ({ name: j.name, parent: j.parent, t: j.offset, q: IDENTITY, s: 1 })),
    fps: frameTime > 0 ? Math.round((1 / frameTime) * 1000) / 1000 : 30,
    frames,
    rot,
    pos,
  };
}
