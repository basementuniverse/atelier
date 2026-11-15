import fs from 'node:fs';
import path from 'node:path';
import type { Project } from './project.js';
import type { Annotation, Task } from './schema.js';
import { claimLive, frameFileAt, modeOf, scopeKeys, scopeStage, snapshotFrames } from './tasks.js';
import { contactSheet, type ContactRow } from '../image/sheet.js';
import { drawAnnotations, maskOverFrame, paintoverSheet } from '../image/annotate.js';
import { fitWithin } from '../image/raw.js';

/**
 * How Claude sees a task: what the user saw, drawn back. The scope's frames,
 * each annotated frame with its numbered marks, the mask over its frame, the
 * paint-over beside and over its frame, and the references.
 */

export type LabelledImage = { label: string; png: Buffer };

const MAX_ROWS = 12;

/** "walk/w/3" → the frame file at the task's stage (or `stage`), if it exists */
export function frameAt(project: Project, task: Task, at: string, stage: 'raw' | 'frames' = scopeStage(project, task)): string | undefined {
  return frameFileAt(project, task.assetId, stage, at);
}

/** The frames a task's scope names: its frame range, or every frame */
function scopedFrames(task: Task, files: string[]): { files: string[]; first: number } {
  const r = task.scope?.frames;
  return r ? { files: files.slice(r[0] - 1, r[1]), first: r[0] } : { files, first: 1 };
}

/** The scope's frames as they are now, one row per animation/direction */
export async function scopeSheet(project: Project, task: Task, title?: string): Promise<Buffer | undefined> {
  if (!task.assetId || !project.hasAsset(task.assetId)) return undefined;
  const asset = project.asset(task.assetId);
  const stage = scopeStage(project, task);
  const rows: ContactRow[] = [];
  for (const { animation, direction } of scopeKeys(project, task).slice(0, MAX_ROWS)) {
    const { files, first } = scopedFrames(task, project.listFrameFiles(asset.id, stage, animation, direction));
    if (!files.length) continue;
    rows.push({
      label: `${animation}/${direction}`,
      note: asset.mirror[direction] ? `flip of ${asset.mirror[direction]}` : `${stage}, ${files.length} frame(s)`,
      frames: files.map(f => fs.readFileSync(f)),
      captions: files.map((_, i) => String(first + i)),
    });
  }
  if (!rows.length) return undefined;
  return contactSheet(rows, {
    title,
    maxWidth: 1200,
    smooth: !project.isPixelArt(asset),
    ...(stage === 'frames' ? { pivot: asset.pivot, baselineY: asset.baselineY } : {}),
  });
}

export async function taskImages(project: Project, task: Task): Promise<{ images: LabelledImage[]; missing: string[] }> {
  const images: LabelledImage[] = [];
  const missing: string[] = [];
  const dir = project.taskDir(task.id);
  const smooth = !!task.assetId && project.hasAsset(task.assetId) && !project.isPixelArt(project.asset(task.assetId));
  const sheet = await scopeSheet(project, task, `${task.id}: the scope as it is now`);
  if (sheet) images.push({ label: 'The frames this task covers, as they are now', png: sheet });

  const byFrame = new Map<string, Annotation[]>();
  for (const a of task.annotations) byFrame.set(a.at, [...(byFrame.get(a.at) ?? []), a]);
  for (const [at, list] of byFrame) {
    const file = frameAt(project, task, at);
    if (!file) {
      missing.push(`annotations ${list.map(a => a.id).join(', ')}: no frame ${at}`);
      continue;
    }
    images.push({
      label: `Annotations on ${at}: ${list.map(a => `${a.id}. ${a.note || a.type}`).join(' · ')}`,
      png: await drawAnnotations(fs.readFileSync(file), list, { smooth, title: at }),
    });
  }

  const first = scopeKeys(project, task)[0];
  const firstAt = first ? `${first.animation}/${first.direction}/${task.scope?.frames?.[0] ?? 1}` : undefined;
  const { mask, maskAt, paintover, paintoverAt, references, styleReferences } = task.attachments;
  // masks and paint-overs are painted on raw frames: edit_image changes those
  if (mask) {
    const at = maskAt ?? firstAt;
    const frame = at && frameAt(project, task, at, 'raw');
    const file = path.join(dir, mask);
    if (!fs.existsSync(file)) missing.push(`mask ${mask}`);
    else if (!frame) missing.push(`the frame the mask was painted on (${at ?? 'none in scope'})`);
    else images.push({ label: `Mask on ${at}: the tinted area may change, the rest must not`, png: await maskOverFrame(fs.readFileSync(frame), fs.readFileSync(file), { smooth }) });
  }
  if (paintover) {
    const at = paintoverAt ?? firstAt;
    const frame = at && frameAt(project, task, at, 'raw');
    const file = path.join(dir, paintover);
    if (!fs.existsSync(file)) missing.push(`paint-over ${paintover}`);
    else if (!frame) missing.push(`the frame the paint-over was painted on (${at ?? 'none in scope'})`);
    else images.push({ label: `Paint-over on ${at}: alone (left) and over the frame (right)`, png: await paintoverSheet(fs.readFileSync(frame), fs.readFileSync(file), { smooth }) });
  }
  for (const ref of references) {
    const file = path.join(dir, ref);
    if (!fs.existsSync(file)) {
      missing.push(`reference ${ref}`);
      continue;
    }
    images.push({ label: `Reference ${ref}`, png: await fitWithin(fs.readFileSync(file), 768) });
  }
  for (const ref of styleReferences) {
    const file = path.join(project.styleDir, ref);
    if (!fs.existsSync(file)) {
      missing.push(`style reference art/style/${ref}`);
      continue;
    }
    images.push({ label: `Style reference art/style/${ref}: draw in this style`, png: await fitWithin(fs.readFileSync(file), 768) });
  }
  return { images, missing };
}

