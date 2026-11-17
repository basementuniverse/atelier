import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import type { Project } from './project.js';
import type { Providers } from '../providers/registry.js';
import type { JobState, Provider } from '../providers/provider.js';
import type { PendingOp } from './db.js';
import type { ProviderName } from './env.js';
import type { AssetRecord, Body, Motion, ModelRecord } from './schema.js';
import { applyMirror, ensureAnimation, mergeResults, runOp, saveSource, type OpResult } from './pipeline.js';
import { assetModel, assetScale, defaultOutput, modelOf, modelsDir, targetDirections, touchesEdge } from './models.js';
import { assetFrame, defaultSupersample, directionView, lightVector, loadModel, modelPath, passPng, type Frame } from './render.js';
import { getMotion, plantedAt, poseAtFrame, spriteContacts, spriteFrameTime, useMotion } from './motions.js';
import { mapBones, normaliseName, restAlignment, type RestAlignment, type SourceBone, type SourceClip } from './retarget.js';
import { readGltfClip } from './importers.js';
import { cameraPitch } from './rig.js';
import { viewOf, type View } from './view.js';
import { yawOf } from './directions.js';
import { encodeVideo } from './mannequin.js';
import { LudoClient } from '../providers/ludo.js';
import { FalClient, glbOf } from '../providers/fal.js';
import { BONES, REQUIRED, defaultBody, mirrorName } from '../../web/render/humanoid.js';
import { loadRig, nodeWorlds, posedMeshes, restLocal, type Rig } from '../../web/render/skin.js';
import { compose, multiply, transformPoint, translation, viewCamera } from '../../web/render/camera.js';
import { frontMatrix, render, type Pass, type RenderResult, type Texture } from '../../web/render/raster.js';
import { IDENTITY, conj, mul, rotate, slerp, sub3, type Quat, type V3 } from '../../web/render/quat.js';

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

