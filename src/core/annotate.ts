import fs from 'node:fs';
import type { Project } from './project.js';
import type { Annotation } from './schema.js';
import { frameFileAt } from './tasks.js';
import { drawAnnotations } from '../image/annotate.js';
import { alphaBBox, decode } from '../image/raw.js';
import { visibleStrays } from '../image/strays.js';
import { qaReport } from './qa.js';

/**
 * Marks on frames, both ways: Claude drawing on frames to show the user
 * (annotate_frames), and the user's answer to human_annotate drawn back.
 */

/** An annotation before it has a number */
export type AnnotationDraft = { [K in Annotation['type']]: Omit<Extract<Annotation, { type: K }>, 'id'> & { id?: number } }[Annotation['type']];

/** Annotations as given, with numbers filled in where they're missing */
export function numbered<T extends { id?: number }>(list: T[]): (T & { id: number })[] {
  let next = Math.max(0, ...list.map(a => a.id ?? 0)) + 1;
  const seen = new Set<number>();
  return list.map(a => {
    const id = a.id && !seen.has(a.id) ? a.id : next++;
    seen.add(id);
    return { ...a, id };
  });
}

/** One picture per annotated frame, numbered to match the notes */
export async function drawOnFrames(
  project: Project,
  assetId: string,
  stage: 'raw' | 'frames',
  annotations: Annotation[]
): Promise<{ images: { at: string; png: Buffer }[]; missing: string[] }> {
  const asset = project.asset(assetId);
  const byFrame = new Map<string, Annotation[]>();
  for (const a of annotations) byFrame.set(a.at, [...(byFrame.get(a.at) ?? []), a]);
  const images: { at: string; png: Buffer }[] = [];
  const missing: string[] = [];
  for (const [at, list] of byFrame) {
    const file = frameFileAt(project, assetId, stage, at);
    if (!file) {
      missing.push(`no ${stage} frame ${at}`);
      continue;
    }
    images.push({ at, png: await drawAnnotations(fs.readFileSync(file), list, { smooth: !project.isPixelArt(asset), title: `${stage}:${at}` }) });
  }
  return { images, missing };
}

/**
 * qa_report's findings as marks: a box round each stray speck it found, and a
 * box round the sprite on the first frame of a part with any other warning or
 * error, with the message as the note.
 */
export async function qaAnnotations(project: Project, assetId: string): Promise<{ stage: 'raw' | 'frames'; annotations: AnnotationDraft[] }> {
  const report = await qaReport(project, assetId);
  const stage = report.stage;
  const out: AnnotationDraft[] = [];
  const boxed = new Set<string>();
  for (const issue of report.issues) {
    if (issue.level === 'info') continue;
    const [animation, direction] = issue.where.split('/');
    if (!direction) continue;
    const files = project.listFrameFiles(assetId, stage, animation, direction);
    if (!files.length) continue;
    if (/detached specks/.test(issue.message)) {
      for (const [i, f] of files.entries()) {
        for (const c of visibleStrays(await decode(f))) {
          const b = c.bbox;
          out.push({ type: 'box', at: `${animation}/${direction}/${i + 1}`, rect: { x: b.left - 1, y: b.top - 1, width: b.right - b.left + 3, height: b.bottom - b.top + 3 }, note: `stray speck (${c.area} px)` });
        }
      }
      continue;
    }
    const key = `${issue.where}: ${issue.message}`;
    if (boxed.has(key)) continue;
    boxed.add(key);
    const frame = Number(/frame\(s\) (\d+)/.exec(issue.message)?.[1] ?? 1);
    const file = files[Math.min(files.length, Math.max(1, frame)) - 1];
    const img = await decode(file);
    const box = alphaBBox(img);
    const rect = box ? { x: box.left, y: box.top, width: box.right - box.left + 1, height: box.bottom - box.top + 1 } : { x: 0, y: 0, width: img.width, height: img.height };
    out.push({ type: 'box', at: `${animation}/${direction}/${Math.min(files.length, Math.max(1, frame))}`, rect, note: `${issue.level}: ${issue.message}`, colour: issue.level === 'error' ? '#ff3b30' : '#ff9500' });
  }
  return { stage, annotations: out };
}
