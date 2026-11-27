import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import type { Project } from './project.js';
import type { Providers } from '../providers/registry.js';
import type { JobState, Provider } from '../providers/provider.js';
import type { PendingOp } from './db.js';
import type { ProviderName } from './env.js';
import type { Body, Motion } from './schema.js';
import { claimMotionId, forgetHistory, hasMotion, saveMotion, summarise, type MotionSummary, type Where } from './motions.js';
import { MESHY_CATALOGUE, PREVIEW_BASE } from './meshyCatalogue.js';
import { parseBvh, retarget, type SourceClip } from './retarget.js';
import { readFbxClip, readGltfClip, readSmplParams, smplClip, type ClipInfo } from './importers.js';
import { mannequinGlb } from './mannequin.js';
import { bodyFromRest } from './motion3d.js';
import { cameraPitch, stillOf } from './rig.js';
import { runOp, saveSource, type OpResult } from './pipeline.js';
import { largestSource } from './proxy.js';
import { FalClient, outputFiles } from '../providers/fal.js';
import { download } from '../providers/provider.js';
import { decode, encode } from '../image/raw.js';
import { defaultBody } from '../../web/render/humanoid.js';

/**
 * Bringing motions in (SPEC §12 Phase 8 steps 2 and 4) and measuring a
 * character's body (step 5).
 */

export type MotionFormat = 'bvh' | 'fbx' | 'gltf' | 'vrma' | 'smpl';

export function formatOf(file: string): MotionFormat {
  const ext = path.extname(file).toLowerCase();
  if (ext === '.bvh') return 'bvh';
  if (ext === '.fbx') return 'fbx';
  if (ext === '.vrma') return 'vrma';
  if (ext === '.glb' || ext === '.gltf') return 'gltf';
  if (ext === '.npz' || ext === '.json') return 'smpl';
  throw new Error(`Don't know how to read "${path.basename(file)}": BVH, FBX, GLB/glTF, VRMA, or SMPL parameters (.npz, .json) are supported.`);
}

export type ImportOptions = {
  /** a file, relative to the project root (or absolute) */
  file?: string;
  /** or its bytes, with a name to tell the format by (the web app's uploads) */
  data?: Buffer;
  filename?: string;
  id?: string;
  name?: string;
  /** default: the library, shared by every game */
  into?: Where;
  /** which animation of a file with several (name or 0-based index) */
  clip?: string | number;
  /** samples a second (default 30; BVH and SMPL keep their own) */
  fps?: number;
  /** their bone → VRM bone, for rigs that aren't recognised */
  boneMap?: Record<string, string>;
  /** default true: forward travel taken out */
  inPlace?: boolean;
  /** default true: turned to face +Z on its first frame */
  face?: boolean;
  tags?: string[];
  license?: string;
  redistributable?: boolean;
  /** SMPL: which way is up in the capture (default auto) */
  up?: 'y' | 'z' | 'auto';
  overwrite?: boolean;
  /** where it came from, when that isn't the file's format (Meshy's library) */
  kind?: Motion['source']['kind'];
  actionId?: number;
};

export type ImportResult = { motion: MotionSummary; rig: string; unmapped: string[]; clips?: ClipInfo[]; file: string; notes: string[] };

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'motion';