export async function assetRig(project: Project, asset: AssetRecord): Promise<{ record: ModelRecord; loaded: LoadedRig }> {
  const { record, rig } = requireRig(project, asset);
  const file = path.resolve(project.assetDir(asset.id), rig.file);
  return { record, loaded: await loadRigFile(file, rig.bones) };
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
export type Performance =
  | { kind: 'motion'; id: string; motion: Motion; frames: number; loop: boolean; seconds: number; pose: (L: LoadedRig, f: number) => Float64Array[]; contacts: (frames: number) => number[] }
  | { kind: 'clip'; id: string; clip: SourceClip; frames: number; loop: boolean; seconds: number; pose: (L: LoadedRig, f: number) => Float64Array[]; contacts: (frames: number) => number[] };

export function performanceOf(project: Project, asset: AssetRecord, opts: { motion?: string; clip?: string; copy?: boolean }): Performance {
  if (!opts.motion === !opts.clip) throw new Error('Give a library motion (motion) or one of the model\'s clips (clip).');
  if (opts.motion) {
    const motion = opts.copy === false ? getMotion(project, opts.motion).motion : useMotion(project, opts.motion);
    return {
      kind: 'motion',
      id: motion.id,
      motion,
      frames: motion.frames,
      loop: motion.loop,
      seconds: (motion.loop ? motion.frames : motion.frames - 1) / motion.fps,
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
    loop: entry.loop,
    seconds: (entry.loop ? clip.frames : clip.frames - 1) / clip.fps,
    pose: (L, f) => poseRigWithClip(L, clip, f, entry.loop),
    contacts: () => [],
  };
}

/** Render a posed rig at a view and frame: placed on the ground, turned to face s */
export function renderPosed(
  L: LoadedRig,
  worlds: Float64Array[],
  view: View & { yaw: number },
  frame: Frame,
  opts: { passes?: Pass[]; frontYaw?: number; supersample?: number; light?: number[] } = {}
): RenderResult {
  const meshes = posedMeshes(L.rig, worlds).map(m => ({ ...m, node: m.node }));
  const camera = viewCamera({ ...view, width: frame.width, height: frame.height, scale: frame.scale, origin: frame.origin, radius: L.radius * 1.5 });
  return render({ meshes }, camera, {
    passes: opts.passes ?? ['colour'],
    textures: L.textures,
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
    const view = viewOf(project.styleGuide());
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
  const L = await loadRigFile(path.join(project.assetDir(assetId), rel));
  const warnings: string[] = [];
  const type = op.rig?.type ?? 'humanoid';
  if (type === 'humanoid' && !L.humanoid) warnings.push(`${op.id}: the rig's bones weren't all recognised as a humanoid's (${REQUIRED.filter(b => L.map[b] === undefined).join(', ')} missing), so library motions can't play on it; its clips can.`);
  if (!L.rig.skins.length) warnings.push(`${op.id}: the GLB came back with no skin: nothing will move.`);
  const asset = project.asset(assetId);
  const record = modelOf(project, asset)!;
  const bones = Object.fromEntries(Object.entries(L.map).map(([b, n]) => [b, L.rig.nodes[n].name]));
  project.saveAsset({
    ...asset,
    model: {
      ...record,
      rig: { file: rel, source: `${provider.name}:${provider instanceof FalClient ? 'meshy' : type === 'humanoid' ? 'humanoid_template' : 'general'}`, type, genId: op.id, humanoid: L.humanoid, bones, joints: jointNodes(L.rig).length, clips: [] },
    },
  });
  return warnings;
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
  if (list.length > 1) warnings.push(`${list.length} candidates came back (${added.map(c => c.name).join(', ')}): look at them with render_model { clip } and keep the best (the others can stay).`);
  return warnings;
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
  /** the name on the asset (default: the motion's or the clip's) */
  animation?: string;
  directions?: string[] | string;
  /** direct and pixel: rendered (free); video: the render as Ludo's transfer-motion guide; keypoints: PixelLab from the rig's joints */
  output?: 'direct' | 'pixel' | 'video' | 'keypoints';
  frames?: number;
  fps?: number;
  supersample?: number;
  provider?: ProviderName;
  timeoutSec?: number;
  videoFormat?: 'mp4' | 'gif';
};

/** The model's own render through a performance, lit, as video frames for one direction */
export async function performanceFrames(project: Project, asset: AssetRecord, perf: Performance, direction: string, opts: { size?: number; fps?: number; maxSeconds?: number } = {}): Promise<{ frames: Buffer[]; fps: number }> {
  const { record, loaded: L } = await assetRig(project, asset);
  const size = opts.size ?? 384;
  const fps = opts.fps ?? 12;
  const seconds = Math.min(opts.maxSeconds ?? 4, perf.seconds);
  const count = Math.max(2, Math.round(seconds * fps));
  const view = directionView(project, direction);
  const origin = { x: size / 2, y: size * 0.85 };
  const scale = (size * 0.7) / Math.max(L.size[1], 1e-6);
  const frames: Buffer[] = [];
  for (let i = 0; i < count; i++) {
    const f = (i / count) * (perf.kind === 'motion' ? perf.motion.fps : perf.clip.fps) * seconds;
    const r = renderPosed(L, perf.pose(L, f), view, { width: size, height: size, scale, origin }, { passes: ['lit'], frontYaw: record.front.yaw, supersample: 2, light: lightVector(project.styleGuide().light.direction) });
    // on white: a video has no alpha
    frames.push(await sharp(await passPng(r.lit!)).flatten({ background: '#ffffff' }).png().toBuffer());
  }
  return { frames, fps };
}

export async function animateFromModel(project: Project, providers: Providers, opts: ModelAnimateOptions): Promise<OpResult & { notes: string[] }> {
  const loaded = await assetRig(project, project.asset(opts.assetId));
  const output = opts.output ?? (() => {
    const d = defaultOutput(project);
    return d === 'redraw' ? 'video' : d;
  })();
  const perf = performanceOf(project, project.asset(opts.assetId), { motion: opts.motion, clip: opts.clip });
  const name = opts.animation ?? perf.id;
  const notes: string[] = [];

  if (output === 'keypoints') {
    if (perf.kind !== 'motion') throw new Error("PixelLab's keypoints are a humanoid's: give a library motion, not a clip.");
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
      motion: perf.id,
      as: name,
      directions: typeof opts.directions === 'string' ? undefined : opts.directions,
      frames: opts.frames,
      fps: opts.fps,
      provider: opts.provider,
      timeoutSec: opts.timeoutSec,
    });
    return { ...r, notes };
  }

  if (output === 'video') {
    const { animateTransferMotion } = await import('./ops.js');
    const asset = project.asset(opts.assetId);
    const r = await animateTransferMotion(project, providers, {
      assetId: opts.assetId,
      animation: name,
      directions: typeof opts.directions === 'string' ? undefined : opts.directions,
      fps: opts.fps,
      timeoutSec: opts.timeoutSec,
      videoFormat: opts.videoFormat,
      framesFor: direction => performanceFrames(project, asset, perf, direction),
      label: `model:${perf.kind}:${perf.id}`,
    });
    return { ...r, notes };
  }

  // direct and pixel: rendered frames, one scale for every direction and frame
  const { asset, directions } = targetDirections(project, project.asset(opts.assetId), opts.directions);
  if (!directions.length) throw new Error('Nothing to render: every direction asked for is a flip of another.');
  const { record, loaded: L } = await assetRig(project, asset);
  const fps = opts.fps ?? 10;
  const frames = Math.max(2, Math.min(64, opts.frames ?? (Math.round(perf.seconds * fps) || 2)));
  const scale = await rigScale(project, asset, L);
  const frame = assetFrame(project, asset, scale);
  const supersample = opts.supersample ?? (output === 'pixel' ? 3 : defaultSupersample(project));
  const warnings: string[] = [];
  const clipped = new Set<string>();
  for (const d of directions) {
    const view = directionView(project, d);
    const out: Buffer[] = [];
    for (let i = 0; i < frames; i++) {
      const f = perf.kind === 'motion' ? spriteFrameTime(perf.motion, i, frames) : (perf.loop ? i / frames : i / Math.max(1, frames - 1)) * (perf.loop ? perf.clip.frames : perf.clip.frames - 1);
      const r = renderPosed(L, perf.pose(L, f), view, frame, { passes: ['colour'], frontYaw: record.front.yaw, supersample });
      if (touchesEdge(r.colour!)) clipped.add(d);
      out.push(await passPng(r.colour!));
    }
    project.writeFrames(asset.id, 'raw', name, d, out);
  }
  if (clipped.size) warnings.push(`${[...clipped].join(', ')}: the character reaches the edge of the canvas in some frames and is cut off. Make the canvas bigger, or move the pivot.`);
  ensureAnimation(project, asset.id, name, frames);
  const contacts = perf.contacts(frames);
  const spec = project.asset(asset.id).animations[name];
  project.updateAsset(asset.id, {
    animations: {
      [name]: {
        frames,
        fps,
        mode: perf.loop ? 'repeat' : 'play-once-and-stop',
        action: `model:${perf.kind}:${perf.id}`,
        ...(contacts.length ? { contacts } : spec?.contacts ? { contacts: null } : {}),
        rendered: { directions, output, scale, model: record.rig!.file, [perf.kind]: perf.id },
      },
    },
  });
  await applyMirror(project, project.asset(asset.id), 'raw', name);
  if (output === 'pixel' && !project.asset(asset.id).pixelate) {
    const { defaultPixelSize } = await import('./pixelate.js');
    project.editAsset(asset.id, { pixelate: { pixelSize: defaultPixelSize(asset) } }, 'pixelate');
    notes.push(`Gave ${asset.id} a pixelate recipe (${defaultPixelSize(asset)} px cells).`);
  }
  project.record({
    assetId: asset.id,
    op: 'animate_from_model',
    note: `${name}: ${perf.kind} ${perf.id} on ${record.rig!.file}, ${directions.join(', ')} × ${frames} frames (${output})`,
    outputs: directions.map(d => project.rel(project.stageDir(asset.id, 'raw', name, d))),
  });
  return { ...mergeResults(asset.id, [{ assetId: asset.id, done: [], pending: [], warnings }]), notes };
}

/** One rendered frame of an animation drawn from the rigged model: for normal maps, a pass at its view and pose */
export async function renderAnimatedFrame(project: Project, asset: AssetRecord, animation: string, direction: string, index: number, pass: Pass): Promise<PassImageOf | undefined> {
  const rendered = asset.animations[animation]?.rendered;
  if (!rendered || (!rendered.motion && !rendered.clip)) return undefined;
  const { record, loaded: L } = await assetRig(project, asset);
  if (record.rig?.file !== rendered.model) return undefined;
  const perf = performanceOf(project, asset, rendered.motion ? { motion: rendered.motion, copy: false } : { clip: rendered.clip });
  const frames = asset.animations[animation].frames;
  const f = perf.kind === 'motion' ? spriteFrameTime(perf.motion, index, frames) : (perf.loop ? index / frames : index / Math.max(1, frames - 1)) * (perf.loop ? perf.clip.frames : perf.clip.frames - 1);
  const r = renderPosed(L, perf.pose(L, f), directionView(project, direction), assetFrame(project, asset, rendered.scale), { passes: [pass], frontYaw: record.front.yaw, supersample: 2 });
  return r[pass];
}

type PassImageOf = NonNullable<RenderResult['colour']>;

export { cameraPitch, encodeVideo };

/** The rigged model through a motion or clip from several directions: a row each, `count` frames across it */
export async function performanceSheet(project: Project, assetId: string, opts: { motion?: string; clip?: string; directions?: string[]; count?: number; size?: number }): Promise<Buffer> {
  const asset = project.asset(assetId);
  const { record, loaded: L } = await assetRig(project, asset);
  const { contactSheet } = await import('../image/sheet.js');
  const directions = opts.directions ?? ['s', 'w', 'n', 'e'];
  const count = opts.count ?? 8;
  const size = opts.size ?? 128;
  const rows = [];
  if (!opts.motion && !opts.clip) {
    // the rest pose, from each direction
    const frames = [];
    for (const d of directions) frames.push(await passPng(renderPosed(L, L.restWorlds, directionView(project, d), restFrame(L, size), { passes: ['lit'], frontYaw: record.front.yaw, supersample: 2, light: lightVector(project.styleGuide().light.direction) }).lit!));
    rows.push({ label: 'rest', note: `${record.rig!.source}, ${record.rig!.joints} joints${record.rig!.humanoid ? ', humanoid' : ''}`, frames, captions: directions });
  } else {
    const perf = performanceOf(project, asset, { motion: opts.motion, clip: opts.clip, copy: false });
    const total = perf.kind === 'motion' ? perf.motion.frames : perf.clip.frames;
    for (const d of directions) {
      const frames = [];
      for (let i = 0; i < count; i++) {
        const f = (perf.loop ? i / count : i / Math.max(1, count - 1)) * (perf.loop ? total : total - 1);
        frames.push(await passPng(renderPosed(L, perf.pose(L, f), directionView(project, d), restFrame(L, size), { passes: ['lit'], frontYaw: record.front.yaw, supersample: 2, light: lightVector(project.styleGuide().light.direction) }).lit!));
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
  const { record, loaded: L } = await assetRig(project, asset);
  const perf = opts.motion || opts.clip ? performanceOf(project, asset, { motion: opts.motion, clip: opts.clip, copy: false }) : undefined;
  const total = perf ? (perf.kind === 'motion' ? perf.motion.frames : perf.clip.frames) : 1;
  const worlds = perf ? perf.pose(L, (opts.at ?? 0) * (perf.loop ? total : total - 1)) : L.restWorlds;
  const base = viewOf(project.styleGuide());
  const yaw = opts.yaw ?? (opts.direction ? yawOf(opts.direction) : 0);
  if (yaw === undefined) throw new Error(`Direction "${opts.direction}" has no yaw: pass yaw.`);
  const view = { ...base, ...(opts.pitch !== undefined ? { pitch: opts.pitch } : {}), yaw };
  const frame = opts.size ? restFrame(L, opts.size) : assetFrame(project, asset, await rigScale(project, asset, L));
  const passes = opts.passes ?? ['colour'];
  const r = renderPosed(L, worlds, view, frame, { passes, frontYaw: record.front.yaw, supersample: opts.supersample ?? defaultSupersample(project), light: lightVector(project.styleGuide().light.direction) });
  const out: { pass: Pass; png: Buffer }[] = [];
  for (const pass of passes) out.push({ pass, png: await passPng(r[pass]!) });
  return out;
}
