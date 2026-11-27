import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import type { Project } from './project.js';
import type { Providers } from '../providers/registry.js';
import type { JobState, Provider } from '../providers/provider.js';
import type { PendingOp } from './db.js';
import type { ProviderName } from './env.js';
import { HeldModel, type AssetRecord, type Body, type Motion, type ModelRecord } from './schema.js';
import { applyMirror, ensureAnimation, mergeResults, runOp, saveSource, type OpResult } from './pipeline.js';
import { archiveModel, assetModel, assetScale, defaultOutput, modelOf, modelsDir, targetDirections, touchesEdge } from './models.js';
import { assetFrame, defaultSupersample, directionView, lightVector, loadModel, modelPath, passPng, renderView, shownPng, texturesWithGamma, type Frame } from './render.js';
import { checkSeam, getMotion, loopSpan, motionSeconds, plantedAt, poseAtFrame, spriteContacts, spriteFrameTime, useMotion } from './motions.js';
import { mapBones, normaliseName, restAlignment, type RestAlignment, type SourceBone, type SourceClip } from './retarget.js';
import { readGltfClip } from './importers.js';
import { cameraPitch } from './rig.js';
import { viewOf, type View } from './view.js';
import { yawOf } from './directions.js';
import { decode } from '../image/raw.js';
import { encodeVideo } from './mannequin.js';
import { LudoClient, type LudoViewPerspective } from '../providers/ludo.js';
import { ludoSheetsFromModel } from './sheets.js';
import { FalClient, glbOf } from '../providers/fal.js';
import { BONES, REQUIRED, defaultBody, mirrorName } from '../../web/render/humanoid.js';
import { invert, loadRig, nodeWorlds, posedMeshes, restLocal, type Rig } from '../../web/render/skin.js';
import { compose, multiply, transformDirection, transformPoint, translation, viewCamera } from '../../web/render/camera.js';
import { frontMatrix, render, type Pass, type RenderResult, type Texture } from '../../web/render/raster.js';
import { IDENTITY, conj, fromEuler, mul, rotate, slerp, sub3, type Quat, type V3 } from '../../web/render/quat.js';

/**
 * Animated 3D characters (SPEC §12 Phase 9): an asset's model, rigged by a
 * provider (rig_model), plays library motions (retargeted onto its skeleton
 * here, by the rest alignment retarget.ts reads motions with, run backwards)
 * or a provider's clips (Ludo's presets and prompted motions, which also cover
 * quadrupeds), and is rendered per direction with one scale (animate_from_model).
 */

// -----------------------------------------------------------------------------
// Loading a rig
// -----------------------------------------------------------------------------

export type LoadedRig = {
  file: string;
  rig: Rig;
  textures: (Texture | null)[];
  /** VRM bone → node index, for humanoids */
  map: Record<string, number>;
  humanoid: boolean;
  /** how its rest pose sits relative to VRM's T-pose (humanoids) */
  align?: RestAlignment;
  restWorlds: Float64Array[];
  /** stands the rest pose on the ground with its footprint centred; applied to every pose so jumps leave the ground */
  ground: V3;
  /** reach from the ground point and size at rest */
  radius: number;
  size: V3;
  /** each node's world scale at rest (uniform) */
  restScale: number[];
};

const cache = new Map<string, { key: string; rig: LoadedRig }>();

/** Joint nodes: the skins' joints, else every node */
function jointNodes(rig: Rig): number[] {
  const joints = [...new Set(rig.skins.flatMap(s => s.joints))];
  return joints.length ? joints : rig.order;
}

/** VRM bones by node index: the record's names when given, else recognised by name */
function boneMapOf(rig: Rig, given?: Record<string, string>): { map: Record<string, number>; rig: string } {
  const joints = jointNodes(rig);
  if (given && Object.keys(given).length) {
    const map: Record<string, number> = {};
    for (const [bone, name] of Object.entries(given)) {
      const i = rig.nodes.findIndex(n => n.name === name);
      if (i >= 0) map[bone] = i;
    }
    return { map, rig: 'record' };
  }
  const names = joints.map(i => rig.nodes[i].name);
  const found = mapBones(names);
  return { map: Object.fromEntries(Object.entries(found.map).map(([b, k]) => [b, joints[k]])), rig: found.rig };
}

export async function loadRigFile(file: string, bones?: Record<string, string>): Promise<LoadedRig> {
  const stat = fs.statSync(file);
  const key = `${stat.size}:${stat.mtimeMs}:${JSON.stringify(bones ?? {})}`;
  const hit = cache.get(file);
  if (hit?.key === key) return hit.rig;
  const rig = loadRig(fs.readFileSync(file));
  if (!rig.meshes.length) throw new Error(`${path.basename(file)} has no meshes`);
  const textures: (Texture | null)[] = [];
  for (const img of rig.images) {
    if (!img) {
      textures.push(null);
      continue;
    }
    try {
      const { data, info } = await sharp(Buffer.from(img.bytes)).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
      textures.push({ width: info.width, height: info.height, data });
    } catch {
      textures.push(null);
    }
  }
  const { map } = boneMapOf(rig, bones);
  const humanoid = REQUIRED.every(b => map[b] !== undefined);
  const restWorlds = nodeWorlds(rig);
  const bonesIn: SourceBone[] = rig.nodes.map(n => ({ name: n.name, parent: n.parent, t: n.t, q: n.q, s: (n.s[0] + n.s[1] + n.s[2]) / 3 }));
  // restAlignment walks bones parents first, so give it the rig's own order
  const order = rig.order;
  const index = new Map(order.map((n, i) => [n, i]));
  const ordered = order.map(n => ({ ...bonesIn[n], parent: bonesIn[n].parent >= 0 ? index.get(bonesIn[n].parent)! : -1 }));
  const align = humanoid ? restAlignment(ordered, Object.fromEntries(Object.entries(map).map(([b, n]) => [b, index.get(n)!]))) : undefined;
  // the rest pose on the ground
  const meshes = posedMeshes(rig, restWorlds);
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const m of meshes) {
    for (let i = 0; i < m.positions.length; i += 3) for (let c = 0; c < 3; c++) {
      if (m.positions[i + c] < min[c]) min[c] = m.positions[i + c];
      if (m.positions[i + c] > max[c]) max[c] = m.positions[i + c];
    }
  }
  const ground: V3 = [-(min[0] + max[0]) / 2, -min[1], -(min[2] + max[2]) / 2];
  let radius = 0;
  for (const m of meshes) for (let i = 0; i < m.positions.length; i += 3) radius = Math.max(radius, Math.hypot(m.positions[i] + ground[0], m.positions[i + 1] + ground[1], m.positions[i + 2] + ground[2]));
  const restScale = restWorlds.map(w => Math.hypot(w[0], w[1], w[2]));
  const loaded: LoadedRig = { file, rig, textures, map, humanoid, align, restWorlds, ground, radius: radius || 1, size: [max[0] - min[0], max[1] - min[1], max[2] - min[2]], restScale };
  cache.set(file, { key, rig: loaded });
  return loaded;
}

export function requireRig(project: Project, asset: AssetRecord): { record: ModelRecord; rig: NonNullable<ModelRecord['rig']> } {
  const record = modelOf(project, asset);
  if (!record) throw new Error(`"${asset.id}" has no 3D model. Make one with generate_model, then rig it with rig_model.`);
  if (!record.rig) throw new Error(`"${asset.id}"'s model isn't rigged yet. Rig it with rig_model (Ludo: 1 credit; Meshy through fal: about $0.20).`);
  return { record, rig: record.rig };
}

export async function assetRig(project: Project, asset: AssetRecord): Promise<{ record: ModelRecord; loaded: LoadedRig; front: number; gamma?: number }> {
  const { record, rig } = requireRig(project, asset);
  const file = path.resolve(project.assetDir(asset.id), rig.file);
  const loaded = await loadRigFile(file, rig.bones);
  return { record, loaded, front: await rigFront(project, asset, record, loaded), gamma: record.colour?.gamma };
}

// -----------------------------------------------------------------------------
// The rig's front (QA round, 22 Nov 2026): its own, not the model's
// -----------------------------------------------------------------------------

/**
 * Which way a humanoid rig faces in its own file, from its skeleton: VRM's
 * frame has the character's left on +X and its front on +Z, and the rest
 * alignment turns the rig into it by its up and its left hip. Returns the
 * turn that faces it s (towards +Z), snapped to a quarter-turn within 10°.
 */
export function skeletonFront(L: LoadedRig): number | undefined {
  if (!L.align) return undefined;
  const f = rotate(conj(L.align.G), [0, 0, 1]);
  if (Math.hypot(f[0], f[2]) < 0.5) return undefined;
  const facing = (Math.atan2(f[0], f[2]) * 180) / Math.PI;
  let yaw = -facing;
  const quarter = Math.round(yaw / 90) * 90;
  if (Math.abs(yaw - quarter) <= 10) yaw = quarter;
  yaw = ((((yaw + 180) % 360) + 360) % 360) - 180;
  return Math.round(yaw * 10) / 10 || 0;
}

