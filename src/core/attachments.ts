import { alphaBBox, decode, encode } from '../image/raw.js';
import { contactSheet, type ContactRow } from '../image/sheet.js';
import type { Project } from './project.js';
import type { AssetRecord } from './schema.js';
import { cameraPitch, drawnFrom } from './rig.js';

/**
 * Per-frame attachment points (the Phase 1 leftover; SPEC §6.3, §8). A point
 * on the asset (`attachmentPoints`) can move frame by frame within an
 * animation: `animations.<a>.attachments.<direction>.<point>` lists keyframes
 * (0-based frame, canvas px), held until the next one, which is how
 * `sprite`'s attachmentPointKeyframes play. Keyframes are given by hand or
 * follow one of a skeleton's joints, for animations drawn from a skeleton or
 * a 3D motion: a sword in the hand that swings.
 */

export type Keyframe = { frame: number; x: number; y: number };

export type AttachmentOptions = {
  assetId: string;
  point: string;
  animation: string;
  /** default: every drawn direction (not flipped) the keyframes or the joint cover */
  directions?: string[];
  /** canvas px, frames 1-based; one direction only */
  keyframes?: { frame: number; x: number; y: number }[];
  /** follow a joint per frame: a PixelLab label such as "RIGHT ARM" (the right wrist) */
  joint?: string;
  /** added to the joint's position (canvas px), e.g. from the wrist to the grip */
  offset?: { x: number; y: number };
  /** take the keyframes off (the point keeps its fixed position) */
  remove?: boolean;
};

const round = (n: number) => Math.round(n * 100) / 100;

/** Raw frame pixels → canvas pixels, for one frame: raw frames are drawn at workingScale, and normalising moved the sprite */
async function rawToCanvas(project: Project, asset: AssetRecord, animation: string, direction: string, index: number) {
  const scale = project.styleGuide().resolution.workingScale;
  const raw = project.listFrameFiles(asset.id, 'raw', animation, direction)[index];
  // before effects: an outline or a shadow moves the box
  const base = project.listFrameFiles(asset.id, 'base', animation, direction)[index] ?? project.listFrameFiles(asset.id, 'frames', animation, direction)[index];
  if (!raw || !base) throw new Error(`${animation}/${direction} frame ${index + 1} isn't normalised: run normalise_frames first`);
  const a = alphaBBox(await decode(raw));
  const b = alphaBBox(await decode(base));
  if (!a || !b) throw new Error(`${animation}/${direction} frame ${index + 1} is empty`);
  const shift = { x: b.left - a.left / scale, y: b.bottom + 1 - (a.bottom + 1) / scale };
  return (p: { x: number; y: number }) => ({ x: p.x / scale + shift.x, y: p.y / scale + shift.y });
}

