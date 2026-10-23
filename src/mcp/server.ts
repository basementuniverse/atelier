import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { Project } from '../core/project.js';
import { envFilePath, keyStatus, requireKey } from '../core/env.js';
import { PRESETS } from '../core/directions.js';
import { AssetKind, Projection, RenderStyle, SpriteMode } from '../core/schema.js';
import {
  animateFromPrompt,
  assetContactSheet,
  collectPending,
  generateCharacter,
  importFrames,
  normaliseAsset,
  type OpResult,
} from '../core/ops.js';
import { exportAsset } from '../export/export.js';
import { PixelLabClient } from '../providers/pixellab.js';
import { redactImages } from '../providers/images.js';

const VERSION = '0.1.0';

type Content = CallToolResult['content'][number];

function text(value: unknown): Content {
  return { type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) };
}

function image(png: Buffer): Content {
  return { type: 'image', data: png.toString('base64'), mimeType: 'image/png' };
}

async function run(fn: () => Promise<Content[]> | Content[]): Promise<CallToolResult> {
  try {
    return { content: await fn() };
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    return { content: [text(`Error: ${message}`)], isError: true };
  }
}

function opSummary(r: OpResult): string {
  const lines = [`Asset: ${r.assetId}`];
  if (r.done.length) lines.push(`Finished: ${r.done.join(', ')}`);
  if (r.pending.length) {
    lines.push(
      `Still running at PixelLab: ${r.pending.map(p => `${p.id} (${p.jobs.length} job(s))`).join(', ')}.`,
      'Call asset_collect later to fetch the results; nothing is lost.'
    );
  }
  if (r.warnings.length) lines.push('Warnings:', ...r.warnings.map(w => `- ${w}`));
  return lines.join('\n');
}

const sizeSchema = z.object({ width: z.number().int().positive(), height: z.number().int().positive() });
const vecSchema = z.object({ x: z.number(), y: z.number() });