/** Read, retarget and save one motion file */
export async function importMotionFile(project: Project | undefined, opts: ImportOptions): Promise<ImportResult> {
  const filename = opts.filename ?? opts.file;
  if (!filename) throw new Error('Give a file (or data and a filename).');
  const bytes = opts.data ?? fs.readFileSync(path.resolve(project?.root ?? process.cwd(), opts.file!));
  const format = formatOf(filename);
  const notes: string[] = [];
  let clip: SourceClip & { clips?: ClipInfo[] };
  switch (format) {
    case 'bvh':
      clip = parseBvh(bytes.toString('utf8'));
      break;
    case 'fbx':
      clip = await readFbxClip(new Uint8Array(bytes), { clip: opts.clip, fps: opts.fps });
      break;
    case 'gltf':
    case 'vrma':
      clip = readGltfClip(new Uint8Array(bytes), { clip: opts.clip, fps: opts.fps });
      break;
    case 'smpl':
      clip = smplClip(readSmplParams(new Uint8Array(bytes)), { up: opts.up });
      break;
  }
  if (clip.clips && clip.clips.length > 1) notes.push(`The file has ${clip.clips.length} animations (${clip.clips.map(c => c.name).join(', ')}); this is "${clip.name}". Pass clip for another.`);
  const id = opts.id ?? slug(clip.name && clip.name !== 'mixamo.com' ? clip.name : path.basename(filename, path.extname(filename)));
  const into = opts.into ?? 'library';
  claimMotionId(project, id, into, opts.overwrite);
  // Mixamo's files are fine in games, but mustn't be passed on
  const mixamo = clip.bones.some(b => /mixamorig/i.test(b.name));
  const source: Motion['source'] = {
    kind: opts.kind ?? format,
    ...(opts.actionId !== undefined ? { actionId: opts.actionId } : {}),
    file: path.basename(filename),
    license: opts.license ?? (mixamo ? "Mixamo (Adobe): free to use in games; the raw files mustn't be redistributed" : undefined),
    redistributable: opts.redistributable ?? !mixamo,
  };
  const r = retarget(clip, { id, name: opts.name, source, boneMap: opts.boneMap, face: opts.face, inPlace: opts.inPlace, tags: opts.tags });
  if (r.unmapped.length) notes.push(`Not in the file, so held still: ${r.unmapped.join(', ')}.`);
  if (!r.motion.contacts.leftFoot.length && !r.motion.contacts.rightFoot.length) notes.push("No foot stays planted (it may be in the air, or slide): every frame keeps the nearest foot on the ground. Check its contacts.");
  const file = saveMotion(project, r.motion, into);
  // a new original: earlier edits were to the motion this replaces
  forgetHistory(project, id, into);
  if (project) project.record({ op: 'motion_import', note: `${id} from ${path.basename(filename)} (${format}, ${r.rig}) into the ${into}`, affectsExport: false });
  return { motion: summarise(r.motion, into), rig: r.rig, unmapped: r.unmapped, clips: clip.clips, file, notes };
}

// -----------------------------------------------------------------------------
// Meshy's animation library, through fal
// -----------------------------------------------------------------------------

export const MESHY_ENDPOINT = 'fal-ai/meshy/rigging/multi-animation';
/** fal's list prices (16 Nov 2026): rigging, then each clip */
export const MESHY_PRICE = { rig: 0.2, clip: 0.12 };
export type MeshyClip = { id: number; name: string; category: string; subcategory: string; preview?: string; /** this game or the library already has meshy-<id> */ imported?: 'project' | 'library' };

/**
 * Meshy's animation library (free to list): a snapshot of its humanoid clips,
 * the ids fal takes (scripts/meshy-catalogue.py regenerates it). Every search
 * word must match the id, name, category or subcategory.
 */
export function meshyCatalogue(project: Project | undefined, opts: { search?: string; category?: string; limit?: number } = {}): { clips: MeshyClip[]; total: number; categories: string[] } {
  const words = (opts.search ?? '').toLowerCase().split(/\s+/).filter(Boolean);
  const all = MESHY_CATALOGUE.map(([id, name, category, subcategory, preview]) => ({ id, name, category, subcategory, ...(preview ? { preview: `${PREVIEW_BASE}${preview}.gif` } : {}) }));
  const found = all.filter(c => {
    if (opts.category && c.category !== opts.category) return false;
    const hay = `${c.id} ${c.name} ${c.category} ${c.subcategory}`.toLowerCase().replace(/_/g, ' ');
    return words.every(w => hay.includes(w));
  });
  const clips = found.slice(0, opts.limit ?? 60).map(c => {
    const where = hasMotion(project, `meshy-${c.id}`);
    return where ? { ...c, imported: where } : c;
  });
  return { clips, total: found.length, categories: [...new Set(all.map(c => c.category))] };
}

/** The asset Meshy's calls are kept on: a reference holding the stock mannequin */
export const MANNEQUIN_ASSET = 'mannequin';

export function ensureMannequin(project: Project) {
  if (project.hasAsset(MANNEQUIN_ASSET)) return project.asset(MANNEQUIN_ASSET);
  return project.createAsset({
    id: MANNEQUIN_ASSET,
    kind: 'reference',
    description: "Atelier's stock mannequin: Meshy rigs it to play its animation library",
    canvas: { width: 64, height: 64 },
    directions: ['default'],
    mirror: false,
  });
}