/** A pass's figure, cropped to its box and scaled into an n × n grid by its longer side: its shape and colours, whatever the scale */
async function figureGrid(img: { width: number; height: number; data: ArrayLike<number> }, n = 48): Promise<{ alpha: Uint8Array; rgb: Float64Array } | undefined> {
  const data = Buffer.from(img.data as Uint8ClampedArray);
  let left = img.width, top = img.height, right = -1, bottom = -1;
  for (let y = 0; y < img.height; y++) for (let x = 0; x < img.width; x++) {
    if (data[(y * img.width + x) * 4 + 3] <= 127) continue;
    if (x < left) left = x;
    if (x > right) right = x;
    if (y < top) top = y;
    if (y > bottom) bottom = y;
  }
  if (right < 0) return undefined;
  const { data: px } = await sharp(data, { raw: { width: img.width, height: img.height, channels: 4 } })
    .extract({ left, top, width: right - left + 1, height: bottom - top + 1 })
    .resize(n, n, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .raw()
    .toBuffer({ resolveWithObject: true });
  const alpha = new Uint8Array(n * n);
  const rgb = new Float64Array(n * n * 3);
  for (let i = 0; i < n * n; i++) {
    alpha[i] = px[i * 4 + 3] > 127 ? 1 : 0;
    for (let c = 0; c < 3; c++) rgb[i * 3 + c] = px[i * 4 + c];
  }
  return { alpha, rgb };
}

/** How alike two figure grids are: silhouette IoU less a colour term (cells' colours relative to each figure's mean), which tells front from back */
function gridScore(a: { alpha: Uint8Array; rgb: Float64Array }, b: { alpha: Uint8Array; rgb: Float64Array }, n = 48): number {
  let both = 0, either = 0;
  for (let i = 0; i < a.alpha.length; i++) {
    both += a.alpha[i] & b.alpha[i];
    either += a.alpha[i] | b.alpha[i];
  }
  const G = 4;
  const cells = (g: typeof a) => {
    const sums = new Float64Array(G * G * 4);
    for (let i = 0; i < n * n; i++) {
      if (!g.alpha[i]) continue;
      const c = (Math.min(G - 1, Math.floor((Math.floor(i / n) / n) * G)) * G + Math.min(G - 1, Math.floor(((i % n) / n) * G))) * 4;
      for (let k = 0; k < 3; k++) sums[c + k] += g.rgb[i * 3 + k];
      sums[c + 3]++;
    }
    const mean = [0, 0, 0];
    let m = 0;
    for (let c = 0; c < G * G; c++) if (sums[c * 4 + 3]) {
      for (let k = 0; k < 3; k++) mean[k] += sums[c * 4 + k] / sums[c * 4 + 3];
      m++;
    }
    return { sums, mean: mean.map(v => v / (m || 1)) };
  };
  const ca = cells(a);
  const cb = cells(b);
  let total = 0, count = 0;
  for (let c = 0; c < G * G; c++) {
    if (!ca.sums[c * 4 + 3] || !cb.sums[c * 4 + 3]) continue;
    for (let k = 0; k < 3; k++) total += Math.abs(ca.sums[c * 4 + k] / ca.sums[c * 4 + 3] - ca.mean[k] - (cb.sums[c * 4 + k] / cb.sums[c * 4 + 3] - cb.mean[k]));
    count += 3;
  }
  const colour = count ? Math.min(1, total / count / 128) : 1;
  return (either ? both / either : 0) - 0.3 * colour;
}

/**
 * Which quarter-turn of the rig matches the static model at its front: both
 * rendered from four sides at a low pitch, each pair scored by silhouette and
 * colour. For rigs whose skeleton doesn't say (quadrupeds, other bodies).
 * A tie keeps 0: riggers mostly hand the mesh back facing +Z.
 */
export async function silhouetteFront(project: Project, asset: AssetRecord, record: ModelRecord, L: LoadedRig): Promise<number | undefined> {
  let model;
  try {
    model = await loadModel(modelPath(project, asset, record));
  } catch {
    return undefined;
  }
  const size = 96;
  const yaws = [0, 90, 180, -90];
  const view = (yaw: number) => ({ pitch: 10, mode: 'orthographic' as const, fov: 30, yaw });
  const staticFrame = { width: size, height: size, origin: { x: size / 2, y: size * 0.85 }, scale: (size * 0.62) / Math.max(...model.size, 1e-6) };
  const statics = [];
  for (const yaw of yaws) statics.push(await figureGrid(renderView(model, view(yaw), staticFrame, { passes: ['colour'], frontYaw: record.front.yaw }).colour!));
  let best: { yaw: number; score: number } | undefined;
  let zero = -Infinity;
  for (const front of yaws) {
    let score = 0;
    for (const [i, yaw] of yaws.entries()) {
      const rig = await figureGrid(renderPosed(L, L.restWorlds, view(yaw), restFrame(L, size), { passes: ['colour'], frontYaw: front }).colour!);
      score += rig && statics[i] ? gridScore(rig, statics[i]!) : -1;
    }
    if (front === 0) zero = score;
    if (!best || score > best.score) best = { yaw: front, score };
  }
  return best && best.score - zero > 0.08 ? best.yaw : 0;
}

/** Measure the rig's front: from its skeleton when it's a humanoid's, else against the model */
export async function measureRigFront(project: Project, asset: AssetRecord, record: ModelRecord, L: LoadedRig): Promise<{ yaw: number; how: 'skeleton' | 'silhouette' | 'none' }> {
  const fromSkeleton = L.humanoid ? skeletonFront(L) : undefined;
  if (fromSkeleton !== undefined) return { yaw: fromSkeleton, how: 'skeleton' };
  const fromModel = await silhouetteFront(project, asset, record, L);
  return fromModel !== undefined ? { yaw: fromModel, how: 'silhouette' } : { yaw: 0, how: 'none' };
}

/**
 * The turn that faces the rigged mesh s. A rig records its own front, since
 * the mesh a rigger hands back needn't face the way the model did (QA: a
 * Ludo hero model needed −90°, and its Ludo rig 0). Rigs saved before this
 * have none, and get it measured (and saved) the first time it's needed; a
 * front measured against the model is measured again if the model's turns.
 */
export async function rigFront(project: Project, asset: AssetRecord, record: ModelRecord, L: LoadedRig): Promise<number> {
  const front = record.rig?.front;
  if (front && (front.source === 'human' || front.against === undefined || front.against === record.front.yaw)) return front.yaw;
  const m = await measureRigFront(project, asset, record, L);
  const next = { yaw: m.yaw, source: 'measured' as const, ...(m.how === 'silhouette' ? { against: record.front.yaw } : {}) };
  if (front?.yaw !== next.yaw || front?.against !== next.against) {
    project.updateAsset(asset.id, { model: { rig: { front: next } } });
    project.record({ assetId: asset.id, op: 'rig_front', note: `the rig's front measured from its ${m.how === 'skeleton' ? 'skeleton' : 'silhouette against the model'}: ${m.yaw}°`, affectsExport: false });
  }
  return m.yaw;
}

// -----------------------------------------------------------------------------
// Posing
// -----------------------------------------------------------------------------

/** The rig's node world matrices with a motion's normalised rotations and the hips at a height (VRM frame) */
function motionWorlds(L: LoadedRig, rotations: Record<string, Quat>, hipsG: V3): Float64Array[] {
  const A = L.align!;
  const Gi = conj(A.G);
  // normalised world rotations, down VRM's hierarchy
  const Wn: Record<string, Quat> = {};
  for (const [bone, parent] of BONES) {
    const local = rotations[bone] ?? IDENTITY;
    Wn[bone] = parent ? mul(Wn[parent], local) : local;
  }
  const boneOf = new Map(Object.entries(L.map).map(([b, n]) => [n, b]));
  const worlds = new Array<Float64Array>(L.rig.nodes.length);
  for (const i of L.rig.order) {
    const node = L.rig.nodes[i];
    const parent = node.parent >= 0 ? worlds[node.parent] : undefined;
    const bone = boneOf.get(i);
    if (!bone || !A.align[bone]) {
      worlds[i] = parent ? multiply(parent, restLocal(node)) : restLocal(node);
      continue;
    }
    // the inverse of retarget(): the world turn from rest in VRM's frame, back in the rig's
    const restQ = A.rest.q[L.rig.order.indexOf(i)];
    const Wj = mul(mul(mul(Gi, mul(Wn[bone], conj(A.align[bone]))), A.G), restQ);
    const pos = bone === 'hips' ? rotate(Gi, hipsG) : parent ? transformPoint(parent, node.t).slice(0, 3) : node.t;
    const s = L.restScale[i];
    worlds[i] = compose(pos, Wj, [s, s, s]);
  }
  return worlds;
}

/** How far each foot has risen from its rest height (VRM frame) in a set of worlds */
function feetRise(L: LoadedRig, worlds: Float64Array[]): Record<'leftFoot' | 'rightFoot', number> {
  const A = L.align!;
  const y = (w: Float64Array) => A.g([w[12], w[13], w[14]])[1];
  return {
    leftFoot: y(worlds[L.map.leftFoot]) - y(L.restWorlds[L.map.leftFoot]),
    rightFoot: y(worlds[L.map.rightFoot]) - y(L.restWorlds[L.map.rightFoot]),
  };
}

/**
 * A motion's pose on the rig at a (fractional) frame, held to the ground as
 * motion3d.ts does for keypoints: a planted foot at its standing height, in
 * the air rising with the motion from the nearest planted frame, and a
 * converted side-view motion by §6.6's rule.
 */
export function poseRigWithMotion(L: LoadedRig, motion: Motion, frame: number): Float64Array[] {
  if (!L.humanoid || !L.align) throw new Error("This rig's bones aren't a humanoid's, so library motions can't play on it. Use its clips (model_clip) instead.");
  const A = L.align;
  const H = A.hipHeight;
  const restY = A.hipsRest[1];
  const at = (f: number, y: number) => {
    const p = poseAtFrame(motion, f);
    return motionWorlds(L, p.rotations, [A.hipsRest[0] + p.translation[0] * H, y, A.hipsRest[2] + p.translation[2] * H]);
  };
  const lock = (f: number, feet?: ('leftFoot' | 'rightFoot')[]) => {
    const rise = feetRise(L, at(f, restY));
    return restY - Math.min(...(feet ?? (['leftFoot', 'rightFoot'] as const)).map(foot => rise[foot]));
  };
  const t = poseAtFrame(motion, frame).translation;
  let y: number;
  if (motion.source.kind === 'skeleton') y = lock(frame) + (t[1] - 1) * H;
  else if (!motion.contacts.leftFoot.length && !motion.contacts.rightFoot.length) y = lock(frame);
  else {
    const planted = plantedAt(motion, frame);
    if (planted.length) y = lock(frame, planted);
    else {
      let ref = -1;
      for (let d = 1; d < motion.frames && ref < 0; d++) {
        for (const f of [frame - d, frame + d]) {
          const g = motion.loop ? ((Math.round(f) % motion.frames) + motion.frames) % motion.frames : Math.round(f);
          if (g >= 0 && g < motion.frames && plantedAt(motion, g).length) {
            ref = g;
            break;
          }
        }
      }
      y = ref < 0 ? lock(frame) : lock(ref, plantedAt(motion, ref)) + (t[1] - motion.root.translation[ref][1]) * H;
    }
  }
  return at(frame, y);
}

/** A clip's tracks matched to the rig's nodes by name (exact, else without a rig prefix) */
function clipNodes(L: LoadedRig, clip: SourceClip): number[] {
  return clip.bones.map(b => {
    const exact = L.rig.nodes.findIndex(n => n.name === b.name);
    if (exact >= 0) return exact;
    const norm = normaliseName(b.name);
    return L.rig.nodes.findIndex(n => normaliseName(n.name) === norm);
  });
}

/** A clip's pose at a (fractional) frame: its tracks on the nodes they name */
export function poseRigWithClip(L: LoadedRig, clip: SourceClip, frame: number, loop: boolean): Float64Array[] {
  const nodes = clipNodes(L, clip);
  const n = clip.frames;
  const f = loop ? ((frame % n) + n) % n : Math.max(0, Math.min(n - 1, frame));
  const a = Math.floor(f);
  const b = loop ? (a + 1) % n : Math.min(n - 1, a + 1);
  const k = f - a;
  const local: Record<number, { t?: number[]; q?: number[] }> = {};
  clip.bones.forEach((_, i) => {
    const node = nodes[i];
    if (node < 0) return;
    const r = clip.rot[i];
    const p = clip.pos[i];
    local[node] = {
      ...(r ? { q: k ? slerp(r[a], r[b], k) : r[a] } : {}),
      ...(p ? { t: p[a].map((v, c) => v + (p[b][c] - v) * k) } : {}),
    };
  });
  return nodeWorlds(L.rig, { local });
}

const clipCache = new Map<string, { key: string; clip: SourceClip }>();

export function loadClip(file: string): SourceClip {
  const stat = fs.statSync(file);
  const key = `${stat.size}:${stat.mtimeMs}`;
  const hit = clipCache.get(file);
  if (hit?.key === key) return hit.clip;
  const clip = readGltfClip(new Uint8Array(fs.readFileSync(file)));
  clipCache.set(file, { key, clip });
  return clip;
}

/** What to play: a library motion, or one of the model's clips */
type PerformanceBase = {
  id: string;
  frames: number;
  /** the frames its time runs over: a loop's n (n − 1 when its last frame repeats its first), a one-shot's n − 1 */
  span: number;
  fps: number;
  loop: boolean;
  seconds: number;
  pose: (L: LoadedRig, f: number) => Float64Array[];
  contacts: (frames: number) => number[];
};

export type Performance = (PerformanceBase & { kind: 'motion'; motion: Motion }) | (PerformanceBase & { kind: 'clip'; clip: SourceClip });

/** The performance's frame (fractional) at a point 0–1 through it */
export const frameAt = (perf: Performance, t: number) => t * perf.span;

export function performanceOf(project: Project, asset: AssetRecord, opts: { motion?: string; clip?: string; copy?: boolean }): Performance {
  if (!opts.motion === !opts.clip) throw new Error('Give a library motion (motion) or one of the model\'s clips (clip).');
  if (opts.motion) {
    const motion = opts.copy === false ? getMotion(project, opts.motion).motion : useMotion(project, opts.motion);
    return {
      kind: 'motion',
      id: motion.id,
      motion,
      frames: motion.frames,
      span: loopSpan(motion),
      fps: motion.fps,
      loop: motion.loop,
      seconds: motionSeconds(motion),
      pose: (L, f) => poseRigWithMotion(L, motion, f),
      contacts: frames => spriteContacts(motion, frames),
    };
  }
  const { rig } = requireRig(project, asset);
  const entry = rig.clips.find(c => c.name === opts.clip);
  if (!entry) throw new Error(`"${asset.id}"'s model has no clip "${opts.clip}" (it has: ${rig.clips.map(c => c.name).join(', ') || 'none'}). Add one with model_clip.`);
  const clip = loadClip(path.resolve(project.assetDir(asset.id), entry.file));
  return {
    kind: 'clip',
    id: entry.name,
    clip,
    frames: clip.frames,
    span: entry.loop ? clip.frames : Math.max(1, clip.frames - 1),
    fps: clip.fps,
    loop: entry.loop,
    seconds: (entry.loop ? clip.frames : clip.frames - 1) / clip.fps,
    pose: (L, f) => poseRigWithClip(L, clip, f, entry.loop),
    contacts: () => [],
  };
}

// -----------------------------------------------------------------------------
// Held items (Phase 19): another model on a bone, rendered as its own layer
// -----------------------------------------------------------------------------

export type PreparedHeld = {
  name: string;
  node: number;
  meshes: RigMesh[];
  textures: (Texture | null)[];
  /** the item placed at rest, in the rig's space */
  rest: Float64Array;
  /** the bone's world at rest, inverted: a frame's bone world × this carries the item */
  restInv: Float64Array;
};

type RigMesh = ReturnType<typeof posedMeshes>[number];

/** The model's held items, loaded and placed at rest on their bones */
export async function heldItems(project: Project, asset: AssetRecord, L: LoadedRig, only?: string[]): Promise<PreparedHeld[]> {
  const list = (modelOf(project, asset)?.held ?? []).filter(h => !only || only.includes(h.name));
  const out: PreparedHeld[] = [];
  for (const h of list) {
    const item = project.asset(h.from);
    const record = modelOf(project, item);
    if (!record) throw new Error(`"${h.from}" (held as ${h.name}) has no model: generate_model on it first.`);
    const M = await loadModel(modelPath(project, item, record));
    const node = L.humanoid && L.map[h.bone] !== undefined ? L.map[h.bone] : L.rig.nodes.findIndex((n: { name?: string }) => n.name === h.bone || normaliseName(n.name ?? '') === normaliseName(h.bone));
    if (node === undefined || node < 0) throw new Error(`The rig has no bone "${h.bone}" to hold ${h.name} with${L.humanoid ? ' (VRM names: rightHand, leftHand, …)' : ''}.`);
    const k = (h.length * (L.size[1] || 1)) / Math.max(...M.size, 1e-6);
    const at = transformPoint(L.restWorlds[node], [0, 0, 0]);
    const q = fromEuler(h.rotation, 'XYZ');
    const rest = multiply(multiply(translation(at[0] + h.offset[0], at[1] + h.offset[1], at[2] + h.offset[2]), compose([0, 0, 0], q, [k, k, k])), translation(-h.grip[0], -h.grip[1], -h.grip[2]));
    out.push({ name: h.name, node, meshes: M.scene.meshes as RigMesh[], textures: M.textures, rest, restInv: invert(L.restWorlds[node]) });
  }
  return out;
}

/** A held item where its bone carries it in a pose; `flat` paints it one colour (for working out what it covers) */
function heldMeshes(h: PreparedHeld, worlds: Float64Array[], textureBase: number, flat?: number[]): RigMesh[] {
  const M = multiply(multiply(worlds[h.node], h.restInv), h.rest);
  return h.meshes.map(m => {
    const n = m.positions.length / 3;
    const positions = new Float32Array(n * 3);
    const normals = m.normals ? new Float32Array(n * 3) : null;
    for (let v = 0; v < n; v++) {
      positions.set(transformPoint(M, [m.positions[v * 3], m.positions[v * 3 + 1], m.positions[v * 3 + 2]]).slice(0, 3), v * 3);
      if (normals && m.normals) {
        // the item is scaled: a normal is turned, then brought back to unit length
        const d = transformDirection(M, [m.normals[v * 3], m.normals[v * 3 + 1], m.normals[v * 3 + 2]]);
        const l = Math.hypot(d[0], d[1], d[2]) || 1;
        normals.set([d[0] / l, d[1] / l, d[2] / l], v * 3);
      }
    }
    const material = flat ? { ...m.material, color: flat, texture: null } : { ...m.material, texture: m.material.texture === null ? null : m.material.texture + textureBase };
    return { ...m, positions, normals, ...(flat ? { colors: null } : {}), material };
  });
}

/** Meshes in the rig's space, rendered as renderPosed renders the rig */
function renderMeshes(L: LoadedRig, meshes: RigMesh[], textures: (Texture | null)[], view: View & { yaw: number }, frame: Frame, opts: { passes?: Pass[]; frontYaw?: number; supersample?: number; light?: number[] }): RenderResult {
  const camera = viewCamera({ ...view, width: frame.width, height: frame.height, scale: frame.scale, origin: frame.origin, radius: L.radius * 1.5 });
  return render({ meshes }, camera, {
    passes: opts.passes ?? ['colour'],
    textures,
    model: multiply(frontMatrix(opts.frontYaw ?? 0), translation(L.ground[0], L.ground[1], L.ground[2])),
    supersample: opts.supersample,
    light: opts.light ? { direction: opts.light } : undefined,
  });
}

/**
 * A held item's layer for one pose: its own colours, with an alpha that's
 * the share of each pixel where it's the visible surface (a second render,
 * the body black and the item white, gives that share), so drawn over the
 * body's frame it shows in front where it's in front and nowhere it's hidden.
 */
export function heldLayer(L: LoadedRig, held: PreparedHeld[], which: number, worlds: Float64Array[], view: View & { yaw: number }, frame: Frame, opts: { frontYaw?: number; supersample?: number; gamma?: number; pass?: Pass; light?: number[] }) {
  const h = held[which];
  const pass = opts.pass ?? 'colour';
  const own = renderMeshes(L, heldMeshes(h, worlds, 0), texturesWithGamma(h.textures, opts.gamma), view, frame, { ...opts, passes: [pass] })[pass]!;
  const body = posedMeshes(L.rig, worlds).map(m => ({ ...m, colors: null, material: { ...m.material, color: [0, 0, 0, 1], texture: null } }));
  const others = held.flatMap((x, i) => (i === which ? [] : heldMeshes(x, worlds, 0, [0, 0, 0, 1])));
  const cover = renderMeshes(L, [...body, ...others, ...heldMeshes(h, worlds, 0, [1, 1, 1, 1])], [], view, frame, { ...opts, passes: ['colour'] }).colour!;
  const out = { width: own.width, height: own.height, data: new Uint8ClampedArray(own.data.length) };
  let visible = 0;
  for (let i = 0; i < own.data.length; i += 4) {
    const a = Math.round((cover.data[i] / 255) * cover.data[i + 3]);
    if (!a || !own.data[i + 3]) continue;
    out.data[i] = own.data[i];
    out.data[i + 1] = own.data[i + 1];
    out.data[i + 2] = own.data[i + 2];
    out.data[i + 3] = Math.min(a, own.data[i + 3]);
    visible++;
  }
  return { image: out, visible };
}

/** The rig and what it holds, together, as one picture (for looking at; frames keep them apart) */
export function renderWithHeld(L: LoadedRig, held: PreparedHeld[], worlds: Float64Array[], view: View & { yaw: number }, frame: Frame, opts: { passes?: Pass[]; frontYaw?: number; supersample?: number; light?: number[]; gamma?: number } = {}): RenderResult {
  if (!held.length) return renderPosed(L, worlds, view, frame, opts);
  const textures = texturesWithGamma(L.textures, opts.gamma);
  const meshes: RigMesh[] = posedMeshes(L.rig, worlds);
  for (const h of held) {
    meshes.push(...heldMeshes(h, worlds, textures.length));
    textures.push(...texturesWithGamma(h.textures, opts.gamma));
  }
  return renderMeshes(L, meshes, textures, view, frame, opts);
}

/** Render a posed rig at a view and frame: placed on the ground, turned to face s */
export function renderPosed(
  L: LoadedRig,
  worlds: Float64Array[],
  view: View & { yaw: number },
  frame: Frame,
  opts: { passes?: Pass[]; frontYaw?: number; supersample?: number; light?: number[]; gamma?: number } = {}
): RenderResult {
  const meshes = posedMeshes(L.rig, worlds).map(m => ({ ...m, node: m.node }));
  const camera = viewCamera({ ...view, width: frame.width, height: frame.height, scale: frame.scale, origin: frame.origin, radius: L.radius * 1.5 });
  return render({ meshes }, camera, {
    passes: opts.passes ?? ['colour'],
    textures: texturesWithGamma(L.textures, opts.gamma),
    model: multiply(frontMatrix(opts.frontYaw ?? 0), translation(L.ground[0], L.ground[1], L.ground[2])),
    supersample: opts.supersample,
    light: opts.light ? { direction: opts.light } : undefined,
  });
}

/**
 * Canvas px per rig unit: the model's own scale (its fit, or what its frames
 * used), carried over by the rigged model's height against the original's,
 * since a rigger may resize it.
 */
export async function rigScale(project: Project, asset: AssetRecord, L: LoadedRig): Promise<number> {
  const record = modelOf(project, asset)!;
  try {
    const original = await loadModel(modelPath(project, asset, record));
    const scale = assetScale(project, asset, record, original);
    return scale * (original.size[1] / (L.size[1] || 1));
  } catch {
    const ws = project.styleGuide().resolution.workingScale;
    const view = viewOf(project.styleGuide(), asset);
    const points = new Float64Array(posedMeshes(L.rig, L.restWorlds).flatMap(m => Array.from(m.positions)).map((v, i) => v + L.ground[i % 3]));
    const { fitScale } = await import('../../web/render/camera.js');
    const views = asset.directions.map(d => yawOf(d)).filter((y): y is number => y !== undefined).map(yaw => ({ pitch: view.pitch, yaw }));
    return fitScale(points, views.length ? views : [{ pitch: view.pitch, yaw: 0 }], { ...assetFrame(project, asset, 1), fill: 0.75 }) / ws;
  }
}

/**
 * The character's body from its rigged model (§6.8 `source: 'model'`): limb
 * lengths and widths between its joints at rest, in the stills' pixels.
 */
export function bodyFromRig(L: LoadedRig, pxPerUnit: number): Body {
  if (!L.humanoid || !L.align) throw new Error("The rig isn't a humanoid's.");
  const A = L.align;
  const P = (b: string) => (L.map[b] !== undefined ? A.g(A.rest.p[L.rig.order.indexOf(L.map[b])]) : undefined);
  const d = (a?: number[], b?: number[]) => (a && b ? Math.hypot(...sub3(a, b)) * pxPerUnit : 0);
  const H = A.hipHeight * pxPerUnit;
  const body = defaultBody(H);
  const o = body.offsets as Record<string, number[]>;
  const set = (bone: string, v: number[]) => {
    o[bone] = v;
    o[mirrorName(bone)] = [-v[0], v[1], v[2]];
  };
  const avg = (l: number, r: number) => (l && r ? (l + r) / 2 : l || r);
  const hips = d(P('leftUpperLeg'), P('rightUpperLeg'));
  if (hips) set('leftUpperLeg', [hips / 2, o.leftUpperLeg[1], 0]);
  const thigh = avg(d(P('leftUpperLeg'), P('leftLowerLeg')), d(P('rightUpperLeg'), P('rightLowerLeg')));
  const shin = avg(d(P('leftLowerLeg'), P('leftFoot')), d(P('rightLowerLeg'), P('rightFoot')));
  if (thigh) set('leftLowerLeg', [0, -thigh, 0]);
  if (shin) set('leftFoot', [0, -shin, 0]);
  const torso = d(P('hips'), P('neck') ?? P('head'));
  if (torso) {
    const k = torso / (0.51 * H);
    for (const b of ['spine', 'chest', 'upperChest', 'neck']) o[b] = o[b].map(v => v * k);
  }
  const shoulders = d(P('leftUpperArm'), P('rightUpperArm'));
  if (shoulders) set('leftUpperArm', [Math.max(0.02 * H, shoulders / 2 - o.leftShoulder[0]), 0, 0]);
  const upper = avg(d(P('leftUpperArm'), P('leftLowerArm')), d(P('rightUpperArm'), P('rightLowerArm')));
  const fore = avg(d(P('leftLowerArm'), P('leftHand')), d(P('rightLowerArm'), P('rightHand')));
  if (upper) set('leftLowerArm', [upper, 0, 0]);
  if (fore) set('leftHand', [fore, 0, 0]);
  const r2 = (v: number[]) => v.map(x => Math.round(x * 100) / 100) as [number, number, number];
  return {
    source: 'model',
    hipHeight: Math.round(H * 100) / 100,
    offsets: Object.fromEntries(Object.entries(o).map(([b, v]) => [b, r2(v)])),
    tips: Object.fromEntries(Object.entries(body.tips).map(([b, v]) => [b, r2(v as number[])])),
    from: ['model'],
  };
}

// -----------------------------------------------------------------------------
// rig_model
// -----------------------------------------------------------------------------

export const LUDO_RIG_CREDITS = 1;
/** Not documented; Ludo reports what it charged on the job, which the ledger keeps */
export const LUDO_CLIP_CREDITS = 1;
export const MESHY_RIG_ENDPOINT = 'fal-ai/meshy/rigging';
export const MESHY_RIG_USD = 0.2;

export type RigType = 'humanoid' | 'quadruped' | 'other';

export async function rigModel(project: Project, providers: Providers, opts: { assetId: string; type?: RigType; provider?: ProviderName; timeoutSec?: number }): Promise<OpResult> {
  const { asset, record } = await assetModel(project, opts.assetId);
  const type = opts.type ?? (asset.kind === 'character' ? 'humanoid' : 'other');
  const provider = providers.choose(project, 'rig', opts.provider);
  const glb = fs.readFileSync(modelPath(project, asset, record));
  if (provider instanceof FalClient && type !== 'humanoid') throw new Error("Meshy (through fal) rigs humanoids only. Use provider 'ludo' for a quadruped or another body.");
  const usage =
    provider instanceof FalClient
      ? { amount: MESHY_RIG_USD, unit: 'usd' as const, usd: MESHY_RIG_USD, estimated: true, note: `${MESHY_RIG_ENDPOINT}: list price` }
      : { amount: LUDO_RIG_CREDITS, unit: 'credits' as const };
  return runOp(project, providers, {
    asset,
    provider,
    op: 'rig_model',
    kind: 'rig',
    estimate: usage,
    timeoutSec: opts.timeoutSec ?? 600,
    affectsExport: false,
    note: `${type} rig of ${record.file}`,
    extra: { rig: { type } },
    submit: async () => {
      if (provider instanceof FalClient) {
        const sub = await provider.run(MESHY_RIG_ENDPOINT, { model_url: `data:model/gltf-binary;base64,${glb.toString('base64')}`, skeleton_template: 'mixamo', height_meters: 1.7 });
        return { ...sub, usage };
      }
      if (provider instanceof LudoClient) {
        // the named humanoid template, with Mixamo's names (Atelier's bone maps know them); anything else the general rig
        return provider.rigModel({ model: glb, rigType: type === 'humanoid' ? 'humanoid_template' : 'general', jointNaming: 'mixamo' });
      }
      throw new Error(`${provider.name} can't rig`);
    },
  });
}

/** A finished rig: the rigged GLB into models/, its bones mapped to VRM's */
export async function importRig(project: Project, provider: Provider, assetId: string, op: PendingOp, jobs: JobState[]): Promise<string[]> {
  const payload = provider.jobPayload(jobs[0]) as Record<string, unknown>;
  let glb: Buffer;
  if (provider instanceof LudoClient) {
    const url = typeof payload?.model_url === 'string' ? payload.model_url : undefined;
    if (!url) return [`${op.id}: Ludo returned no rigged model`];
    glb = await provider.download(url);
  } else if (provider instanceof FalClient) {
    const file = glbOf(payload);
    if (!file) return [`${op.id}: Meshy returned no rigged GLB`];
    glb = await provider.download(file.url);
  } else return [`${op.id}: ${provider.name} can't rig`];
  const dir = modelsDir(project, assetId);
  fs.mkdirSync(dir, { recursive: true });
  const rel = `models/rig-${op.id}.glb`;
  fs.writeFileSync(path.join(project.assetDir(assetId), rel), glb);
  const type = op.rig?.type ?? 'humanoid';
  const asset = project.asset(assetId);
  const record = modelOf(project, asset)!;
  const { rig, warnings } = await rigRecordFor(project, asset, record, rel, { genId: op.id, type, source: `${provider.name}:${provider instanceof FalClient ? 'meshy' : type === 'humanoid' ? 'humanoid_template' : 'general'}` });
  project.saveAsset({
    ...asset,
    model: { ...record, rig },
    ...(record.rig ? { modelHistory: archiveModel(asset, record) } : {}),
  });
  return warnings;
}

/**
 * A rig's record from its GLB: its bones mapped to VRM's, and its own front
 * measured. rig_model's import, and a model that came back rigged (Ludo's
 * create3DModel { rig: true }, Phase 14), both make one.
 */
export async function rigRecordFor(
  project: Project,
  asset: AssetRecord,
  record: ModelRecord,
  rel: string,
  opts: { genId: string; type: RigType; source: string }
): Promise<{ rig: NonNullable<ModelRecord['rig']>; warnings: string[] }> {
  const L = await loadRigFile(path.join(project.assetDir(asset.id), rel));
  const warnings: string[] = [];
  if (opts.type === 'humanoid' && !L.humanoid) warnings.push(`${opts.genId}: the rig's bones weren't all recognised as a humanoid's (${REQUIRED.filter(b => L.map[b] === undefined).join(', ')} missing), so library motions can't play on it; its clips can.`);
  if (!L.rig.skins.length) warnings.push(`${opts.genId}: the GLB came back with no skin: nothing will move.`);
  const bones = Object.fromEntries(Object.entries(L.map).map(([b, n]) => [b, L.rig.nodes[n].name]));
  // the rigged mesh faces its own way: measured now, so its sheet and every render face s
  const front = await measureRigFront(project, asset, record, L);
  if (front.yaw !== record.front.yaw) warnings.push(`${opts.genId}: the rigged mesh faces another way from the model (its front ${front.yaw}°, measured from its ${front.how === 'skeleton' ? 'skeleton' : 'silhouette'}; the model's ${record.front.yaw}°): each is turned by its own front. If the rig sheet faces the wrong way, set model.rig.front { yaw, source: 'human' } with asset_update.`);
  return {
    rig: {
      file: rel,
      source: opts.source,
      type: opts.type,
      genId: opts.genId,
      humanoid: L.humanoid,
      bones,
      joints: jointNodes(L.rig).length,
      front: { yaw: front.yaw, source: 'measured', ...(front.how === 'silhouette' ? { against: record.front.yaw } : {}) },
      clips: [],
    },
    warnings,
  };
}


// -----------------------------------------------------------------------------
// model_clip: Ludo's presets and prompted motions, on the rigged model
// -----------------------------------------------------------------------------

export type ClipOptions = {
  assetId: string;
  /** a Ludo animation preset id (motion_presets lists them), retargeted onto the rig */
  preset?: string;
  /** or a motion in words, made for this rig (several candidates) */
  prompt?: string;
  name?: string;
  mirror?: boolean;
  inPlace?: boolean;
  /** prompt: how many candidates (1–8, default 2) */
  variants?: number;
  loop?: boolean;
  timeoutSec?: number;
};

export async function addModelClip(project: Project, providers: Providers, opts: ClipOptions): Promise<OpResult> {
  const asset = project.asset(opts.assetId);
  const { rig } = requireRig(project, asset);
  if (!opts.preset === !opts.prompt) throw new Error('Give a preset (motion_presets) or a prompt.');
  const ludo = providers.choose(project, 'animate-model');
  if (!(ludo instanceof LudoClient)) throw new Error('Clips come from Ludo.');
  const glb = fs.readFileSync(path.resolve(project.assetDir(asset.id), rig.file));
  const name = opts.name ?? (opts.preset ?? opts.prompt!).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
  if (rig.clips.some(c => c.name === name || c.name.startsWith(`${name}-`))) throw new Error(`The model already has a clip "${name}". Pass another name.`);
  return runOp(project, providers, {
    asset,
    provider: ludo,
    op: 'model_clip',
    kind: 'clip',
    estimate: { amount: LUDO_CLIP_CREDITS, unit: 'credits' },
    timeoutSec: opts.timeoutSec ?? 600,
    affectsExport: false,
    note: `clip ${name}: ${opts.preset ? `preset ${opts.preset}` : `"${opts.prompt}"`}`,
    extra: { clip: { name, preset: opts.preset, prompt: opts.prompt, loop: opts.loop ?? !!opts.preset } },
    submit: () =>
      opts.preset
        ? ludo.animate3DPreset({ model: glb, presetId: opts.preset, mirror: opts.mirror, inPlace: opts.inPlace })
        : ludo.animate3D({ model: glb, prompt: opts.prompt!, numVariants: opts.variants ?? 2, loop: opts.loop }),
  });
}

/** A finished clip job: each animation-only GLB into models/clips/, listed on the rig */
export async function importClips(project: Project, provider: Provider, assetId: string, op: PendingOp, jobs: JobState[]): Promise<string[]> {
  if (!(provider instanceof LudoClient) || !op.clip) return [`${op.id}: not a clip job`];
  const payload = provider.jobPayload(jobs[0]) as { animations?: { glb_url?: string; clip_name?: string; preview_url?: string }[] };
  const list = payload?.animations ?? [];
  if (!list.length) return [`${op.id}: Ludo returned no animations`];
  const dir = path.join(modelsDir(project, assetId), 'clips');
  fs.mkdirSync(dir, { recursive: true });
  const warnings: string[] = [];
  const added: NonNullable<ModelRecord['rig']>['clips'] = [];
  for (const [k, a] of list.entries()) {
    if (!a.glb_url) continue;
    const name = list.length > 1 ? `${op.clip.name}-${k + 1}` : op.clip.name;
    const rel = `models/clips/${op.id}-${k + 1}.glb`;
    fs.writeFileSync(path.join(project.assetDir(assetId), rel), await provider.download(a.glb_url));
    if (a.preview_url) {
      try {
        saveSource(project, assetId, op.id, `preview-${k + 1}.mp4`, await provider.download(a.preview_url));
      } catch {
        // the preview is a nicety
      }
    }
    try {
      const clip = loadClip(path.join(project.assetDir(assetId), rel));
      added.push({ name, file: rel, ...(op.clip.preset ? { preset: op.clip.preset } : { prompt: op.clip.prompt }), frames: clip.frames, fps: clip.fps, loop: op.clip.loop, genId: op.id });
    } catch (e) {
      warnings.push(`${name}: the clip came back but can't be read: ${e instanceof Error ? e.message : e}`);
    }
  }
  const asset = project.asset(assetId);
  const record = modelOf(project, asset)!;
  project.saveAsset({ ...asset, model: { ...record, rig: { ...record.rig!, clips: [...record.rig!.clips, ...added] } } });
  if (list.length > 1) warnings.push(`${list.length} candidates came back (${added.map(c => c.name).join(', ')}): compare them (the sheet, or the Model page's Rig card) and keep one with model_clip_pick { keep }.`);
  return warnings;
}

/** A clip's candidates: the clips made by the same call (a prompted motion returns several) */
export function clipCandidates(project: Project, assetId: string, name: string): string[] {
  const clips = modelOf(project, project.asset(assetId))?.rig?.clips ?? [];
  const clip = clips.find(c => c.name === name);
  if (!clip) throw new Error(`"${assetId}"'s model has no clip "${name}" (it has: ${clips.map(c => c.name).join(', ') || 'none'}).`);
  return clip.genId ? clips.filter(c => c.genId === clip.genId).map(c => c.name) : [clip.name];
}

/**
 * Keep one of a prompted clip's candidates (Phase 18 step 6): it takes the
 * name the call was given (wave-2 becomes wave, or `as`), and the others
 * leave the clip list (their GLBs stay in models/clips/). Free.
 */
export function pickClip(project: Project, opts: { assetId: string; keep: string; as?: string; drop?: boolean }): { kept: string; dropped: string[]; orphaned: string[] } {
  const asset = project.asset(opts.assetId);
  const record = modelOf(project, asset);
  const clips = record?.rig?.clips ?? [];
  const group = clipCandidates(project, asset.id, opts.keep);
  const others = group.filter(n => n !== opts.keep);
  const base = opts.as ?? (others.length ? opts.keep.replace(/-\d+$/, '') : opts.keep);
  if (!/^[a-z0-9][a-z0-9-_]*$/.test(base)) throw new Error(`"${base}" isn't a clip name: lowercase letters, digits, - and _.`);
  const drop = opts.drop ?? true;
  const taken = clips.find(c => c.name === base && c.name !== opts.keep && !(drop && others.includes(c.name)));
  if (taken) throw new Error(`The model already has a clip "${base}". Pass another name (as).`);
  const used = Object.entries(asset.animations).filter(([, a]) => a.rendered?.clip && (a.rendered.clip === opts.keep || (drop && others.includes(a.rendered.clip)))).map(([n]) => n);
  project.replaceAsset(
    asset.id,
    a => {
      const rig = a.model!.rig!;
      rig.clips = rig.clips.filter(c => !(drop && others.includes(c.name))).map(c => (c.name === opts.keep ? { ...c, name: base } : c));
      for (const n of used) if (a.animations[n].rendered?.clip === opts.keep) a.animations[n].rendered!.clip = base;
    },
    'model_clip_pick'
  );
  // animations drawn from a dropped candidate keep their frames, but can't be drawn again from it
  const orphaned = drop ? Object.entries(asset.animations).filter(([, a]) => a.rendered?.clip && others.includes(a.rendered.clip)).map(([n]) => n) : [];
  return { kept: base, dropped: drop ? others : [], orphaned };
}

/** Every candidate of a clip side by side: one row each, from one direction */
export async function candidatesSheet(project: Project, assetId: string, name: string, opts: { direction?: string; count?: number } = {}): Promise<Buffer> {
  const names = clipCandidates(project, assetId, name);
  const asset = project.asset(assetId);
  const { loaded: L, front, gamma } = await assetRig(project, asset);
  const { contactSheet } = await import('../image/sheet.js');
  const direction = opts.direction ?? (asset.directions.includes('se') ? 'se' : 's');
  const count = opts.count ?? 8;
  const rows = [];
  for (const clip of names) {
    const perf = performanceOf(project, asset, { clip, copy: false });
    const frames = [];
    for (let i = 0; i < count; i++) {
      const f = frameAt(perf, perf.loop ? i / count : i / Math.max(1, count - 1));
      frames.push(await passPng(renderPosed(L, perf.pose(L, f), directionView(project, asset, direction), restFrame(L, 128), { passes: ['lit'], frontYaw: front, gamma, supersample: 2, light: lightVector(project.styleGuide().light.direction) }).lit!));
    }
    rows.push({ label: clip, frames, captions: frames.map((_, i) => `${i + 1}`) });
  }
  return contactSheet(rows, { smooth: true, title: `${assetId}: ${names.length} candidate(s), from ${direction}` });
}

// -----------------------------------------------------------------------------
// animate_from_model
// -----------------------------------------------------------------------------

export type ModelAnimateOptions = {
  assetId: string;
  /** a library motion */
  motion?: string;
  /** or one of the model's clips */
  clip?: string;
  /** the name on the asset (default: the motion's or the clip's; 'stand' for a rest-pose still) */
  animation?: string;
  directions?: string[] | string;
  /** direct and pixel: rendered (free); video: the render as Ludo's transfer-motion guide; keypoints: PixelLab from the rig's joints; ludo (Phase 21): Ludo renders the rig playing a preset or clip in a Directional Sprites style */
  output?: 'direct' | 'pixel' | 'video' | 'keypoints' | 'ludo';
  /** ludo: a Ludo preset (motion_presets) retargeted onto the rig, in place of a clip */
  preset?: string;
  /** ludo: the preset played on the other side */
  mirror?: boolean;
  /** ludo: a Directional Sprites style and its settings */
  style?: string;
  styleParams?: Record<string, unknown>;
  perspective?: LudoViewPerspective;
  /** direct and pixel: frames to render (1: a still, at `at`; with no motion or clip, the rest pose). video: the most frames Ludo may return */
  frames?: number;
  /** a still's point through the motion or clip, 0–1 (frames: 1) */
  at?: number;
  fps?: number;
  supersample?: number;
  provider?: ProviderName;
  timeoutSec?: number;
  videoFormat?: 'mp4' | 'gif';
  /** video: extra instructions for Ludo (QA: "both forearms held out in front at waist height" kept a carry's arms forward) */
  prompt?: string;
  /** video: the still pose to start from (default 'stand') */
  fromAnimation?: string;
  /** video: seconds Ludo draws (default: the performance's own length, so one cycle comes back) */
  duration?: number;
  /** video: Ludo's model (ignis, ignis-pixel, hydra; forge and forge-pixel are legacy) */
  model?: 'ignis' | 'ignis-pixel' | 'forge' | 'forge-pixel' | 'hydra';
  /** paid outputs refuse a loop whose seam jumps more than 1.5 steps unless this is set */
  acceptSeam?: boolean;
  /** video: a guide whose length Ludo's model doesn't take (hydra: 3-5 s) is played slowed to the nearest one it does, in memory */
  fitDuration?: boolean;
  /** video: after import, compare each direction's figure with its stand and redraw the ones whose head came back small */
  qa?: { minHeadRatio?: number; retries?: number };
};

/** The model's own render through a performance, lit, as video frames for one direction */
export async function performanceFrames(
  project: Project,
  asset: AssetRecord,
  perf: Performance,
  direction: string,
  /** seconds: play the performance over this long instead of its own length, an in-memory retime (fitDuration), never saved as a motion */
  opts: { size?: number; fps?: number; maxSeconds?: number; seconds?: number } = {}
): Promise<{ frames: Buffer[]; fps: number; seconds: number }> {
  const { loaded: L, front, gamma } = await assetRig(project, asset);
  const size = opts.size ?? 384;
  const fps = opts.fps ?? 12;
  const seconds = Math.min(opts.maxSeconds ?? 4, perf.seconds);
  // a retime shows the same stretch of the performance over more (or fewer) frames
  const count = Math.max(2, Math.round((opts.seconds ?? seconds) * fps));
  const view = directionView(project, asset, direction);
  const origin = { x: size / 2, y: size * 0.85 };
  const scale = (size * 0.7) / Math.max(L.size[1], 1e-6);
  const frames: Buffer[] = [];
  for (let i = 0; i < count; i++) {
    const f = (i / count) * perf.fps * seconds;
    const r = renderPosed(L, perf.pose(L, f), view, { width: size, height: size, scale, origin }, { passes: ['lit'], frontYaw: front, gamma, supersample: 2, light: lightVector(project.styleGuide().light.direction) });
    // on white: a video has no alpha
    frames.push(await passPng(r.lit!));
  }
  const flat = await Promise.all(frames.map(f => sharp(f).flatten({ background: '#ffffff' }).png().toBuffer()));
  return { frames: flat, fps, seconds: count / fps };
}

export async function animateFromModel(project: Project, providers: Providers, opts: ModelAnimateOptions): Promise<OpResult & { notes: string[] }> {
  const loaded = await assetRig(project, project.asset(opts.assetId));
  if (opts.output === 'ludo') {
    if (opts.motion) throw new Error("output ludo plays a Ludo preset (preset) or one of the rig's clips (clip) on the model; a library motion plays with output direct, pixel or video.");
    const directions = typeof opts.directions === 'string' ? undefined : opts.directions;
    if (typeof opts.directions === 'string') throw new Error('output ludo draws the 8 compass directions; give them as a list.');
    const r = await ludoSheetsFromModel(project, providers, { ...opts, directions, animation: opts.animation ?? opts.preset ?? opts.clip ?? 'anim' }, loaded.front);
    return { ...r, notes: [] };
  }
  if (opts.preset) throw new Error('preset is for output ludo (Ludo renders the rig playing it); for the other outputs, put the preset on the rig as a clip first (model_clip { preset }).');
  const output = opts.output ?? (() => {
    const d = defaultOutput(project);
    return d === 'redraw' ? 'video' : d;
  })();
  const notes: string[] = [];
  const still = !opts.motion && !opts.clip;
  if (still && (output === 'video' || output === 'keypoints')) throw new Error(`A ${output} needs a motion or a clip; a still of the rig (frames: 1, its rest pose or a pose at \`at\`) renders with output direct or pixel.`);
  if (still && (opts.frames ?? 1) !== 1) throw new Error('Without a motion or a clip there is only the rest pose: pass frames: 1 (or leave it out), or give a motion.');
  const perf = still ? undefined : performanceOf(project, project.asset(opts.assetId), { motion: opts.motion, clip: opts.clip });
  const name = opts.animation ?? perf?.id ?? 'stand';
  // a loop that jumps at its seam: paid outputs refuse it before anything is sent, free ones warn
  const seam = perf?.kind === 'motion' ? checkSeam(perf.motion, { paid: output === 'video' || output === 'keypoints', accept: opts.acceptSeam }) : undefined;
  if (seam) notes.push(seam);

  if (output === 'keypoints') {
    if (perf!.kind !== 'motion') throw new Error("PixelLab's keypoints are a humanoid's: give a library motion, not a clip.");
    if (!loaded.loaded.humanoid) throw new Error("The rig isn't a humanoid's, so it has no PixelLab keypoints.");
    // the body comes from the rigged model, so the keypoints move as it does
    const asset = project.asset(opts.assetId);
    if (asset.rig?.body?.source !== 'sam3d') {
      const ws = project.styleGuide().resolution.workingScale;
      const body = bodyFromRig(loaded.loaded, (await rigScale(project, asset, loaded.loaded)) * ws);
      project.editAsset(asset.id, { rig: { body: null } }, 'body_estimate');
      project.editAsset(asset.id, { rig: { body } }, 'body_estimate');
      notes.push(`Measured ${asset.id}'s body from its rigged model (hips ${body.hipHeight} px up).`);
    }
    const { animateFromSkeleton } = await import('./rig.js');
    const r = await animateFromSkeleton(project, providers, {
      assetId: opts.assetId,
      motion: perf!.id,
      as: name,
      directions: typeof opts.directions === 'string' ? undefined : opts.directions,
      frames: opts.frames,
      fps: opts.fps,
      provider: opts.provider,
      timeoutSec: opts.timeoutSec,
      acceptSeam: true,
    });
    return { ...r, notes };
  }

  if (output === 'video') {
    const { animateTransferMotion } = await import('./ops.js');
    const asset = project.asset(opts.assetId);
    const p = perf!;
    const r = await animateTransferMotion(project, providers, {
      assetId: opts.assetId,
      animation: name,
      directions: typeof opts.directions === 'string' ? undefined : opts.directions,
      fps: opts.fps,
      timeoutSec: opts.timeoutSec,
      videoFormat: opts.videoFormat,
      framesFor: (direction, o) => performanceFrames(project, asset, p, direction, { seconds: o?.seconds }),
      cycleSeconds: p.loop ? p.seconds : undefined,
      guideSeconds: Math.max(2, Math.round(Math.min(4, p.seconds) * 12)) / 12,
      label: `model:${p.kind}:${p.id}`,
      prompt: opts.prompt,
      fromAnimation: opts.fromAnimation,
      duration: opts.duration,
      fitDuration: opts.fitDuration,
      model: opts.model,
      frames: opts.frames,
      qa: opts.qa,
    });
    // the motion's foot plants, on the frames Ludo returned (QA 7.4: a redraw kept the old animation's contacts)
    const drawn = project.asset(asset.id);
    const count = r.done.length && !r.pending.length ? Math.max(0, ...drawn.directions.map(d => project.listFrameFiles(asset.id, 'raw', name, d).length)) : 0;
    const contacts = count > 1 ? p.contacts(count) : [];
    if (contacts.length) project.updateAsset(asset.id, { animations: { [name]: { contacts } } });
    else if (drawn.animations[name]?.contacts) project.updateAsset(asset.id, { animations: { [name]: { contacts: null } } });
    if (r.done.length && !r.pending.length) {
      const hands = await qaHands(project, project.asset(asset.id), name);
      notes.push(...hands.flatMap(h => h.issues.map(i => `${i.where}: ${i.message}`)));
    }
    return { ...r, notes };
  }

  // direct and pixel: rendered frames, one scale for every direction and frame
  const { asset, directions } = targetDirections(project, project.asset(opts.assetId), opts.directions);
  if (!directions.length) throw new Error('Nothing to render: every direction asked for is a flip of another.');
  const { record, loaded: L, front, gamma } = await assetRig(project, asset);
  const fps = opts.fps ?? 10;
  const frames = still ? 1 : Math.max(1, Math.min(64, opts.frames ?? (Math.round(perf!.seconds * fps) || 2)));
  const at = frames === 1 ? (opts.at ?? 0) : undefined;
  const scale = await rigScale(project, asset, L);
  const frame = assetFrame(project, asset, scale);
  const supersample = opts.supersample ?? (output === 'pixel' ? 3 : defaultSupersample(project));
  const warnings: string[] = [];
  const clipped = new Set<string>();
  const poseAt = (i: number) => {
    if (!perf) return L.restWorlds;
    if (at !== undefined) return perf.pose(L, frameAt(perf, at));
    const f = perf.kind === 'motion' ? spriteFrameTime(perf.motion, i, frames) : (perf.loop ? i / frames : i / Math.max(1, frames - 1)) * perf.span;
    return perf.pose(L, f);
  };
  // held items (Phase 19): each its own layer, <animation>-<item>, drawn over the body frame for frame
  const held = await heldItems(project, asset, L);
  const layerName = (item: string) => `${name}-${item}`;
  for (const h of held) if (asset.animations[layerName(h.name)] && !asset.animations[layerName(h.name)].layer) throw new Error(`"${layerName(h.name)}" is an animation of its own: name the held item or the animation differently.`);
  const unseen = new Set(held.map(h => h.name));
  for (const d of directions) {
    const view = directionView(project, asset, d);
    const out: Buffer[] = [];
    const layers: Buffer[][] = held.map(() => []);
    for (let i = 0; i < frames; i++) {
      const worlds = poseAt(i);
      const r = renderPosed(L, worlds, view, frame, { passes: ['colour'], frontYaw: front, gamma, supersample });
      if (touchesEdge(r.colour!)) clipped.add(d);
      out.push(await passPng(r.colour!));
      for (const [k, h] of held.entries()) {
        const layer = heldLayer(L, held, k, worlds, view, frame, { frontYaw: front, gamma, supersample });
        if (layer.visible) unseen.delete(h.name);
        layers[k].push(await passPng(layer.image));
      }
    }
    project.writeFrames(asset.id, 'raw', name, d, out);
    for (const [k, h] of held.entries()) project.writeFrames(asset.id, 'raw', layerName(h.name), d, layers[k]);
  }
  if (unseen.size) warnings.push(`${[...unseen].join(', ')}: never in sight (hidden by the body, or off the canvas). Check its bone, offset and rotation with model_hold.`);
  if (clipped.size) warnings.push(`${[...clipped].join(', ')}: the character reaches the edge of the canvas in some frames and is cut off. Make the canvas bigger, or move the pivot.`);
  ensureAnimation(project, asset.id, name, frames);
  const contacts = perf && frames > 1 ? perf.contacts(frames) : [];
  const spec = project.asset(asset.id).animations[name];
  const label = perf ? `model:${perf.kind}:${perf.id}` : 'model:rest';
  project.updateAsset(asset.id, {
    animations: {
      [name]: {
        frames,
        fps: frames === 1 ? 1 : fps,
        mode: perf?.loop && frames > 1 ? 'repeat' : frames === 1 ? 'repeat' : 'play-once-and-stop',
        action: label,
        ...(contacts.length ? { contacts } : spec?.contacts ? { contacts: null } : {}),
        rendered: { directions, output, scale, model: record.rig!.file, rig: true, ...(perf ? { [perf.kind]: perf.id } : {}), ...(at !== undefined && perf ? { at } : {}) },
      },
    },
  });
  await applyMirror(project, project.asset(asset.id), 'raw', name);
  // each layer times as the body does, placed by the render as it is (so normalising doesn't move it)
  for (const h of held) {
    const spec = project.asset(asset.id).animations[name];
    ensureAnimation(project, asset.id, layerName(h.name), frames);
    project.updateAsset(asset.id, { animations: { [layerName(h.name)]: { frames: spec.frames, fps: spec.fps, mode: spec.mode, action: `held ${h.name}`, ...(spec.contacts ? { contacts: spec.contacts } : {}), rendered: spec.rendered, layer: { of: name, item: h.name } } } });
    await applyMirror(project, project.asset(asset.id), 'raw', layerName(h.name));
  }
  if (output === 'pixel' && !project.asset(asset.id).pixelate) {
    const { defaultPixelSize } = await import('./pixelate.js');
    project.editAsset(asset.id, { pixelate: { pixelSize: defaultPixelSize(asset) } }, 'pixelate');
    notes.push(`Gave ${asset.id} a pixelate recipe (${defaultPixelSize(asset)} px cells).`);
  }
  project.record({
    assetId: asset.id,
    op: 'animate_from_model',
    note: `${name}: ${perf ? `${perf.kind} ${perf.id}` : 'rest pose'}${at !== undefined && perf ? ` at ${at}` : ''} on ${record.rig!.file}, ${directions.join(', ')} × ${frames} frame${frames === 1 ? '' : 's'} (${output})`,
    outputs: directions.map(d => project.rel(project.stageDir(asset.id, 'raw', name, d))),
  });
  return { ...mergeResults(asset.id, [{ assetId: asset.id, done: [], pending: [], warnings }]), notes };
}

// -----------------------------------------------------------------------------
// Hands check (QA round, 22 Nov 2026): a carry drawn with the arms down
// -----------------------------------------------------------------------------

/** Where the rig's hands and figure land in a render: hand points, and the figure's box and thigh line, in px */
function rigLandmarks(L: LoadedRig, worlds: Float64Array[], view: View & { yaw: number }, frame: Frame, front: number) {
  const r = projectRigJoints(L, worlds, view, frame, front, ['leftHand', 'rightHand']);
  return { hands: (['leftHand', 'rightHand'] as const).filter(h => r.points[h]).map(h => r.points[h]!), figure: r.figure, mask: r.mask };
}

/**
 * The rig's joints (VRM bone names) as they land in a render of a pose, with z
 * (towards the camera is larger), and the rendered figure's box and thigh line:
 * the hands check, a kit's head anchors and posed stills (Phase 13) map them onto
 * a drawn frame through the two figures' boxes.
 */
export function projectRigJoints(L: LoadedRig, worlds: Float64Array[], view: View & { yaw: number }, frame: Frame, front: number, bones: readonly string[]) {
  const camera = viewCamera({ ...view, width: frame.width, height: frame.height, scale: frame.scale, origin: frame.origin, radius: L.radius * 1.5 });
  const model = multiply(frontMatrix(front), translation(L.ground[0], L.ground[1], L.ground[2]));
  const toClip = multiply(camera.viewProjection, model);
  const toView = multiply(camera.view, model);
  const project2d = (w: Float64Array) => {
    const [x, y, , q] = transformPoint(toClip, [w[12], w[13], w[14]]);
    const iw = q > 1e-9 ? 1 / q : 1;
    const z = transformPoint(toView, [w[12], w[13], w[14]])[2];
    return { x: ((x * iw + 1) / 2) * frame.width, y: ((1 - y * iw) / 2) * frame.height, z };
  };
  const points: Record<string, { x: number; y: number; z: number } | undefined> = {};
  for (const b of bones) points[b] = L.map[b] !== undefined ? project2d(worlds[L.map[b]]) : undefined;
  const mask = renderPosed(L, worlds, view, frame, { passes: ['mask'], frontYaw: front }).mask!;
  return { points, figure: figureOf(mask), mask };
}

/** A figure's box and thigh line in a drawn frame, as projectRigJoints gives the rig's */
export const figureOfImage = (img: { width: number; height: number; data: ArrayLike<number> }) => figureOf(img);

/** How far a figure reaches left and right of its centre line in a band of rows, in px (undefined when the band is empty) */
function reachAt(img: { width: number; height: number; data: ArrayLike<number> }, cx: number, top: number, bottom: number): { left: number; right: number } | undefined {
  let min = Infinity, max = -Infinity;
  for (let y = Math.max(0, Math.round(top)); y <= Math.min(img.height - 1, Math.round(bottom)); y++) {
    for (let x = 0; x < img.width; x++) {
      if (img.data[(y * img.width + x) * 4 + 3] <= 64) continue;
      if (x < min) min = x;
      if (x > max) max = x;
    }
  }
  return max < 0 ? undefined : { left: cx - min, right: max + 1 - cx };
}

/** A front or back view's figure may lean one side this much more than the rig at the hands' height (a share of its height) */
export const HANDS_ASYMMETRY_WARN = 0.08;

/** A figure's box and the centre of its thighs (rows 55–75% down), which a drawing's arms don't move */
function figureOf(img: { width: number; height: number; data: ArrayLike<number> }) {
  let top = img.height, bottom = -1;
  for (let y = 0; y < img.height; y++) for (let x = 0; x < img.width; x++) {
    if (img.data[(y * img.width + x) * 4 + 3] <= 64) continue;
    if (y < top) top = y;
    if (y > bottom) bottom = y;
  }
  if (bottom < 0) return undefined;
  const h = bottom - top + 1;
  let sum = 0, n = 0;
  for (let y = Math.round(top + 0.55 * h); y <= Math.round(top + 0.75 * h); y++) for (let x = 0; x < img.width; x++) {
    if (img.data[(y * img.width + x) * 4 + 3] > 64) {
      sum += x;
      n++;
    }
  }
  return { top, bottom, height: h, cx: n ? sum / n : img.width / 2 };
}

export type HandsReport = { animation: string; direction: string; frames: number; held: number; issues: { level: 'warn'; where: string; message: string }[] };

/**
 * When the motion holds the hands forward (on average a fifth of a hip height
 * ahead of the hips, both hands), each side-on drawn frame should have
 * something where the rig's hands project. Seen live: a carry-walk drawn with
 * the arms at the sides passed every other check. Facing the camera or away,
 * the figure at the hands' height should reach about as far each side of its
 * centre line as the rig does (Phase 11: one hand on the tummy and the other
 * held out sideways passed the side-on check). Free.
 */
export async function qaHands(project: Project, asset: AssetRecord, animation: string): Promise<HandsReport[]> {
  const spec = asset.animations[animation];
  const m = spec?.action?.match(/^model:motion:(.+)$/);
  if (!m || !asset.model?.rig?.humanoid) return [];
  let rig;
  try {
    rig = await assetRig(project, asset);
  } catch {
    return [];
  }
  const L = rig.loaded;
  if (!L.align || L.map.leftHand === undefined || L.map.rightHand === undefined) return [];
  let perf: Performance;
  try {
    perf = performanceOf(project, asset, { motion: m[1], copy: false });
  } catch {
    return [];
  }
  const A = L.align;
  const samples = 8;
  const ahead: number[] = [];
  for (let i = 0; i < samples; i++) {
    const w = perf.pose(L, frameAt(perf, i / samples));
    const hips = A.g([w[L.map.hips][12], w[L.map.hips][13], w[L.map.hips][14]]);
    for (const h of ['leftHand', 'rightHand'] as const) ahead.push((A.g([w[L.map[h]][12], w[L.map[h]][13], w[L.map[h]][14]])[2] - hips[2]) / A.hipHeight);
  }
  const forward = ahead.reduce((a, b) => a + b, 0) / ahead.length;
  if (forward < 0.2) return [];
  const reports: HandsReport[] = [];
  const size = 160;
  const frame = { width: size, height: size, origin: { x: size / 2, y: size * 0.85 }, scale: (size * 0.7) / Math.max(L.size[1], 1e-6) };
  for (const direction of asset.directions.filter(d => !(d in asset.mirror))) {
    const yaw = yawOf(direction);
    if (yaw === undefined) continue;
    const files = project.listFrameFiles(asset.id, 'raw', animation, direction);
    if (!files.length) continue;
    const view = directionView(project, asset, direction);
    // facing the camera (or away), forward hands lie over the body, so check both together: about symmetric round
    // the centre line, as the rig's are (QA 7.7: one hand on the tummy and the other held out sideways passed)
    if (Math.abs(Math.sin((yaw * Math.PI) / 180)) < 0.5) {
      let checked = 0;
      const leans: number[] = [];
      for (const [i, file] of files.entries()) {
        const img = await decode(file);
        const drawn = figureOf(img);
        const marks = rigLandmarks(L, perf.pose(L, frameAt(perf, i / files.length)), view, frame, rig.front);
        if (!drawn || !marks.figure || marks.hands.length < 2) continue;
        const fig = marks.figure;
        // only where the rig's own hands are about mirrored round its centre
        if (Math.abs(marks.hands[0].x - fig.cx + (marks.hands[1].x - fig.cx)) / fig.height > 0.1) continue;
        const handY = (marks.hands[0].y + marks.hands[1].y) / 2;
        const band = 0.06;
        const rigReach = reachAt(marks.mask, fig.cx, handY - band * fig.height, handY + band * fig.height);
        const k = drawn.height / fig.height;
        const y = drawn.bottom - (fig.bottom - handY) * k;
        const drawnReach = reachAt(img, drawn.cx, y - band * drawn.height, y + band * drawn.height);
        if (!rigReach || !drawnReach) continue;
        checked++;
        const lean = Math.abs(drawnReach.left - drawnReach.right) / drawn.height - Math.abs(rigReach.left - rigReach.right) / fig.height;
        if (lean > HANDS_ASYMMETRY_WARN) leans.push(lean);
      }
      const issues: HandsReport['issues'] = checked && leans.length > checked / 2
        ? [{ level: 'warn', where: `${animation}/${direction}`, message: `the motion holds both hands together in front, but in ${leans.length} of ${checked} frames the figure reaches out further on one side at hand height (by up to ${Math.round(Math.max(...leans) * 100)}% of its height): one arm may be held out to the side. Redraw with a prompt naming both hands (animate_from_model { prompt: "BOTH hands together in front of the tummy; neither arm reaches out to the side" }).` }]
        : [];
      reports.push({ animation, direction, frames: files.length, held: checked - leans.length, issues });
      continue;
    }
    let held = 0;
    for (const [i, file] of files.entries()) {
      const img = await decode(file);
      const drawn = figureOf(img);
      const marks = rigLandmarks(L, perf.pose(L, frameAt(perf, i / files.length)), view, frame, rig.front);
      if (!drawn || !marks.figure) continue;
      const k = drawn.height / marks.figure.height;
      const r = Math.max(1, Math.round(drawn.height * 0.025));
      const hit = marks.hands.some(p => {
        const x = Math.round(drawn.cx + (p.x - marks.figure!.cx) * k);
        const y = Math.round(drawn.bottom - (marks.figure!.bottom - p.y) * k);
        for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
          const px = x + dx, py = y + dy;
          if (px >= 0 && py >= 0 && px < img.width && py < img.height && img.data[(py * img.width + px) * 4 + 3] > 64) return true;
        }
        return false;
      });
      if (hit) held++;
    }
    const issues: HandsReport['issues'] = held < files.length / 2
      ? [{ level: 'warn', where: `${animation}/${direction}`, message: `the motion holds the hands forward, but only ${held} of ${files.length} frames have anything drawn there: the arms may be down. Redraw with a prompt saying where the arms are (animate_from_model { prompt }), or from a still already in the pose (fromAnimation).` }]
      : [];
    reports.push({ animation, direction, frames: files.length, held, issues });
  }
  return reports;
}

