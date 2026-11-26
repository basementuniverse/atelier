import sharp from 'sharp';
import type { Project } from './project.js';
import { Annotation, type AssetRecord, type Task } from './schema.js';
import { assetContactSheet, stylePalette } from './ops.js';
import { kitsOfBody } from './kit.js';
import { readReferences, readStyleReferences } from './references.js';
import { viewOf } from './view.js';
import { drawOnFrames, numbered, type AnnotationDraft } from './annotate.js';
import { createTask } from './tasks.js';
import { hex } from '../image/palette.js';

/**
 * Art review (SPEC §12 Phase 15): what numbers can't check, judged by eye.
 * qa_review hands the contact sheets, the style references and a rubric built
 * from the style guide (and a kit's rules) to the MCP client's own vision, or
 * the web app's assistant; their findings come back as numbered marks on the
 * frames, kept on the asset, each with a Fix this that queues an edit task.
 */

export type ReviewPack = { rubric: string; images: { label: string; png: Buffer }[] };

const SHEETS = 3;
const REFS = 3;

/** The sheets to judge, the references to judge them against, and the rubric */
export async function reviewPack(project: Project, assetId: string, opts: { animation?: string; stage?: 'raw' | 'frames' } = {}): Promise<ReviewPack> {
  const asset = project.asset(assetId);
  const stage = opts.stage ?? (Object.keys(project.framesOnDisk(asset.id, 'frames')).length ? 'frames' : 'raw');
  const onDisk = project.framesOnDisk(asset.id, stage);
  const animations = opts.animation ? [opts.animation] : Object.keys(onDisk).filter(a => !asset.animations[a]?.derived);
  if (!animations.length || (opts.animation && !onDisk[opts.animation])) throw new Error(`"${asset.id}" has no ${stage} frames${opts.animation ? ` for ${opts.animation}` : ''} to review`);
  const images: ReviewPack['images'] = [];
  const shown = animations.slice(0, SHEETS);
  for (const a of shown) images.push({ label: `${stage}: ${a}`, png: await assetContactSheet(project, { assetId: asset.id, stage, animation: a, maxWidth: 1400 }) });
  const refs = [...readStyleReferences(project, asset).map(png => ({ label: 'style reference', png })), ...readReferences(project, asset).map(png => ({ label: `${asset.id}'s reference`, png }))].slice(0, REFS);
  for (const r of refs) images.push({ label: r.label, png: await sharp(r.png).resize(768, 768, { fit: 'inside', withoutEnlargement: true }).png().toBuffer() });
  return { rubric: rubric(project, asset, stage, shown, animations.length - shown.length), images };
}