/**
 * Clips from Meshy's library (ids 0–696), on the stock mannequin, one paid
 * call for up to 10: rigging ($0.20) plus $0.12 a clip. Each clip's GLB is
 * imported like a file, as meshy-<id>.
 */
export async function importMeshy(project: Project, providers: Providers, opts: { actionIds: number[]; into?: Where; timeoutSec?: number; provider?: ProviderName }): Promise<OpResult> {
  const ids = [...new Set(opts.actionIds)];
  if (!ids.length || ids.length > 10) throw new Error('Give 1 to 10 Meshy animation ids (0–696).');
  if (ids.some(i => !Number.isInteger(i) || i < 0 || i > 696)) throw new Error('Meshy animation ids run from 0 to 696.');
  const fal = providers.get('fal');
  if (!(fal instanceof FalClient)) throw new Error('Meshy\'s library is reached through fal: set FAL_KEY.');
  providers.configure(project, fal);
  const asset = ensureMannequin(project);
  const usd = MESHY_PRICE.rig + MESHY_PRICE.clip * ids.length;
  const usage = { amount: usd, unit: 'usd' as const, usd, estimated: true, note: `${MESHY_ENDPOINT}: list price, rig + ${ids.length} clip(s)` };
  const glb = Buffer.from(mannequinGlb());
  return runOp(project, providers, {
    asset,
    provider: fal,
    op: 'motion_import',
    kind: 'motion',
    estimate: usage,
    timeoutSec: opts.timeoutSec ?? 600,
    affectsExport: false,
    note: `Meshy animations ${ids.join(', ')} into the ${opts.into ?? 'library'}`,
    extra: { meshy: { actionIds: ids, into: opts.into ?? 'library' } },
    onSubmitted: (_sub, genId) => void saveSource(project, asset.id, genId, 'mannequin.glb', glb),
    submit: async () => {
      const sub = await fal.run(MESHY_ENDPOINT, {
        model_url: `data:model/gltf-binary;base64,${glb.toString('base64')}`,
        animation_action_ids: ids,
        // its bone names are known (retarget's mixamo map)
        skeleton_template: 'mixamo',
        height_meters: 1.7,
      });
      return { ...sub, usage };
    },
  });
}

/** A finished Meshy call: each clip's file, imported */
export async function importMeshyOp(project: Project, provider: Provider, assetId: string, op: PendingOp, jobs: JobState[]): Promise<string[]> {
  const info = op.meshy;
  if (!info) return [`${op.id}: not a Meshy import`];
  const payload = provider.jobPayload(jobs[0]) as Record<string, unknown>;
  const clips = Array.isArray(payload?.animations) ? (payload.animations as unknown[]) : [];
  const warnings: string[] = [];
  for (const [i, actionId] of info.actionIds.entries()) {
    const files = outputFiles(clips[i]);
    const file = files.find(f => /\.glb($|\?)/i.test(f.fileName ?? f.url)) ?? files.find(f => /\.fbx($|\?)/i.test(f.fileName ?? f.url));
    if (!file) {
      warnings.push(`Meshy animation ${actionId}: no GLB or FBX came back (${files.map(f => f.key).join(', ') || 'nothing'})`);
      continue;
    }
    const ext = /\.fbx($|\?)/i.test(file.fileName ?? file.url) ? 'fbx' : 'glb';
    const data = provider instanceof FalClient ? await provider.download(file.url) : await download(file.url, fetch);
    saveSource(project, assetId, op.id, `meshy-${actionId}.${ext}`, data);
    try {
      const r = await importMotionFile(project, {
        data,
        filename: `meshy-${actionId}.${ext}`,
        id: `meshy-${actionId}`,
        into: info.into,
        overwrite: true,
        tags: ['meshy'],
        license: "Meshy's output terms",
        redistributable: true,
        kind: 'meshy',
        actionId,
      });
      warnings.push(...r.notes.map(n => `meshy-${actionId}: ${n}`));
    } catch (e) {
      warnings.push(`Meshy animation ${actionId}: ${e instanceof Error ? e.message : e}`);
    }
  }
  return warnings;
}

// -----------------------------------------------------------------------------
// body_estimate
// -----------------------------------------------------------------------------

export const SAM3D_BODY_ENDPOINT = 'fal-ai/sam-3/3d-body';
export const SAM3D_BODY_USD = 0.02;

