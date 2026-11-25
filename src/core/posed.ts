// Posed stills from the rig (Phase 13, noted in the 22 Nov QA round): for a motion that starts away
// from the stand pose (a carry), the stand still's limbs warped along the rig's bones into the
// motion's pose, with the cut-out code, as a better start for Ludo's transfer than a redrawn still.
import sharp from 'sharp';
import type { Project } from './project.js';
import type { Joints } from './skeleton.js';
import { boneEnds, humanoid } from './skeleton.js';
import { cutParts, drawPart, layoutBones } from './cutout.js';
import { applyMirror, ensureAnimation } from './pipeline.js';
import { blank, decode, encode, type Rgba } from '../image/raw.js';

/** PixelLab's keypoint labels (the humanoid skeleton's) from the rig's VRM bones */
const LABELS: Record<string, string> = {
  NECK: 'neck',
  'LEFT SHOULDER': 'leftUpperArm',
  'LEFT ELBOW': 'leftLowerArm',
  'LEFT ARM': 'leftHand',
  'LEFT HIP': 'leftUpperLeg',
  'LEFT KNEE': 'leftLowerLeg',
  'LEFT LEG': 'leftFoot',
  'RIGHT SHOULDER': 'rightUpperArm',
  'RIGHT ELBOW': 'rightLowerArm',
  'RIGHT ARM': 'rightHand',
  'RIGHT HIP': 'rightUpperLeg',
  'RIGHT KNEE': 'rightLowerLeg',
  'RIGHT LEG': 'rightFoot',
};
const BONES = [...new Set([...Object.values(LABELS), 'head'])];

export type PoseStillOptions = {
  assetId: string;
  /** the motion whose pose the still is put in */
  motion: string;
  /** how far through it, 0–1 (default 0: its first frame) */
  at?: number;
  /** drawn directions (default: every one with a normalised stand) */
  directions?: string[];
  /** the animation the stills are written to (default `<motion>-pose`) */
  animation?: string;
};

/**
 * The stand still in each direction, cut into parts on the rig's bones as they
 * project there at rest, and each part moved onto its bone in the motion's pose.
 * Free. Written as raw frames (one per direction) of a new animation, to use as
 * animate_transfer_motion's `fromAnimation`. Hands and limbs that cross the
 * body are best checked by eye: the cut is a capsule per bone.
 */
export async function poseStill(project: Project, opts: PoseStillOptions): Promise<{ animation: string; directions: string[]; notes: string[] }> {
  const asset = project.asset(opts.assetId);
  const { assetRig, performanceOf, frameAt, projectRigJoints, figureOfImage } = await import('./rigmodel.js');
  const { directionView } = await import('./render.js');
  if (!asset.model?.rig?.humanoid) throw new Error(`"${asset.id}" has no humanoid rig: rig_model rigs its model first`);
  const rig = await assetRig(project, asset);
  const L = rig.loaded;
  const perf = performanceOf(project, asset, { motion: opts.motion, copy: false });
  const at = Math.min(1, Math.max(0, opts.at ?? 0));
  const name = opts.animation ?? `${opts.motion}-pose`;
  const skeleton = humanoid('posed');
  const size = 400;
  const frame = { width: size, height: size, origin: { x: size / 2, y: size * 0.85 }, scale: (size * 0.7) / Math.max(L.size[1], 1e-6) };
  const ws = project.styleGuide().resolution.workingScale;
  const notes: string[] = [];
  const done: string[] = [];
  const wanted = opts.directions ?? asset.directions.filter(d => !(d in asset.mirror));
  for (const d of wanted) {
    if (asset.mirror[d]) throw new Error(`${d} is flipped from ${asset.mirror[d]}: pose ${asset.mirror[d]} instead`);
    const file = project.listFrameFiles(asset.id, 'unlocked', 'stand', d)[0] ?? project.listFrameFiles(asset.id, 'frames', 'stand', d)[0];
    if (!file) {
      notes.push(`${d}: no normalised stand still`);
      continue;
    }
    const still = await decode(file);
    const view = directionView(project, asset, d);
    const rest = projectRigJoints(L, L.restWorlds, view, frame, rig.front, BONES);
    const drawn = figureOfImage(still);
    if (!rest.figure || !drawn) {
      notes.push(`${d}: the still or the rig is empty`);
      continue;
    }
    // the rig's render onto the still, through the two figures' boxes, standing on the same ground
    const k = drawn.height / rest.figure.height;
    const onStill = (p: { x: number; y: number; z: number }) => ({ x: drawn.cx + (p.x - rest.figure!.cx) * k, y: drawn.bottom - (rest.figure!.bottom - p.y) * k, z: Math.round(p.z * 100) });
    const jointsOf = (points: typeof rest.points): Joints => {
      const out: Joints = {};
      for (const [label, bone] of Object.entries(LABELS)) if (points[bone]) out[label] = onStill(points[bone]!);
      // the top of the head: past the head joint by as much again as the neck is below it
      const head = points.head, neck = points.neck;
      if (head && neck) out.NOSE = onStill({ x: head.x + (head.x - neck.x) * 2, y: head.y + (head.y - neck.y) * 2, z: head.z });
      return out;
    };
    const restJoints = jointsOf(rest.points);
    const posed = projectRigJoints(L, perf.pose(L, frameAt(perf, at)), view, frame, rig.front, BONES);
    const target = jointsOf(posed.points);
    const parts = cutParts(still, skeleton, restJoints, d, Math.max(1, Math.round(asset.canvas.height / 48)));
    const ends = boneEnds(skeleton, target);
    // drawn in the order the pose puts the bones in
    const order = new Map(layoutBones(skeleton, target, d).map(b => [b.bone, b.order]));
    const out: Rgba = blank(still.width, still.height);
    for (const part of [...parts].sort((a, b) => (order.get(a.bone) ?? a.order) - (order.get(b.bone) ?? b.order))) {
      const e = ends[part.bone];
      if (!e) continue;
      const size0 = Math.hypot(part.ends.end.x - part.ends.start.x, part.ends.end.y - part.ends.start.y) || 1;
      drawPart(out, part, { x: e.start.x, y: e.start.y, rotation: Math.atan2(e.end.y - e.start.y, e.end.x - e.start.x), scale: Math.hypot(e.end.x - e.start.x, e.end.y - e.start.y) / size0 });
    }
    // raw frames are at the working scale
    const png = await encode(out);
    const raw = ws === 1 ? png : await sharp(png).resize(Math.round(still.width * ws), Math.round(still.height * ws), { kernel: 'lanczos3' }).png().toBuffer();
    project.writeFrames(asset.id, 'raw', name, d, [raw]);
    done.push(d);
  }
  if (!done.length) throw new Error(`Nothing posed: ${notes.join('; ')}`);
  ensureAnimation(project, asset.id, name, 1);
  project.updateAsset(asset.id, { animations: { [name]: { action: `pose:${opts.motion}@${at}` } } });
  await applyMirror(project, project.asset(asset.id), 'raw', name);
  project.record({ assetId: asset.id, op: 'pose_still', note: `${name}: the stand in ${opts.motion}'s pose at ${at}, ${done.join(', ')}` });
  return { animation: name, directions: done, notes };
}