function rubric(project: Project, asset: AssetRecord, stage: 'raw' | 'frames', shown: string[], more: number): string {
  const style = project.styleGuide();
  const view = viewOf(style, asset);
  const palette = stylePalette(project);
  const ws = style.resolution.workingScale;
  const size = stage === 'frames' ? `${asset.canvas.width}×${asset.canvas.height}` : `${Math.round(asset.canvas.width * ws)}×${Math.round(asset.canvas.height * ws)} (the working size)`;
  const lines = [
    `Art review of "${asset.id}" (${asset.kind}): ${asset.description}`,
    `Sheets: ${shown.join(', ')} at the ${stage} stage, each frame ${size} px${more ? `; ${more} more animation(s) not shown (pass animation to see one)` : ''}. Then the references to judge against.`,
    '',
    'The style guide:',
    `- render: ${style.render}; projection: ${style.projection}; this asset's camera looks down ${view.pitch}° (${view.mode})`,
    `- light from the ${style.light.direction}`,
    style.promptPrefix ? `- the look: ${style.promptPrefix}` : '',
    style.negative.length ? `- never: ${style.negative.join(', ')}` : '',
    palette ? `- palette: ${palette.length} colours (${palette.slice(0, 24).map(c => hex(c)).join(' ')}${palette.length > 24 ? ' …' : ''}), enforced: ${style.palette.enforce}` : '',
    `- directions: ${asset.directions.join(' ')}${Object.keys(asset.mirror).length ? ` (${Object.entries(asset.mirror).map(([t, s]) => `${t} flips ${s}`).join(', ')})` : ''}`,
  ];
  const kits = asset.kind === 'kit' && asset.kit ? [{ asset, kit: asset.kit }] : kitsOfBody(project, asset.id);
  for (const { asset: k, kit } of kits) {
    lines.push('', `Kit "${k.id}" rules (bodies ${kit.bodies.join(', ')}; head ${kit.head.asset}):`);
    for (const [name, slot] of Object.entries(kit.slots)) {
      lines.push(`- slot ${name}: drawn in ${slot.directions === 'all' ? 'every direction' : slot.directions.join(' ')}${slot.clips?.length ? `, clips ${slot.clips.join(', ')}` : ''}${slot.joint ? `, follows the rig's ${slot.joint}` : ''}`);
    }
    for (const ex of kit.rules.excludes) lines.push(`- never together: ${ex.join(' + ')}`);
    for (const [part, under] of Object.entries(kit.rules.underHat)) lines.push(`- under a hat, ${part} becomes ${under}`);
  }
  lines.push(
    '',
    "Judge what numbers can't (qa_report already checks sizes, specks, pivots, palettes and loops):",
    `- the light comes from the ${style.light.direction} in every direction and frame, shading included`,
    "- shapes read as what they are at the game's size (a hat that reads as a bowl, a hand as a blob)",
    '- details persist from direction to direction and frame to frame: stripes, buttons, patterns, colours, what is held',
    '- proportions and size agree between directions; the head stays the same size',
    `- the drawing matches the camera (${view.pitch}° down): no direction drawn from another angle`,
    '- outline weight and style, and the level of detail, are the same throughout and match the references',
    '- anatomy: the right number of limbs, fingers and feet; nothing melted or doubled',
    '- motion: poses read in silhouette, nothing pops between frames, the loop joins',
    kits.length ? "- kit parts sit right on the head in every direction and follow the slot rules" : '',
    '',
    `Then record what you found: qa_review { assetId: "${asset.id}", stage: "${stage}", summary: "<one or two sentences>", findings: [{ severity: "error" | "warn" | "note", mark: { type: "box", at: "<animation>/<direction>/<frame>", rect: { x, y, width, height }, note: "<what's wrong, and what would fix it>" } }] } (a pin { x, y } for a small thing). Positions are in that frame's own pixels (${size}), frame numbers 1-based; estimate them from the sheet. Only real problems, worst first. If nothing is wrong, record no findings and say so in the summary.`
  );
  return lines.filter(l => l !== '').join('\n').replace(/\n(?=Sheets:|The style guide:|Kit "|Judge what|Then record)/g, '\n\n');
}

export type FindingInput = { severity: 'error' | 'warn' | 'note'; mark: AnnotationDraft };

/** Keep a review's findings on the asset, numbered, and draw them on their frames */
export async function recordReview(
  project: Project,
  assetId: string,
  opts: { stage?: 'raw' | 'frames'; findings: FindingInput[]; summary?: string; by?: 'vision' | 'assistant' | 'human' }
): Promise<{ review: NonNullable<AssetRecord['review']>; images: { at: string; png: Buffer }[]; missing: string[] }> {
  const asset = project.asset(assetId);
  const stage = opts.stage ?? (Object.keys(project.framesOnDisk(asset.id, 'frames')).length ? 'frames' : 'raw');
  const colour = { error: '#ff3b30', warn: '#ff9500', note: '#0a84ff' } as const;
  const marks = numbered(opts.findings.map(f => ({ ...f.mark, colour: f.mark.colour ?? colour[f.severity], note: f.mark.note ?? '' }))).map(m => Annotation.parse(m));
  const review = {
    at: new Date().toISOString(),
    by: opts.by ?? 'vision',
    stage,
    ...(opts.summary ? { summary: opts.summary } : {}),
    findings: marks.map((mark, i) => ({ severity: opts.findings[i].severity, mark })),
  } as NonNullable<AssetRecord['review']>;
  project.replaceAsset(asset.id, a => void (a.review = review), 'qa_review');
  const drawn = marks.length ? await drawOnFrames(project, asset.id, stage, marks) : { images: [], missing: [] };
  return { review, ...drawn };
}

/** Fix this beside a finding: an edit task scoped to its frame, with the mark on it */
export function taskFromFinding(project: Project, assetId: string, index: number): Task {
  const asset = project.asset(assetId);
  const review = asset.review;
  const finding = review?.findings[index];
  if (!review || !finding) throw new Error(`"${assetId}" has no review finding ${index + 1}`);
  const [animation, direction] = finding.mark.at.split('/');
  const note = finding.mark.note || 'see the mark';
  const task = createTask(
    project,
    {
      kind: 'edit',
      title: `Fix ${finding.mark.at}: ${note.length > 60 ? `${note.slice(0, 57)}…` : note}`,
      assetId,
      scope: { stage: review.stage, animation, directions: [direction] },
      instructions: `The art review found (${finding.severity}): ${note}. Fix it where it shows, and in the other frames and directions with the same problem, then normalise and QA again.`,
      annotations: [{ ...finding.mark, id: 1 }],
      status: 'queued',
    },
    'you'
  );
  project.replaceAsset(assetId, a => void (a.review!.findings[index].task = task.id), 'qa_review');
  return task;
}

/** A review's findings as lines */
export function reviewLines(review: NonNullable<AssetRecord['review']>): string[] {
  return [
    `Review by ${review.by} at the ${review.stage} stage${review.summary ? `: ${review.summary}` : ''}`,
    ...review.findings.map(f => `${f.mark.id}. [${f.severity}] ${f.mark.at}: ${f.mark.note || '(no note)'}`),
  ];
}