/** A character's body from its rest poses: free */
export function estimateBodyFromRest(project: Project, assetId: string): Body {
  const asset = project.asset(assetId);
  const body = bodyFromRest(asset.rig?.rest ?? {}, cameraPitch(project, asset));
  project.editAsset(assetId, { rig: { body: null } }, 'body_estimate');
  project.editAsset(assetId, { rig: { body } }, 'body_estimate');
  return project.asset(assetId).rig!.body!;
}

/** SAM 3D Body's 70 keypoints (MHR) by name: the ones a body needs, found by their words */
function namedPoint(names: string[], points: number[][], ...words: string[][]): number[] | undefined {
  for (const want of words) {
    const i = names.findIndex(n => want.every(w => n.toLowerCase().includes(w)));
    if (i >= 0 && points[i]) return points[i];
  }
  return undefined;
}

/**
 * A body from SAM 3D Body's keypoints: its proportions in 3D, at the hip
 * height the rest poses give (or, without them, the still's own scale).
 */
export function bodyFromKeypoints(names: string[], points: number[][], hipHeightPx: number): Body {
  const P = (...w: string[][]) => namedPoint(names, points, ...w);
  const d = (a?: number[], b?: number[]) => (a && b ? Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) : 0);
  const side = (s: 'left' | 'right') => ({
    shoulder: P([s, 'shoulder']),
    elbow: P([s, 'elbow']),
    wrist: P([s, 'wrist']),
    hip: P([s, 'hip']),
    knee: P([s, 'knee']),
    ankle: P([s, 'ankle']),
  });
  const L = side('left');
  const R = side('right');
  const avg = (a: number, b: number) => (a && b ? (a + b) / 2 : a || b);
  const thigh = avg(d(L.hip, L.knee), d(R.hip, R.knee));
  const shin = avg(d(L.knee, L.ankle), d(R.knee, R.ankle));
  if (!(thigh > 0 && shin > 0)) throw new Error('SAM 3D Body found no legs to measure.');
  const metresHip = (thigh + shin) / 0.89;
  const k = hipHeightPx / metresHip;
  const mid = (a?: number[], b?: number[]) => (a && b ? a.map((v, i) => (v + b[i]) / 2) : undefined);
  const neck = P(['neck']) ?? mid(L.shoulder, R.shoulder);
  const body = defaultBody(hipHeightPx);
  const o = body.offsets as Record<string, number[]>;
  const set = (bone: string, v: number[]) => {
    o[bone] = v;
    o[bone.replace('left', 'right')] = [-v[0], v[1], v[2]];
  };
  set('leftUpperLeg', [(d(L.hip, R.hip) * k) / 2 || o.leftUpperLeg[0], o.leftUpperLeg[1], 0]);
  set('leftLowerLeg', [0, -thigh * k, 0]);
  set('leftFoot', [0, -shin * k, 0]);
  const torso = d(mid(L.hip, R.hip), neck) * k;
  if (torso > 0) {
    const s = torso / (0.51 * hipHeightPx);
    for (const b of ['spine', 'chest', 'upperChest', 'neck']) o[b] = o[b].map(v => v * s);
  }
  const shoulders = d(L.shoulder, R.shoulder) * k;
  if (shoulders > 0) set('leftUpperArm', [Math.max(0.02 * hipHeightPx, shoulders / 2 - o.leftShoulder[0]), 0, 0]);
  const upperArm = avg(d(L.shoulder, L.elbow), d(R.shoulder, R.elbow)) * k;
  const forearm = avg(d(L.elbow, L.wrist), d(R.elbow, R.wrist)) * k;
  if (upperArm) set('leftLowerArm', [upperArm, 0, 0]);
  if (forearm) set('leftHand', [forearm, 0, 0]);
  const r2 = (v: number[]) => v.map(x => Math.round(x * 100) / 100) as [number, number, number];
  return {
    source: 'sam3d',
    hipHeight: Math.round(hipHeightPx * 100) / 100,
    offsets: Object.fromEntries(Object.entries(o).map(([b, v]) => [b, r2(v)])),
    tips: Object.fromEntries(Object.entries(body.tips).map(([b, v]) => [b, r2(v as number[])])),
    from: ['sam3d'],
  };
}