/** One rendered frame of an animation drawn from the rigged model: for normal maps, a pass at its view and pose */
export async function renderAnimatedFrame(project: Project, asset: AssetRecord, animation: string, direction: string, index: number, pass: Pass): Promise<PassImageOf | undefined> {
  const rendered = asset.animations[animation]?.rendered;
  if (!rendered || (!rendered.motion && !rendered.clip)) return undefined;
  const { record, loaded: L, front } = await assetRig(project, asset);
  if (record.rig?.file !== rendered.model) return undefined;
  const perf = performanceOf(project, asset, rendered.motion ? { motion: rendered.motion, copy: false } : { clip: rendered.clip });
  const frames = asset.animations[animation].frames;
  const f = rendered.at !== undefined ? frameAt(perf, rendered.at) : perf.kind === 'motion' ? spriteFrameTime(perf.motion, index, frames) : (perf.loop ? index / frames : index / Math.max(1, frames - 1)) * perf.span;
  const r = renderPosed(L, perf.pose(L, f), directionView(project, asset, direction), assetFrame(project, asset, rendered.scale), { passes: [pass], frontYaw: front, supersample: 2 });
  return r[pass];
}

type PassImageOf = NonNullable<RenderResult['colour']>;

export { cameraPitch, encodeVideo };

