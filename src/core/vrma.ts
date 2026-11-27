import fs from 'node:fs';
import path from 'node:path';
import type { Project } from './project.js';
import type { Motion } from './schema.js';
import { fullPath, getMotion, loopSpan, type Where } from './motions.js';
import { BONES, defaultBody } from '../../web/render/humanoid.js';

/**
 * Writing a motion as VRM Animation (SPEC §12 Phase 18 step 3): a GLB whose
 * nodes are VRM's humanoid bones standing in the T-pose (identity rotations,
 * +Y up, facing +Z), one rotation track per bone, a translation track on the
 * hips, and the VRMC_vrm_animation extension naming the bones. Because the
 * rest pose is VRM's normalised T-pose, a bone's track is the motion's own
 * local rotation, which is what three-vrm and UniVRM expect.
 */

/** The typical body at about 1.7 m tall: hips 0.94 m up */
export const VRMA_HIP_HEIGHT_METRES = 1.7 / 1.81;

export type VrmaOptions = {
  /** put the travel taken out on import back into the hips' track (default: as stored, in place) */
  rootMotion?: boolean;
  hipHeightMetres?: number;
};

export function motionToVrma(motion: Motion, opts: VrmaOptions = {}): Uint8Array {
  const H = opts.hipHeightMetres ?? VRMA_HIP_HEIGHT_METRES;
  const body = defaultBody(H);
  // a loop's last frame runs into its first: the file holds the first again at the end, as glTF clips don't wrap
  const span = motion.loop ? loopSpan(motion) : motion.frames;
  const count = motion.loop ? span + 1 : motion.frames;
  const at = (i: number) => (motion.loop ? i % span : i);
  const hipsPath = opts.rootMotion ? fullPath(motion) : motion.root.translation;
  const times = Float32Array.from({ length: count }, (_, i) => i / motion.fps);

  const chunks: Uint8Array[] = [];
  let offset = 0;
  const bufferViews: Record<string, unknown>[] = [];
  const accessors: Record<string, unknown>[] = [];
  const add = (data: Float32Array, type: 'SCALAR' | 'VEC3' | 'VEC4', minMax = false): number => {
    const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: bytes.byteLength });
    chunks.push(bytes);
    offset += bytes.byteLength;
    const size = type === 'SCALAR' ? 1 : type === 'VEC3' ? 3 : 4;
    const accessor: Record<string, unknown> = { bufferView: bufferViews.length - 1, componentType: 5126, count: data.length / size, type };
    if (minMax) {
      accessor.min = [Math.min(...data)];
      accessor.max = [Math.max(...data)];
    }
    accessors.push(accessor);
    return accessors.length - 1;
  };
  const input = add(times, 'SCALAR', true);

  const index = new Map(BONES.map(([b], i) => [b, i]));
  const nodes = BONES.map(([bone]) => {
    const children = BONES.filter(([, p]) => p === bone).map(([c]) => index.get(c)!);
    return { name: bone, translation: body.offsets[bone].map((v: number) => Math.round(v * 1e5) / 1e5), ...(children.length ? { children } : {}) };
  });

  const samplers: Record<string, unknown>[] = [];
  const channels: Record<string, unknown>[] = [];
  for (const [bone] of BONES) {
    const list = motion.rotations[bone];
    if (!list) continue;
    const out = new Float32Array(count * 4);
    for (let i = 0; i < count; i++) out.set(list[at(i)], i * 4);
    samplers.push({ input, output: add(out, 'VEC4'), interpolation: 'LINEAR' });
    channels.push({ sampler: samplers.length - 1, target: { node: index.get(bone), path: 'rotation' } });
  }
  const hips = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    const t = hipsPath[at(i)];
    // a loop with its travel put back ends a cycle's travel on from its start, rather than jumping back
    const travel = motion.root.travel ?? [0, 0, 0];
    const k = opts.rootMotion && motion.loop && i >= span ? span / Math.max(1, motion.frames - 1) : 0;
    hips.set([(t[0] + travel[0] * k) * H, t[1] * H, (t[2] + travel[2] * k) * H], i * 3);
  }
  samplers.push({ input, output: add(hips, 'VEC3'), interpolation: 'LINEAR' });
  channels.push({ sampler: samplers.length - 1, target: { node: 0, path: 'translation' } });

  const json = {
    asset: { version: '2.0', generator: 'Atelier' },
    extensionsUsed: ['VRMC_vrm_animation'],
    extensions: {
      VRMC_vrm_animation: {
        specVersion: '1.0',
        humanoid: { humanBones: Object.fromEntries(BONES.map(([b], i) => [b, { node: i }])) },
      },
    },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes,
    animations: [{ name: motion.name || motion.id, channels, samplers }],
    buffers: [{ byteLength: offset }],
    bufferViews,
    accessors,
  };
  return glb(json, chunks, offset);
}

function glb(json: unknown, chunks: Uint8Array[], length: number): Uint8Array {
  const text = new TextEncoder().encode(JSON.stringify(json));
  const jsonLength = Math.ceil(text.length / 4) * 4;
  const binLength = Math.ceil(length / 4) * 4;
  const total = 12 + 8 + jsonLength + 8 + binLength;
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  view.setUint32(0, 0x46546c67, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, total, true);
  view.setUint32(12, jsonLength, true);
  view.setUint32(16, 0x4e4f534a, true);
  out.set(text, 20);
  out.fill(0x20, 20 + text.length, 20 + jsonLength);
  let at = 20 + jsonLength;
  view.setUint32(at, binLength, true);
  view.setUint32(at + 4, 0x004e4942, true);
  at += 8;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return out;
}

/** motion_export: a stored motion written as a file (default exports/motions/<id>.vrma) */
export function exportMotion(project: Project | undefined, opts: VrmaOptions & { id: string; format?: 'vrma'; file?: string }): { file: string; bytes: number; where: Where; warnings: string[] } {
  const { motion, where } = getMotion(project, opts.id);
  const data = motionToVrma(motion, opts);
  if (!opts.file && !project) throw new Error('Give a file to write to: there is no project here to put it in exports/.');
  const file = opts.file ? path.resolve(project?.root ?? process.cwd(), opts.file) : path.join(project!.exportDir(), 'motions', `${motion.id}.vrma`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, data);
  const warnings = motion.source.redistributable ? [] : [`${motion.id} isn't redistributable (${motion.source.license ?? 'its licence'}): keep the file out of public repos and builds you hand out as files.`];
  if (project) project.record({ op: 'motion_export', note: `${motion.id} as VRMA: ${project.rel(file)}`, affectsExport: false });
  return { file, bytes: data.byteLength, where, warnings };
}
