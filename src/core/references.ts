import fs from 'node:fs';
import path from 'node:path';
import type { FrameStage, Project } from './project.js';
import type { AssetRecord } from './schema.js';

/**
 * A frame reference: "raw:stand/s", "frames:walk/w/3" (1-based frame, default 1),
 * or a PNG path relative to the project root.
 */
export function readFrameRef(project: Project, asset: AssetRecord, ref: string): Buffer {
  const m = ref.match(/^(raw|frames):([^/]+)\/([^/]+)(?:\/(\d+))?$/);
  if (m) {
    const files = project.listFrameFiles(asset.id, m[1] as FrameStage, m[2], m[3]);
    const n = Number(m[4] ?? 1);
    if (!files[n - 1]) throw new Error(`No frame ${n} at ${m[1]}/${m[2]}/${m[3]}`);
    return fs.readFileSync(files[n - 1]);
  }
  const p = path.resolve(project.root, ref);
  if (!fs.existsSync(p)) throw new Error(`Not a frame reference or file: ${ref}`);
  return fs.readFileSync(p);
}

/**
 * The style references for a new image: the style guide's `references`
 * (files in art/style/), or `override` (frame references or project-relative
 * paths, [] for none) for one call.
 */
export function readStyleReferences(project: Project, asset: AssetRecord, override?: string[]): Buffer[] {
  if (override) return override.map(ref => readFrameRef(project, asset, ref));
  return project.styleGuide().references.map(file => {
    const p = path.resolve(project.styleDir, file);
    if (!fs.existsSync(p)) throw new Error(`Style reference not found: ${project.rel(p)} (style guide references are relative to art/style/)`);
    return fs.readFileSync(p);
  });
}

/** Subject references for one call: frame references or project-relative paths */
export function readReferences(project: Project, asset: AssetRecord, refs?: string[]): Buffer[] {
  return (refs ?? []).map(ref => readFrameRef(project, asset, ref));
}