/** The scope before the claim (from the snapshot) and now, row by row */
export async function beforeAfterSheet(project: Project, task: Task): Promise<Buffer | undefined> {
  if (!task.assetId || !project.hasAsset(task.assetId)) return undefined;
  const asset = project.asset(task.assetId);
  const stage = scopeStage(project, task);
  const rows: ContactRow[] = [];
  for (const { animation, direction } of scopeKeys(project, task).slice(0, MAX_ROWS / 2)) {
    const before = scopedFrames(task, snapshotFrames(project, task.id, animation, direction));
    const after = scopedFrames(task, project.listFrameFiles(asset.id, stage, animation, direction));
    if (before.files.length) rows.push({ label: `${animation}/${direction}`, note: 'before', frames: before.files.map(f => fs.readFileSync(f)), captions: before.files.map((_, i) => String(before.first + i)) });
    if (after.files.length) rows.push({ label: `${animation}/${direction}`, note: 'after', frames: after.files.map(f => fs.readFileSync(f)), captions: after.files.map((_, i) => String(after.first + i)) });
  }
  if (!rows.length) return undefined;
  return contactSheet(rows, {
    title: `${task.id}: before and after`,
    maxWidth: 1200,
    smooth: !project.isPixelArt(asset),
    ...(stage === 'frames' ? { pivot: asset.pivot, baselineY: asset.baselineY } : {}),
  });
}

/** Everything Claude needs to read about a task, as one object */
export function taskSummary(project: Project, task: Task) {
  const scope = task.scope;
  return {
    id: task.id,
    kind: task.kind,
    title: task.title,
    status: task.status,
    mode: modeOf(project, task),
    maxUsd: task.policy.maxUsd,
    assetId: task.assetId,
    scope: scope && {
      stage: scope.stage,
      animation: scope.animation ?? '(every animation)',
      directions: scope.directions ?? '(every direction)',
      frames: scope.frames ? `${scope.frames[0]}–${scope.frames[1]}` : '(every frame)',
    },
    instructions: task.instructions,
    annotations: task.annotations.map(a => ({ id: a.id, type: a.type, at: a.at, note: a.note })),
    attachments: {
      ...task.attachments,
      // paths a tool can take as they are
      ...(task.attachments.mask ? { mask: project.rel(path.join(project.taskDir(task.id), task.attachments.mask)) } : {}),
      ...(task.attachments.paintover ? { paintover: project.rel(path.join(project.taskDir(task.id), task.attachments.paintover)) } : {}),
      references: task.attachments.references.map(r => project.rel(path.join(project.taskDir(task.id), r))),
      styleReferences: task.attachments.styleReferences.map(r => project.rel(path.join(project.styleDir, r))),
    },
    brief: task.brief,
    dependsOn: task.dependsOn,
    claim: task.claim && { ...task.claim, live: claimLive(task) },
    baseline: task.baseline,
    result: task.result,
    thread: task.thread,
    fromRequest: task.fromRequest,
    rev: task.rev,
  };
}
