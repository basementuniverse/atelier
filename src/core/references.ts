import fs from 'node:fs';
import path from 'node:path';
import type { FrameStage, Project } from './project.js';
import type { AssetRecord } from './schema.js';
import { generatedDirections } from './directions.js';

/** Kinds whose images are pictures to work from (a mockup, a reference sheet), not game frames */
export const isReferenceKind = (asset: Pick<AssetRecord, 'kind'>) => asset.kind === 'reference' || asset.kind === 'scene';

/** One image a `ref:` spec points at */
export type RefImage = { file: string; label: string; index: number };

/**
 * The images of an asset that a `ref:` spec can point at. A reference or a
 * scene: every image of its default animation, labelled from
 * `reference.labels` (else "1", "2"…). Any other asset: the first raw frame of
 * its default animation in each drawn direction, labelled by direction.
 */
export function referenceImages(project: Project, asset: AssetRecord): RefImage[] {
  const animation = asset.defaultAnimation ?? 'stand';
  if (isReferenceKind(asset)) {
    const dir = asset.directions[0];
    return project.listFrameFiles(asset.id, 'raw', animation, dir).map((file, i) => ({
      file,
      index: i + 1,
      label: asset.reference?.labels[i] || String(i + 1),
    }));
  }
  const raw = project.framesOnDisk(asset.id, 'raw');
  const anim = raw[animation] ? animation : Object.keys(raw)[0];
  if (!anim) return [];
  return generatedDirections(asset.directions, asset.mirror)
    .map(d => ({ d, file: raw[anim][d]?.[0] }))
    .filter((x): x is { d: string; file: string } => !!x.file)
    .map((x, i) => ({ file: x.file, index: i + 1, label: x.d }));
}

/**
 * "ref:<asset>" (all its images), "ref:<asset>/<n>" (1-based) or
 * "ref:<asset>/<label>" (a reference's label, or a direction of any other asset).
 */
export function resolveRef(project: Project, spec: string): RefImage[] {
  const m = spec.match(/^ref:([^/]+)(?:\/(.+))?$/);
  if (!m) throw new Error(`Reference specs look like "ref:<asset>", "ref:<asset>/<n>" or "ref:<asset>/<label>": ${spec}`);
  if (!project.hasAsset(m[1])) throw new Error(`No asset "${m[1]}" (from ${spec})`);
  const asset = project.asset(m[1]);
  const images = referenceImages(project, asset);
  if (!images.length) throw new Error(`"${asset.id}" has no images yet (from ${spec})`);
  if (!m[2]) return images;
  const pick = /^\d+$/.test(m[2]) ? images.find(i => i.index === Number(m[2])) : images.find(i => i.label === m[2]);
  if (!pick) throw new Error(`"${asset.id}" has no image ${m[2]}: it has ${images.map(i => (i.label === String(i.index) ? i.label : `${i.index} (${i.label})`)).join(', ')}`);
  return [pick];
}

/**
 * A frame reference: "raw:stand/s", "frames:walk/w/3" (1-based frame, default 1),
 * "ref:<asset>[/<n or label>]" (its first match), or a PNG path relative to the project root.
 */
export function readFrameRef(project: Project, asset: AssetRecord, ref: string): Buffer {
  if (ref.startsWith('ref:')) return fs.readFileSync(resolveRef(project, ref)[0].file);
  const m = ref.match(/^(raw|frames):([^/]+)\/([^/]+)(?:\/(\d+))?$/);
  if (m) {
    const files = project.listFrameFiles(asset.id, m[1] as FrameStage, m[2], m[3]);
    const n = Number(m[4] ?? 1);
    if (!files[n - 1]) throw new Error(`No frame ${n} at ${m[1]}/${m[2]}/${m[3]}`);
    return fs.readFileSync(files[n - 1]);
  }
  const p = path.resolve(project.root, ref);
  if (!fs.existsSync(p)) throw new Error(`Not a frame reference, a ref: spec or a file: ${ref}`);
  return fs.readFileSync(p);
}

/** Every image a list of references names, with where it came from: a "ref:<asset>" expands to all its images */
export function readLabelledRefs(project: Project, asset: AssetRecord, refs: string[]): { png: Buffer; label: string; name: string }[] {
  return refs.flatMap(ref =>
    ref.startsWith('ref:')
      ? resolveRef(project, ref).map(i => ({ png: fs.readFileSync(i.file), label: i.label, name: `${ref.replace(/\/.*$/, '')}/${i.label}` }))
      : [{ png: readFrameRef(project, asset, ref), label: ref, name: ref }]
  );
}

/** Every image a list of references names: a "ref:<asset>" expands to all its images */
export function readRefList(project: Project, asset: AssetRecord, refs: string[]): Buffer[] {
  return readLabelledRefs(project, asset, refs).map(r => r.png);
}

/** Labels that mean a front view, for providers that take one picture of the subject facing the viewer */
const FRONT = /^(s|south|front|down|front[- ]view)$/i;

/** One reference for a provider that takes a single image: the front view if one is labelled so, else the first */
export function frontReference(project: Project, asset: AssetRecord, refs?: string[]): { png: Buffer; name: string; of: number } | undefined {
  const all = readLabelledRefs(project, asset, referencesFor(asset, refs));
  if (!all.length) return undefined;
  const pick = all.find(r => FRONT.test(r.label)) ?? all[0];
  return { png: pick.png, name: pick.name, of: all.length };
}

/**
 * The style references for a new image: the style guide's `references`
 * (files in art/style/), or `override` (frame references, ref: specs or
 * project-relative paths, [] for none) for one call.
 */
export function readStyleReferences(project: Project, asset: AssetRecord, override?: string[]): Buffer[] {
  if (override) return readRefList(project, asset, override);
  return project.styleGuide().references.map(file => {
    const p = path.resolve(project.styleDir, file);
    if (!fs.existsSync(p)) throw new Error(`Style reference not found: ${project.rel(p)} (style guide references are relative to art/style/)`);
    return fs.readFileSync(p);
  });
}

/** The subject references a call uses: its own, else the asset's standing `references` */
export function referencesFor(asset: AssetRecord, refs?: string[]): string[] {
  return refs ?? asset.references ?? [];
}

/** Subject references for one call: frame references, ref: specs or project-relative paths (default: the asset's `references`) */
export function readReferences(project: Project, asset: AssetRecord, refs?: string[]): Buffer[] {
  return readRefList(project, asset, referencesFor(asset, refs));
}