/** The rigged model through a motion or clip from several directions: a row each, `count` frames across it */
export async function performanceSheet(project: Project, assetId: string, opts: { motion?: string; clip?: string; directions?: string[]; count?: number; size?: number }): Promise<Buffer> {
  const asset = project.asset(assetId);
  const { record, loaded: L, front, gamma } = await assetRig(project, asset);
  const { contactSheet } = await import('../image/sheet.js');
  const directions = opts.directions ?? ['s', 'w', 'n', 'e'];
  const count = opts.count ?? 8;
  const size = opts.size ?? 128;
  const rows = [];
  if (!opts.motion && !opts.clip) {
    // the rest pose, from each direction
    const frames = [];
    for (const d of directions) frames.push(await passPng(renderPosed(L, L.restWorlds, directionView(project, asset, d), restFrame(L, size), { passes: ['lit'], frontYaw: front, gamma, supersample: 2, light: lightVector(project.styleGuide().light.direction) }).lit!));
    rows.push({ label: 'rest', note: `${record.rig!.source}, ${record.rig!.joints} joints${record.rig!.humanoid ? ', humanoid' : ''}, front ${front}°`, frames, captions: directions });
  } else {
    const perf = performanceOf(project, asset, { motion: opts.motion, clip: opts.clip, copy: false });
    for (const d of directions) {
      const frames = [];
      for (let i = 0; i < count; i++) {
        const f = frameAt(perf, perf.loop ? i / count : i / Math.max(1, count - 1));
        frames.push(await passPng(renderPosed(L, perf.pose(L, f), directionView(project, asset, d), restFrame(L, size), { passes: ['lit'], frontYaw: front, gamma, supersample: 2, light: lightVector(project.styleGuide().light.direction) }).lit!));
      }
      rows.push({ label: d, frames, captions: frames.map((_, i) => `${i + 1}`) });
    }
  }
  return contactSheet(rows, { smooth: true, title: `${asset.id}: ${opts.motion ?? opts.clip ?? 'rig'}` });
}

