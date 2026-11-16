import fs from 'node:fs';
import path from 'node:path';
import type { Project } from './project.js';
import type { StyleGuide } from './schema.js';
import { extractPaletteTo } from './ops.js';
import { measureImage, type ImageMeasure } from '../image/analyse.js';
import { decode } from '../image/raw.js';

/**
 * style_guide_derive: the half of a style guide that can be measured. The
 * palette, whether the art is pixels or smooth, and its pixel size come from
 * the images; words like the prompt prefix need eyes, so the tool hands the
 * images back to Claude, whose own vision writes them with style_guide_update.
 * That needs no model call here, so no key and no cost.
 */

export const DEFAULT_MAX_COLOURS = 32;

export type DeriveOptions = {
  /** image paths relative to the project root (default: the style guide's references) */
  files?: string[];
  maxColors?: number;
  /** palette file name without extension (default 'palette') */
  name?: string;
  /** measure and report, write nothing */
  dryRun?: boolean;
};

export type DeriveResult = {
  images: (ImageMeasure & { file: string; path: string })[];
  /** all the images agree on pixels or smooth */
  pixelArt?: boolean;
  colours: string[];
  /** written to the style guide */
  applied: string[];
  /** measured, but left for someone to decide */
  notApplied: string[];
};

/** The images' look as render and scaling settings */
function renderSettings(style: StyleGuide, pixelArt: boolean) {
  if (pixelArt) return { render: 'pixel' as const, resolution: { workingScale: 1, downscaleKernel: 'nearest' as const } };
  // prerendered-3d is smooth too: only eyes can tell the two apart
  if (style.render !== 'pixel') return undefined;
  return { render: 'painted' as const, resolution: { workingScale: 2, downscaleKernel: 'lanczos3' as const } };
}

/** A path in art/style/ for an image, copying it there if it's elsewhere */
function intoStyleDir(project: Project, abs: string): string {
  const inside = path.relative(project.styleDir, abs);
  if (!inside.startsWith('..') && !path.isAbsolute(inside)) return inside.split(path.sep).join('/');
  const name = path.basename(abs);
  const target = path.join(project.styleDir, 'refs', name);
  if (fs.existsSync(target) && !fs.readFileSync(target).equals(fs.readFileSync(abs))) throw new Error(`art/style/refs/${name} already exists and is a different image: rename one of them.`);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.copyFileSync(abs, target);
  return `refs/${name}`;
}

export async function deriveStyle(project: Project, opts: DeriveOptions): Promise<DeriveResult> {
  const style = project.styleGuide();
  const files = opts.files?.length ? opts.files.map(f => path.resolve(project.root, f)) : style.references.map(f => path.resolve(project.styleDir, f));
  if (!files.length) throw new Error('Give files: the style guide has no references to work from.');
  for (const f of files) if (!fs.existsSync(f)) throw new Error(`No file ${project.rel(f)}`);

  const images = await Promise.all(files.map(async file => ({ ...measureImage(await decode(file)), file: project.rel(file), path: file })));
  const verdicts = new Set(images.map(i => i.pixelArt));
  const pixelArt = verdicts.size === 1 ? images[0].pixelArt : undefined;
  const applied: string[] = [];
  const notApplied: string[] = [];

  // changing how frames scale would break raw frames already drawn at the old size
  const settings = pixelArt === undefined ? undefined : renderSettings(style, pixelArt);
  const change = settings && (settings.render !== style.render || settings.resolution.workingScale !== style.resolution.workingScale || settings.resolution.downscaleKernel !== style.resolution.downscaleKernel) ? settings : undefined;
  const drawn = project.listAssets().filter(a => Object.keys(project.framesOnDisk(a.id, 'raw')).length).map(a => a.id);
  const label = change && `render ${change.render}, workingScale ${change.resolution.workingScale}, downscaleKernel ${change.resolution.downscaleKernel}`;
  if (pixelArt === undefined) notApplied.push('render: the images disagree on pixels or smooth, so it stays as it is');
  else if (change && drawn.length) notApplied.push(`${label}: the images suggest it, but ${drawn.join(', ')} already have frames at the current scale. Change it with style_guide_update if they'll be redrawn.`);

  // the camera, measured: model_fit_view finds the pitch each asset was drawn at
  const proposal = pitchProposal(project);
  if (proposal) notApplied.push(proposal);

  if (opts.dryRun) return { images, pixelArt, colours: [], applied, notApplied: [...notApplied, ...(change && !drawn.length ? [`${label} (dry run)`] : [])] };

  const palette = await extractPaletteTo(project, { files: files.map(f => project.rel(f)), maxColors: opts.maxColors ?? DEFAULT_MAX_COLOURS, name: opts.name, apply: true });
  applied.push(`palette: ${palette.colours.length} colours in ${project.rel(palette.hexFile)}, sent to PixelLab as its colour image`);
  const references = [...new Set([...style.references, ...files.map(f => intoStyleDir(project, f))])];
  project.updateStyleGuide({ references });
  applied.push(`references: ${references.join(', ')}`);
  if (change && !drawn.length) {
    project.updateStyleGuide(change);
    applied.push(label!);
  }
  project.record({ op: 'style_guide_derive', note: `${images.map(i => i.file).join(', ')}: ${applied.length} change(s)`, affectsExport: false });
  return { images, pixelArt, colours: palette.colours, applied, notApplied };
}

/**
 * view.pitch from the fits of assets' models (Phase 7 step 5): the game's
 * camera measured rather than described. Only proposed, since every
 * skeleton motion and render follows it.
 */
export function pitchProposal(project: Project): string | undefined {
  const fits = project
    .listAssets()
    .map(a => ({ id: a.id, fit: a.model?.fit }))
    .filter((f): f is { id: string; fit: NonNullable<typeof f.fit> } => !!f.fit && f.fit.source === 'fit' && f.fit.iou >= 0.85);
  if (!fits.length) return undefined;
  const pitches = fits.map(f => f.fit.pitch).sort((a, b) => a - b);
  const median = pitches[Math.floor(pitches.length / 2)];
  const spread = pitches[pitches.length - 1] - pitches[0];
  const current = project.styleGuide().view.pitch;
  if (current !== undefined && Math.abs(current - median) < 1) return undefined;
  const list = fits.map(f => `${f.id} ${f.fit.pitch}°`).join(', ');
  return `view.pitch: models fitted to their sprites put the camera at ${median}° (${list})${fits.length > 1 && spread > 6 ? `, though they disagree by ${spread}°` : ''}. ${current === undefined ? 'It\'s unset, so the projection\'s default is used' : `It's ${current}° now`}: set it with style_guide_update { view: { pitch: ${median} } } if that's the game's camera.`;
}