/** SAM 3D Body on a still (paid, about $0.02): its 3D keypoints become the body */
export async function estimateBodySam3d(project: Project, providers: Providers, opts: { assetId: string; direction?: string; animation?: string; timeoutSec?: number }): Promise<OpResult> {
  const asset = project.asset(opts.assetId);
  const fal = providers.get('fal');
  if (!(fal instanceof FalClient)) throw new Error('SAM 3D Body runs on fal: set FAL_KEY.');
  providers.configure(project, fal);
  const direction = opts.direction ?? (asset.directions.includes('s') ? 's' : asset.directions[0]);
  const animation = opts.animation ?? asset.rig?.rest[direction]?.animation ?? 'stand';
  const still = fs.readFileSync(stillOf(project, asset, animation, direction));
  const warnings: string[] = [];
  const image = await largestSource(project, asset, still, warnings, 'Import a larger picture of the character as this still.');
  const img = await decode(image);
  const maskData = Buffer.alloc(img.width * img.height * 4);
  for (let i = 0; i < img.width * img.height; i++) {
    const v = img.data[i * 4 + 3] > 127 ? 255 : 0;
    maskData.set([v, v, v, 255], i * 4);
  }
  const mask = await encode({ width: img.width, height: img.height, data: maskData });
  const flat = await sharp(image).flatten({ background: '#ffffff' }).png().toBuffer();
  const usage = { amount: SAM3D_BODY_USD, unit: 'usd' as const, usd: SAM3D_BODY_USD, estimated: true, note: `${SAM3D_BODY_ENDPOINT}: list price` };
  const r = await runOp(project, providers, {
    asset,
    provider: fal,
    op: 'body_estimate',
    kind: 'body',
    estimate: usage,
    timeoutSec: opts.timeoutSec ?? 300,
    affectsExport: false,
    note: `body from ${animation}/${direction} (SAM 3D Body)`,
    extra: { body: { direction, width: img.width, stillWidth: (await sharp(still).metadata()).width ?? img.width } },
    submit: async () => {
      const sub = await fal.run(SAM3D_BODY_ENDPOINT, {
        image_url: `data:image/png;base64,${flat.toString('base64')}`,
        mask_url: `data:image/png;base64,${mask.toString('base64')}`,
        include_mhr_params: false,
        export_meshes: false,
      });
      return { ...sub, usage };
    },
  });
  return { ...r, warnings: [...warnings, ...r.warnings] };
}

/** A finished SAM 3D Body call: the first person's keypoints, at the rest poses' hip height */
export async function importBodyOp(project: Project, provider: Provider, assetId: string, op: PendingOp, jobs: JobState[]): Promise<string[]> {
  const payload = provider.jobPayload(jobs[0]) as { metadata?: { keypoint_names?: string[]; people?: { keypoints_3d?: number[][]; keypoints_2d?: number[][] }[] } };
  const names = payload?.metadata?.keypoint_names ?? [];
  const person = payload?.metadata?.people?.[0];
  if (!person?.keypoints_3d?.length || !names.length) return [`${op.id}: SAM 3D Body found no person with 3D keypoints`];
  const asset = project.asset(assetId);
  let hipHeight: number;
  const rests = asset.rig?.rest ?? {};
  if (Object.keys(rests).length) hipHeight = bodyFromRest(rests, cameraPitch(project, asset)).hipHeight;
  else {
    // no rest poses: the legs' length in the image, brought to the still's pixels
    const P2 = (w: string[]) => namedPoint(names, person.keypoints_2d ?? [], w);
    const leg = (s: string) => {
      const [h, k, a] = [P2([s, 'hip']), P2([s, 'knee']), P2([s, 'ankle'])];
      return h && k && a ? Math.hypot(h[0] - k[0], h[1] - k[1]) + Math.hypot(k[0] - a[0], k[1] - a[1]) : 0;
    };
    const ratio = op.body ? op.body.stillWidth / op.body.width : 1;
    hipHeight = (Math.max(leg('left'), leg('right')) * ratio) / 0.89;
    if (!(hipHeight > 0)) return [`${op.id}: no legs in the image to scale the body by`];
  }
  const body = bodyFromKeypoints(names, person.keypoints_3d, hipHeight);
  project.editAsset(assetId, { rig: { body: null } }, 'body_estimate');
  project.editAsset(assetId, { rig: { body } }, 'body_estimate');
  return [];
}