/** A square frame for the rig standing, with room to move */
function restFrame(L: LoadedRig, size: number): Frame {
  return { width: size, height: size, origin: { x: size / 2, y: size * 0.85 }, scale: (size * 0.62) / Math.max(L.size[1], L.size[0], L.size[2], 1e-6) };
}

/** render_model on the rigged model: a pose at a point through a motion or clip (0–1) */
export async function renderRigImages(project: Project, opts: { assetId: string; motion?: string; clip?: string; at?: number; direction?: string; yaw?: number; pitch?: number; passes?: Pass[]; size?: number; supersample?: number }): Promise<{ pass: Pass; png: Buffer }[]> {
  const asset = project.asset(opts.assetId);
  const { loaded: L, front, gamma } = await assetRig(project, asset);
  const perf = opts.motion || opts.clip ? performanceOf(project, asset, { motion: opts.motion, clip: opts.clip, copy: false }) : undefined;
  const worlds = perf ? perf.pose(L, frameAt(perf, opts.at ?? 0)) : L.restWorlds;
  const base = viewOf(project.styleGuide(), asset);
  const yaw = opts.yaw ?? (opts.direction ? yawOf(opts.direction) : 0);
  if (yaw === undefined) throw new Error(`Direction "${opts.direction}" has no yaw: pass yaw.`);
  const view = { ...base, ...(opts.pitch !== undefined ? { pitch: opts.pitch } : {}), yaw };
  const frame = opts.size ? restFrame(L, opts.size) : assetFrame(project, asset, await rigScale(project, asset, L));
  const passes = opts.passes ?? ['colour'];
  // with what it holds (Phase 19), to see where it sits
  const held = await heldItems(project, asset, L).catch(() => []);
  const r = renderWithHeld(L, held, worlds, view, frame, { passes, frontYaw: front, gamma, supersample: opts.supersample ?? defaultSupersample(project), light: lightVector(project.styleGuide().light.direction) });
  const out: { pass: Pass; png: Buffer }[] = [];
  for (const pass of passes) out.push({ pass, png: await shownPng(pass, r[pass]!) });
  return out;
}