/** Set, replace or remove one point's keyframes in one animation */
export async function setAttachmentKeyframes(project: Project, opts: AttachmentOptions) {
  const asset = project.asset(opts.assetId);
  const spec = asset.animations[opts.animation];
  if (!spec) throw new Error(`"${asset.id}" has no animation "${opts.animation}"`);
  if (spec.derived) throw new Error(`${opts.animation} is a variant of ${spec.derived.from}: set keyframes there (variants use their source's)`);
  const flipped = (d: string) => d in asset.mirror;
  for (const d of opts.directions ?? []) {
    if (!asset.directions.includes(d)) throw new Error(`"${asset.id}" has no direction "${d}"`);
    if (flipped(d)) throw new Error(`${d} is flipped from ${asset.mirror[d]}: it takes ${asset.mirror[d]}'s keyframes, mirrored`);
  }
  const current = structuredClone(spec.attachments ?? {});

  if (opts.remove) {
    const dirs = opts.directions ?? Object.keys(current);
    for (const d of dirs) if (current[d]) delete current[d][opts.point];
    for (const d of Object.keys(current)) if (!Object.keys(current[d]).length) delete current[d];
  } else if (opts.keyframes) {
    if (opts.joint) throw new Error('Give keyframes or a joint, not both');
    const dirs = opts.directions ?? [];
    if (dirs.length !== 1) throw new Error('Keyframes by hand are for one direction: give directions: ["<one>"]');
    const keys = opts.keyframes.map(k => {
      if (k.frame < 1 || k.frame > spec.frames) throw new Error(`Frame ${k.frame} is outside 1–${spec.frames}`);
      return { frame: k.frame - 1, x: round(k.x), y: round(k.y) };
    });
    if (new Set(keys.map(k => k.frame)).size !== keys.length) throw new Error('Two keyframes on one frame');
    (current[dirs[0]] ??= {})[opts.point] = keys.sort((a, b) => a.frame - b.frame);
  } else if (opts.joint) {
    const motion = drawnFrom(project, asset, opts.animation);
    if (!motion) throw new Error(`${opts.animation} wasn't drawn from a skeleton or a 3D motion, so there are no joints to follow: give keyframes`);
    const rest = asset.rig?.rest ?? {};
    const dirs = opts.directions ?? Object.keys(rest).filter(d => !flipped(d) && project.listFrameFiles(asset.id, 'raw', opts.animation, d).length);
    if (!dirs.length) throw new Error(`No direction of ${opts.animation} has rest joints and frames`);
    const pitch = cameraPitch(project, asset);
    const offset = opts.offset ?? { x: 0, y: 0 };
    for (const d of dirs) {
      if (!rest[d]) throw new Error(`${d} has no rest pose: skeleton_estimate it first`);
      const poses = motion.joints(rest[d].joints, { pitch, direction: d }, spec.frames);
      if (!(opts.joint in poses[0])) throw new Error(`No joint "${opts.joint}": the joints are ${Object.keys(poses[0]).join(', ')}`);
      const keys: Keyframe[] = [];
      for (const [i, pose] of poses.entries()) {
        const j = pose[opts.joint];
        // the frames were drawn with `pad` px of margin round the still the joints are measured on
        const at = (await rawToCanvas(project, asset, opts.animation, d, i))({ x: j.x + motion.pad, y: j.y + motion.pad });
        keys.push({ frame: i, x: Math.round(at.x + offset.x), y: Math.round(at.y + offset.y) });
      }
      (current[d] ??= {})[opts.point] = keys.filter((k, i) => i === 0 || k.x !== keys[i - 1].x || k.y !== keys[i - 1].y);
    }
  } else {
    throw new Error('Give keyframes, a joint to follow, or remove');
  }

  const result = project.replaceAsset(
    asset.id,
    next => {
      const a = next.animations[opts.animation];
      if (Object.keys(current).length) a.attachments = current;
      else delete a.attachments;
      // sprite only moves points it knows: the first keyframe gives a new point its fixed place
      if (!opts.remove && !next.attachmentPoints[opts.point]) {
        const first = Object.values(current).map(p => p[opts.point]?.[0]).find(Boolean);
        if (first) next.attachmentPoints[opts.point] = { x: Math.round(first.x), y: Math.round(first.y) };
      }
    },
    'attachment_keyframes'
  );
  return { asset: result.asset, changed: result.changed, keyframes: current };
}

/**
 * The keyframes one exported row plays, as offsets from the origin (the pivot):
 * its own, a flipped direction's source's mirrored about the pivot column, a
 * variant's source's.
 */
export function exportKeyframes(asset: AssetRecord, animation: string, direction: string): Record<string, { frame: number; offset: { x: number; y: number } }[]> | undefined {
  const spec = asset.animations[animation];
  const source = asset.animations[spec?.derived?.from ?? animation];
  const own = source?.attachments?.[direction];
  const mirrorOf = asset.mirror[direction];
  const from = own ?? (mirrorOf ? source?.attachments?.[mirrorOf] : undefined);
  if (!from) return undefined;
  const flip = !own && !!mirrorOf;
  const out = Object.fromEntries(
    Object.entries(from)
      .filter(([point]) => point in asset.attachmentPoints)
      .map(([point, keys]) => [
        point,
        keys.map(k => ({ frame: k.frame, offset: { x: round((flip ? 2 * asset.pivot.x - k.x : k.x) - asset.pivot.x), y: round(k.y - asset.pivot.y) } })),
      ])
  );
  return Object.keys(out).length ? out : undefined;
}

/** A sheet of each direction's frames with the point marked where it is held on that frame */
export async function attachmentSheet(project: Project, assetId: string, animation: string, point: string): Promise<Buffer | undefined> {
  const asset = project.asset(assetId);
  const keys = asset.animations[animation]?.attachments ?? {};
  const rows: ContactRow[] = [];
  for (const [direction, points] of Object.entries(keys)) {
    const list = points[point];
    if (!list?.length) continue;
    const files = project.listFrameFiles(asset.id, 'frames', animation, direction);
    const frames: Buffer[] = [];
    for (const [i, file] of files.entries()) {
      const img = await decode(file);
      const k = [...list].reverse().find(f => f.frame <= i) ?? list[0];
      const [cx, cy] = [Math.round(k.x), Math.round(k.y)];
      for (let d = -2; d <= 2; d++) {
        for (const [x, y] of [
          [cx + d, cy],
          [cx, cy + d],
        ]) {
          if (x < 0 || y < 0 || x >= img.width || y >= img.height) continue;
          img.data.set([255, 40, 160, 255], (y * img.width + x) * 4);
        }
      }
      frames.push(await encode(img));
    }
    rows.push({ label: `${animation}/${direction}`, note: `${point}: ${list.length} keyframe(s)`, frames });
  }
  if (!rows.length) return undefined;
  return contactSheet(rows, { title: `${asset.id} — ${point}`, maxWidth: 1200, smooth: !project.isPixelArt(asset) });
}