export function createServer(projectRoot: string): McpServer {
  const project = new Project(projectRoot);
  const server = new McpServer({ name: 'atelier', version: VERSION });
  let pixellab: PixelLabClient | undefined;
  const pl = () => (pixellab ??= new PixelLabClient({ apiKey: requireKey('pixellab') }));

  const sheetFor = async (assetId: string, stage: 'raw' | 'frames', animation?: string) => {
    try {
      return [image(await assetContactSheet(project, { assetId, stage, animation, maxWidth: 1200 }))];
    } catch {
      return [];
    }
  };

  // ---------------------------------------------------------------------------
  // Project & style
  // ---------------------------------------------------------------------------

  server.registerTool(
    'project_init',
    {
      title: 'Initialise an Atelier project',
      description:
        'Create art/ (atelier.json, style/style-guide.json, assets/) in the game project. Safe to re-run: existing files are kept.',
      inputSchema: {
        name: z.string().optional().describe('Project name (defaults to the folder name)'),
        render: RenderStyle.optional().describe('pixel | painted | prerendered-3d'),
        projection: Projection.optional().describe('three-quarter (default) | side | top-down | abstract'),
      },
    },
    args =>
      run(() => {
        const { created } = project.init(args);
        return [
          text(
            created.length
              ? `Initialised Atelier in ${project.root}\nCreated:\n${created.map(c => `- ${c}`).join('\n')}`
              : `Already initialised at ${project.root}`
          ),
        ];
      })
  );

  server.registerTool(
    'project_status',
    {
      title: 'Project status',
      description: 'Project config, style guide summary, assets, pending provider jobs, and which API keys are configured.',
      inputSchema: {},
    },
    () =>
      run(() => {
        const keys = keyStatus();
        if (!project.isInitialised()) {
          return [text({ root: project.root, initialised: false, keys, envFile: envFilePath() })];
        }
        const style = project.styleGuide();
        const assets = project.listAssets().map(a => ({
          id: a.id,
          kind: a.kind,
          status: a.status,
          directions: a.directions.length,
          animations: Object.keys(a.animations),
          pending: project.pending(a.id).length,
        }));
        return [
          text({
            root: project.root,
            initialised: true,
            config: project.config(),
            style: { name: style.name, render: style.render, projection: style.projection, resolution: style.resolution },
            assets,
            keys,
            envFile: envFilePath(),
            directionPresets: PRESETS,
          }),
        ];
      })
  );

  server.registerTool(
    'style_guide_get',
    { title: 'Get style guide', description: 'Read art/style/style-guide.json.', inputSchema: {} },
    () => run(() => [text(project.styleGuide())])
  );

  server.registerTool(
    'style_guide_update',
    {
      title: 'Update style guide',
      description:
        'Deep-merge a patch into the style guide (null deletes a key; arrays are replaced). Fields: render, projection, promptPrefix, negative[], palette{file,enforce}, light{direction}, resolution{workingScale,downscaleKernel}, references[], providerStyle.pixellab{outline,shading,detail,view,colorImage,forceColors}, notes.',
      inputSchema: { patch: z.record(z.string(), z.unknown()).describe('Partial style guide') },
    },
    ({ patch }) => run(() => [text(project.updateStyleGuide(patch))])
  );

  // ---------------------------------------------------------------------------
  // Assets
  // ---------------------------------------------------------------------------

  server.registerTool(
    'asset_create',
    {
      title: 'Create asset',
      description:
        'Create an asset record. Canvas, pivot and baseline are fixed per asset and every frame is normalised to them. directions: a preset ("8", "4", "side", "1") or a list of names. mirror: true (default) makes east-facing directions flips of west-facing ones; false disables; or an explicit {target: source} map.',
      inputSchema: {
        id: z.string().describe('lowercase id, e.g. "hero" or "goblin-archer"'),
        description: z.string().describe('What it looks like; used in prompts'),
        kind: AssetKind.optional(),
        canvas: sizeSchema.describe('Frame size in final pixels, e.g. {width:64,height:64}'),
        pivot: vecSchema.optional().describe('Sprite origin; default bottom-centre on the baseline'),
        baselineY: z.number().int().optional().describe('Row the feet stand on'),
        directions: z.union([z.string(), z.array(z.string())]).optional(),
        mirror: z.union([z.boolean(), z.record(z.string(), z.string())]).optional(),
      },
    },
    args => run(() => [text(project.createAsset(args))])
  );

  server.registerTool(
    'asset_list',
    { title: 'List assets', description: 'All assets in the project.', inputSchema: {} },
    () =>
      run(() => [
        text(
          project.listAssets().map(a => ({
            id: a.id,
            kind: a.kind,
            status: a.status,
            canvas: a.canvas,
            directions: a.directions,
            animations: a.animations,
          }))
        ),
      ])
  );

  server.registerTool(
    'asset_get',
    {
      title: 'Get asset',
      description: 'Asset record, frames on disk (raw and normalised), and pending provider jobs.',
      inputSchema: { id: z.string() },
    },
    ({ id }) =>
      run(() => {
        const summarise = (stage: 'raw' | 'frames') =>
          Object.fromEntries(
            Object.entries(project.framesOnDisk(id, stage)).map(([a, dirs]) => [
              a,
              Object.fromEntries(Object.entries(dirs).map(([d, f]) => [d, f.length])),
            ])
          );
        return [
          text({
            asset: project.asset(id),
            raw: summarise('raw'),
            frames: summarise('frames'),
            pending: project.pending(id).map(p => ({ id: p.id, kind: p.kind, animation: p.animation, jobs: p.jobs.length })),
          }),
        ];
      })
  );

  server.registerTool(
    'asset_update',
    {
      title: 'Update asset',
      description:
        'Deep-merge a patch into an asset record (e.g. pivot, baselineY, animations.walk.fps, animations.walk.contacts, attachmentPoints, defaultAnimation, status).',
      inputSchema: { id: z.string(), patch: z.record(z.string(), z.unknown()) },
    },
    ({ id, patch }) => run(() => [text(project.updateAsset(id, patch))])
  );

  server.registerTool(
    'asset_history',
    {
      title: 'Asset history',
      description: 'Provenance log for an asset: every generation and operation, with requests and notes.',
      inputSchema: { id: z.string() },
    },
    ({ id }) => run(() => [text(project.provenance(id))])
  );

  // ---------------------------------------------------------------------------
  // Generation (PixelLab)
  // ---------------------------------------------------------------------------

  server.registerTool(
    'generate_character',
    {
      title: 'Generate character (PixelLab)',
      description:
        "Generate a pixel-art character in the asset's directions (4 or 8; mirrored directions are flipped locally) at its canvas size, with the style guide applied. Frames land in raw/<animation>/<direction>/ (animation defaults to 'stand'). Waits up to timeoutSec, then leaves the job pending for asset_collect. Returns a contact sheet.",
      inputSchema: {
        assetId: z.string(),
        extraPrompt: z.string().optional().describe('Appended to the asset description for this run'),
        seed: z.number().int().optional(),
        animation: z.string().optional().describe("Name for the single-frame pose (default 'stand')"),
        templateId: z.string().optional().describe('PixelLab body template: mannequin, bear, cat, dog, horse, lion'),
        timeoutSec: z.number().int().positive().max(900).optional(),
      },
    },
    args =>
      run(async () => {
        const r = await generateCharacter(project, pl(), args);
        return [text(opSummary(r)), ...(r.pending.length ? [] : await sheetFor(args.assetId, 'raw'))];
      })
  );

  server.registerTool(
    'animate_from_prompt',
    {
      title: 'Animate character (PixelLab)',
      description:
        'Animate an asset that already has a PixelLab character. Give an action ("walking, 8 frames, arms swinging") for custom v3 animation (frames: even, 4-16), or a template id (e.g. "walking-8-frames"). Only non-mirrored directions are generated; mirrored ones are flipped. Describe concrete pose beats for best results.',
      inputSchema: {
        assetId: z.string(),
        animation: z.string().describe('Our name for it, e.g. "walk", "idle", "attack"'),
        action: z.string().optional(),
        template: z.string().optional(),
        frames: z.number().int().optional(),
        fps: z.number().positive().optional(),
        mode: SpriteMode.optional(),
        directions: z.array(z.string()).optional().describe("Subset of the asset's directions"),
        seed: z.number().int().optional(),
        keepFirstFrame: z.boolean().optional().describe('PixelLab v3 prepends the reference frame; it is dropped unless this is true'),
        timeoutSec: z.number().int().positive().max(900).optional(),
      },
    },
    args =>
      run(async () => {
        const r = await animateFromPrompt(project, pl(), args);
        return [text(opSummary(r)), ...(r.pending.length ? [] : await sheetFor(args.assetId, 'raw', args.animation))];
      })
  );

  server.registerTool(
    'asset_collect',
    {
      title: 'Collect pending jobs',
      description: 'Wait for and import any provider jobs still pending for an asset.',
      inputSchema: { assetId: z.string(), timeoutSec: z.number().int().positive().max(900).optional() },
    },
    ({ assetId, timeoutSec }) =>
      run(async () => {
        const r = await collectPending(project, pl(), assetId, timeoutSec ?? 60);
        return [text(opSummary(r)), ...(r.done.length ? await sheetFor(assetId, 'raw') : [])];
      })
  );

  server.registerTool(
    'usage_balance',
    { title: 'Provider balance', description: 'Remaining PixelLab credits / generations.', inputSchema: {} },
    () => run(async () => [text(redactImages(await pl().balance()))])
  );

  // ---------------------------------------------------------------------------
  // Local frames
  // ---------------------------------------------------------------------------

  server.registerTool(
    'import_frames',
    {
      title: 'Import frames',
      description:
        'Bring existing images into raw/<animation>/<direction>/: a list of PNG files, or a sprite sheet sliced by grid (columns/rows or cellWidth/cellHeight; empty cells skipped). Paths are relative to the game project root.',
      inputSchema: {
        assetId: z.string(),
        animation: z.string(),
        direction: z.string(),
        files: z.array(z.string()).optional(),
        sheet: z
          .object({
            file: z.string(),
            columns: z.number().int().positive().optional(),
            rows: z.number().int().positive().optional(),
            cellWidth: z.number().int().positive().optional(),
            cellHeight: z.number().int().positive().optional(),
            count: z.number().int().positive().optional(),
          })
          .optional(),
        fps: z.number().positive().optional(),
        mode: SpriteMode.optional(),
      },
    },
    args =>
      run(async () => {
        const r = await importFrames(project, args);
        return [text(`Imported ${r.written} frame(s) into ${args.animation}/${args.direction}`), ...(await sheetFor(args.assetId, 'raw', args.animation))];
      })
  );

  server.registerTool(
    'normalise_frames',
    {
      title: 'Normalise frames',
      description:
        "raw/ → frames/: downscale by the style guide's workingScale, align to the asset's pivot and baseline, pad to the canvas. align 'set' (default) keeps the provider's motion and shifts the whole set; 'frame' centres every frame individually. Mirror targets are flipped about the pivot. Returns a drift report and a contact sheet with pivot (blue) and baseline (red).",
      inputSchema: {
        assetId: z.string(),
        animation: z.string().optional(),
        align: z.enum(['set', 'frame']).optional(),
        tolerance: z.number().nonnegative().optional().describe('px of baseline drift before a frame is flagged (default 1)'),
      },
    },
    args =>
      run(async () => {
        const results = await normaliseAsset(project, args);
        const summary = results.map(r =>
          r.mirroredFrom
            ? `${r.animation}/${r.direction}: ${r.frames} frame(s), mirrored from ${r.mirroredFrom}`
            : [
                `${r.animation}/${r.direction}: ${r.frames} frame(s), wobble ${r.report!.wobbleX}px, bounce ${r.report!.bounceY}px`,
                ...r.report!.flags.map(f => `  ! ${f}`),
                ...r.report!.frames.filter(f => f.flags.length).map(f => `  frame ${f.index + 1}: ${f.flags.join('; ')}`),
              ].join('\n')
        );
        return [text(summary.join('\n')), ...(await sheetFor(args.assetId, 'frames', args.animation))];
      })
  );

  server.registerTool(
    'contact_sheet',
    {
      title: 'Contact sheet',
      description: 'Render an asset\'s frames (raw or normalised) as one labelled review image.',
      inputSchema: {
        assetId: z.string(),
        stage: z.enum(['raw', 'frames']).optional(),
        animation: z.string().optional(),
      },
    },
    ({ assetId, stage, animation }) =>
      run(async () => [image(await assetContactSheet(project, { assetId, stage, animation, maxWidth: 1200 }))])
  );

  // ---------------------------------------------------------------------------
  // Export
  // ---------------------------------------------------------------------------

  server.registerTool(
    'export_asset',
    {
      title: 'Export asset',
      description:
        'Write the game-ready sheet PNG, a content-manager content list fragment (image + texture-atlas + sprite items) and a preview page that plays every animation through the real @basementuniverse packages.',
      inputSchema: { assetId: z.string() },
    },
    ({ assetId }) =>
      run(async () => {
        const r = await exportAsset(project, assetId);
        return [
          text(
            [
              `Sheet: ${project.rel(r.sheet)} (${r.size.width}×${r.size.height}, ${r.size.columns}×${r.size.rows} cells)`,
              `Content list: ${project.rel(r.content)}`,
              `Preview: ${r.preview}`,
              ...r.warnings.map(w => `! ${w}`),
            ].join('\n')
          ),
        ];
      })
  );

  return server;
}