// -----------------------------------------------------------------------------
// model_hold (Phase 19)
// -----------------------------------------------------------------------------

export type HoldOptions = { assetId: string; name: string; from?: string; bone?: string; grip?: V3; rotation?: V3; offset?: V3; length?: number; remove?: boolean };

/** Put another asset's model in the rigged model's hand (or take it away): kept on the model record, free */
export function setHeld(project: Project, opts: HoldOptions): ModelRecord['held'] {
  const asset = project.asset(opts.assetId);
  const record = modelOf(project, asset);
  if (!record?.rig) throw new Error(`"${asset.id}" isn't rigged yet: rig_model first.`);
  const others = (record.held ?? []).filter(h => h.name !== opts.name);
  let next = others;
  if (!opts.remove) {
    const before = record.held?.find(h => h.name === opts.name);
    const from = opts.from ?? before?.from;
    if (!from) throw new Error('Give `from`: the asset whose model is held.');
    if (!modelOf(project, project.asset(from))) throw new Error(`"${from}" has no model: generate_model on it first.`);
    next = [...others, HeldModel.parse({ ...before, name: opts.name, from, ...(opts.bone ? { bone: opts.bone } : {}), ...(opts.grip ? { grip: opts.grip } : {}), ...(opts.rotation ? { rotation: opts.rotation } : {}), ...(opts.offset ? { offset: opts.offset } : {}), ...(opts.length ? { length: opts.length } : {}) })];
  } else if (others.length === (record.held ?? []).length) throw new Error(`"${asset.id}" holds no "${opts.name}".`);
  // the frames already drawn don't change by themselves: animate_from_model draws the layers again
  project.replaceAsset(asset.id, a => void (next.length ? (a.model!.held = next) : delete a.model!.held), 'model_hold');
  return project.asset(asset.id).model!.held;
}

/** The rig holding its items, from four directions, at rest or posed (at, through a motion or clip) */
export async function heldSheet(project: Project, assetId: string, opts: { motion?: string; clip?: string; at?: number } = {}): Promise<Buffer> {
  const { contactSheet } = await import('../image/sheet.js');
  const frames: Buffer[] = [];
  const directions = ['s', 'w', 'n', 'e'];
  for (const direction of directions) {
    const [img] = await renderRigImages(project, { assetId, ...opts, direction, passes: ['lit'], size: 160, supersample: 2 });
    frames.push(img.png);
  }
  return contactSheet([{ label: opts.motion ?? opts.clip ?? 'rest', frames, captions: directions }], { smooth: true, title: `${assetId}: holding ${(modelOf(project, project.asset(assetId))?.held ?? []).map(h => h.name).join(', ') || 'nothing'}` });
}
