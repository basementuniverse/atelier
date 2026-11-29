import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AddressInfo } from 'node:net';
import type { Project } from '../core/project.js';
import { ATELIER_ROOT, keyStatus, log } from '../core/env.js';
import { balances } from '../core/balance.js';
import { budgetStatus } from '../core/costs.js';
import { applyPoseEdit, cancelRequest, poseMotions, posePreview, poseStarts, previewPose, submitRequest, type PoseStart } from '../core/human.js';
import { PRESETS } from '../core/directions.js';
import { taskImages } from '../core/taskview.js';
import { listCandidates } from '../core/generate.js';
import { normaliseAsset } from '../core/ops.js';
import { qaReport } from '../core/qa.js';
import { buildPrompt } from '../core/pipeline.js';
import { Vec2, SpriteMode, SkeletonAnimation, ROOT_TRACKS, AssetKind, TaskTemplate } from '../core/schema.js';
import { hex, readPaletteFile } from '../image/palette.js';
import type { Providers } from '../providers/registry.js';
import { listInstances, registerInstance, type Instance } from './registry.js';
import { fileKey, pageUrl, projectToken, sameSecret, TOKEN_HEADER } from './access.js';
import { IMAGE_PROVIDERS } from '../providers/registry.js';
import { redactImages } from '../providers/images.js';
import { z } from 'zod';
import {
  acceptTask,
  addNote,
  addReference,
  answerTask,
  cancelTask,
  claimLive,
  createBrief,
  createTask,
  editTask,
  rejectTask,
  setMarkup,
  hasTask,
  listTasks,
  modeOf,
  queueTask,
  readTask,
  reopenTask,
  reorderTasks,
  scopeKeys,
  scopeStage,
  snapshotFrames,
  TaskConflictError,
  TaskInput,
  TaskPatch,
} from '../core/tasks.js';
import { batchEstimate, estimateTask, formatEstimate } from '../core/estimate.js';
import type { AssetRecord, Task } from '../core/schema.js';
import { isReferenceKind, referenceImages, resolveRef } from '../core/references.js';
import { createReference, extractReference, slugLabel } from '../core/refsheets.js';
import { editModel, fitModelView, modelOf, rotateFromModel } from '../core/models.js';
import { DRAWN_OFF, directionAudit, keepStillAsReference, renameStill } from '../core/audit.js';
import { reportCard, scoreModels } from '../core/tournament.js';
import { assistantRoutes } from './assistant.js';
import { assistantKey } from '../core/assistant.js';
import { taskFromFinding } from '../core/review.js';
import { isOpaque, sceneLayout, scenePlacements } from '../core/scene.js';
import { extractObjects, listLayerSets, resolveImage } from '../core/layers.js';
import { addDirectionNote, deleteTemplate, editDirectionNote, listTemplates, notesFor, removeDirectionNote, saveTemplate } from '../core/direction.js';
import { claudePath, listWork, queueSchedule, scheduledRunDue, setQueueSchedule, startWork, stopWork } from '../core/work.js';
import { blenderPath } from '../core/blender.js';
import { editModelTexture } from '../core/modeltools.js';
import { exportMotion } from '../core/vrma.js';
import { MotionExistsError, blendStoredMotions, deleteMotion, editStoredMotion, getMotion, historySummary, motionSeconds, libraryDir, listMotions, describeSeam, seamReport, stepHistory } from '../core/motions.js';
import { importMotionFile, meshyCatalogue } from '../core/motionImport.js';
import { pickClip, renderRigImages } from '../core/rigmodel.js';
import { bodyOf, motionJoints3d } from '../core/motion3d.js';
import { cameraPitch, resolveMotion, stillOf } from '../core/rig.js';
import type { Joints } from '../core/skeleton.js';
import { FrameAt, ModelFit, ModelPrimitive } from '../core/schema.js';
import { imageSize } from '../image/raw.js';
import { describeViewSource, viewOf, viewSourceOf } from '../core/view.js';
import { yawOf } from '../core/directions.js';
import { lightVector, modelPath } from '../core/render.js';
import { previewBundle } from '../export/preview.js';
import { exportAsset, exportProject } from '../export/export.js';
import { assetStage, stageContext, STAGES, STAGE_LABELS, type StageContext } from '../core/stage.js';
import { assetNextSteps, projectNextSteps } from '../core/nextsteps.js';
import { RECIPES, recipe as recipeOf } from '../core/recipes/index.js';
import { listRuns, needsJudgement, parseArgs, RecipeError, resumeRuns, startRecipe, stopRun, viewRun } from '../core/recipes/runs.js';
import { taskFromQaIssue } from '../core/annotate.js';
import { previewEffect } from '../core/effects.js';
import { anchorGaps, anchorsFor, kitOf, sweepKit, trackAndLock, updateKit, zOf } from '../core/kit.js';

/**
 * The companion web app: a small JSON API over the same Project and database
 * as the MCP tools, plus a Preact client (web/) served without a build step.
 * Bound to 127.0.0.1 only, with Host and Origin checks against DNS rebinding.
 * The API and the project's files need the project's token (access.ts); the
 * client's own code doesn't.
 */

export type WebServer = {
  url: string;
  port: number;
  close(): Promise<void>;
  /** another process's web app for the same project, reused rather than started */
  external?: boolean;
};

const STATIC_DIR = path.join(ATELIER_ROOT, 'web');

/** Tools the widget preview may run: those with a view that cost nothing (plus the app-only ui_* tools) */
const WIDGET_PREVIEW_TOOLS = [
  'contact_sheet',
  'normalise_frames',
  'preview_gif',
  'qa_report',
  'human_pick',
  'human_review',
  'human_mask',
  'human_pose',
  'human_annotate',
  'annotate_frames',
  'extract_objects',
  'candidate_select',
  'task_list',
  'usage_report',
  'usage_balance',
  'export_asset',
];

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.hex': 'text/plain; charset=utf-8',
  '.glb': 'model/gltf-binary',
  '.vrma': 'model/gltf-binary',
};

/** The types a game's files are served as: no pages, no scripts */
const PROJECT_MIME = Object.fromEntries(
  ['.json', '.png', '.gif', '.jpg', '.jpeg', '.webp', '.svg', '.hex', '.glb', '.vrma'].map(ext => [ext, MIME[ext]])
) as Record<string, string | undefined>;

function vendorFile(specifier: string): string {
  return fileURLToPath(import.meta.resolve(specifier));
}

const VENDOR: Record<string, string> = {
  'preact.mjs': 'preact',
  'hooks.mjs': 'preact/hooks',
  'htm.mjs': 'htm',
};

/** three.js for the Model page's orbit view: its build and addons, served from node_modules/three */
const THREE_DIR = path.dirname(path.dirname(fileURLToPath(import.meta.resolve('three'))));

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    /** more fields for the page, beside error */
    readonly extra?: Record<string, unknown>
  ) {
    super(message);
  }
}

/** What the Settings page may change in atelier.json: the budgets */
const BudgetPatch = z.object({
  budgets: z
    .object({
      perSessionUsd: z.number().nonnegative().nullable().optional(),
      perDayUsd: z.number().nonnegative().nullable().optional(),
    })
    .strict()
    .optional(),
  /** the assistant (Phase 15) */
  assistant: z
    .object({
      model: z.string().regex(/^[a-z0-9.-]+$/).optional(),
      effort: z.enum(['low', 'medium', 'high', 'xhigh', 'max']).optional(),
      perDayUsd: z.number().nonnegative().optional(),
    })
    .strict()
    .optional(),
  /** unattended runs of the queue (Phase 15); the schedule is this machine's, not atelier.json's, and null turns it off */
  work: z
    .object({
      budgetUsd: z.number().positive().optional(),
      schedule: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).nullable().optional(),
    })
    .strict()
    .optional(),
});

const AssetPatch = z
  .object({
    pivot: Vec2.optional(),
    baselineY: z.number().int().nonnegative().optional(),
    attachmentPoints: z.record(z.string(), Vec2.nullable()).optional(),
    status: z.enum(['draft', 'approved', 'rejected']).optional(),
    defaultAnimation: z.string().optional(),
    defaultDirection: z.string().optional(),
    animations: z
      .record(
        z.string(),
        z.object({
          fps: z.number().positive().optional(),
          mode: SpriteMode.optional(),
          contacts: z.array(z.number().int().nonnegative()).nullable().optional(),
        })
      )
      .optional(),
    /** standing subject references: ref: specs */
    references: z.array(z.string().regex(/^ref:/, 'a ref: spec')).nullable().optional(),
    /** a reference's image labels */
    reference: z.object({ labels: z.array(z.string().min(1)) }).strict().optional(),
  })
  .strict();

const MotionUpload = z.object({
  name: z.string().min(1),
  data: z.string().regex(/^data:[^,]*;base64,/, 'a base64 data URL'),
  id: z.string().regex(/^[a-z0-9][a-z0-9-_]*$/).optional(),
  into: z.enum(['project', 'library']).optional(),
  clip: z.union([z.string(), z.number().int().nonnegative()]).optional(),
  inPlace: z.boolean().optional(),
  overwrite: z.boolean().optional(),
  tags: z.array(z.string()).optional(),
});
const MotionEditBody = z
  .object({
    where: z.enum(['project', 'library']).optional(),
    trim: z.tuple([z.number().int().nonnegative(), z.number().int().nonnegative()]).optional(),
    cycle: z.union([z.literal(true), z.object({ start: z.number().int().nonnegative(), period: z.number().int().min(2) })]).optional(),
    loop: z.union([z.number().int().nonnegative(), z.boolean()]).optional(),
    mirror: z.boolean().optional(),
    turn: z.union([z.number(), z.literal('front')]).optional(),
    neutralise: z.record(z.string(), z.number().min(0).max(1)).optional(),
    speed: z.number().positive().optional(),
    duration: z.number().positive().optional(),
    frames: z.number().int().min(2).max(1000).optional(),
    fps: z.number().positive().optional(),
    notes: z.string().optional(),
    inPlace: z.boolean().optional(),
    newId: z.string().regex(/^[a-z0-9][a-z0-9-_]*$/).optional(),
    saveAs: z.string().regex(/^[a-z0-9][a-z0-9-_]*$/).optional(),
    name: z.string().optional(),
    tags: z.array(z.string()).optional(),
  })
  .strict();

/** The Model page's edits: a front set by hand, a fit nudged by hand, shapes from the box editor */
const ModelEditBody = z
  .object({
    front: z.object({ yaw: z.number() }).strict().optional(),
    rigFront: z.object({ yaw: z.number() }).strict().optional(),
    fit: ModelFit.omit({ source: true }).partial().nullable().optional(),
    primitives: z
      .object({
        shapes: z.array(ModelPrimitive).min(1).max(64),
        texture: z.object({ frame: FrameAt, pitch: z.number(), yaw: z.number(), scale: z.number().positive(), offset: z.tuple([z.number(), z.number()]) }).optional(),
      })
      .nullable()
      .optional(),
  })
  .strict();

const ImageUpload = z.object({ name: z.string().default('image'), data: z.string().regex(/^data:image\/(png|jpeg|webp);base64,/, 'a PNG, JPEG or WebP data URL') });
const NewReference = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-_]*$/, 'lowercase letters, digits, - and _'),
  description: z.string().min(1),
  images: z.array(ImageUpload).min(1),
  split: z.boolean().optional(),
});
const ExtractBody = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-_]*$/, 'lowercase letters, digits, - and _'),
  description: z.string().optional(),
  /** the raw frame the marks are on: animation/direction/frame */
  at: z.string().regex(/^[^/]+\/[^/]+\/\d+$/),
  regions: z.array(z.object({ x: z.number(), y: z.number(), width: z.number().positive(), height: z.number().positive(), label: z.string().optional() })).default([]),
  mask: z.string().regex(/^data:image\/png;base64,/).optional(),
  append: z.boolean().optional(),
});

/** What the Style guide page can change. Provider settings stay with style_guide_update. */
const StylePatch = z
  .object({
    promptPrefix: z.string().optional(),
    negative: z.array(z.string()).optional(),
    notes: z.string().optional(),
    palette: z.object({ enforce: z.enum(['quantise', 'warn', 'off']) }).strict().optional(),
    references: z.array(z.string()).optional(),
  })
  .strict();

/** Image files under art/style/, relative to it */
function styleImages(dir: string, prefix = ''): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => {
    if (e.isDirectory()) return styleImages(path.join(dir, e.name), `${prefix}${e.name}/`);
    return /\.(png|jpe?g|webp)$/i.test(e.name) ? [`${prefix}${e.name}`] : [];
  });
}

export async function startWebServer(
  project: Project,
  providers: Providers,
  opts: {
    port: number;
    host?: string;
    maxTries?: number;
    /** who is serving: an MCP server or `atelier web` (shown in the project switcher) */
    kind?: Instance['kind'];
    /** the assistant's Anthropic client (tests inject one with a fake fetch) */
    assistantClient?: import('@anthropic-ai/sdk').default;
  }
): Promise<WebServer> {
  const host = opts.host ?? '127.0.0.1';
  let selfUrl = '';
  const token = projectToken(project.root);
  const filesKey = fileKey(token);
  let balanceCache: { time: number; value: unknown } | undefined;
  /** the assistant's panel (Phase 15): its tools start on first use */
  const assistant = assistantRoutes(project, providers, { client: opts.assistantClient });
  /** the nightly run of the queue (Phase 15, this machine's queueSchedule), checked every minute while this serves */
  const schedule = setInterval(() => {
    try {
      if (project.isInitialised() && scheduledRunDue(project)) startWork(project, { trigger: 'schedule' }).catch(e => log('work:', e instanceof Error ? e.message : e));
    } catch (e) {
      log('work:', e instanceof Error ? e.message : e);
    }
  }, 60_000);
  schedule.unref();

  /**
   * The widget preview's MCP client (Phase 10): Atelier's own tools, in this
   * process, behind a client that declares MCP Apps, so /widgets shows each
   * widget as a host would. Started on first use; only free tools are run.
   */
  let widgetClient:
    | Promise<{ callTool: (name: string, args: Record<string, unknown>) => Promise<unknown>; readWidget: () => Promise<{ uri: string; html: string }>; close: () => Promise<void> }>
    | undefined;
  const widgetHost = () =>
    (widgetClient ??= (async () => {
      const [{ createServer }, { Client }, { InMemoryTransport }, { widget }] = await Promise.all([
        import('../mcp/server.js'),
        import('@modelcontextprotocol/sdk/client/index.js'),
        import('@modelcontextprotocol/sdk/inMemory.js'),
        import('../mcp/apps.js'),
      ]);
      const server = createServer(project.root, { providers });
      const client = new Client(
        { name: 'atelier-widget-preview', version: '1' },
        { capabilities: { extensions: { 'io.modelcontextprotocol/ui': { mimeTypes: ['text/html;profile=mcp-app'] } } } as never }
      );
      const [a, b] = InMemoryTransport.createLinkedPair();
      await Promise.all([server.connect(a), client.connect(b)]);
      return {
        callTool: (name: string, args: Record<string, unknown>) => client.callTool({ name, arguments: args }),
        readWidget: async () => {
          const { uri } = widget();
          const r = await client.readResource({ uri });
          return { uri, html: String((r.contents[0] as { text?: string }).text ?? '') };
        },
        close: () => client.close(),
      };
    })());

  /** A file under art/ as a URL, versioned by its modification time so a changed file is fetched again */
  const fileUrl = (abs: string) => {
    const url = `/files/${path.relative(project.art, abs).split(path.sep).map(encodeURIComponent).join('/')}?k=${filesKey}`;
    try {
      return `${url}&v=${Math.round(fs.statSync(abs).mtimeMs).toString(36)}`;
    } catch {
      return url;
    }
  };

  const framesOf = (assetId: string, stage: 'raw' | 'frames') =>
    Object.fromEntries(
      Object.entries(project.framesOnDisk(assetId, stage)).map(([anim, dirs]) => [
        anim,
        Object.fromEntries(Object.entries(dirs).map(([d, files]) => [d, files.map(fileUrl)])),
      ])
    );

  const thumbnail = (assetId: string) => {
    const a = project.asset(assetId);
    for (const stage of ['frames', 'raw'] as const) {
      const onDisk = project.framesOnDisk(assetId, stage);
      const anim = (a.defaultAnimation && onDisk[a.defaultAnimation] ? a.defaultAnimation : Object.keys(onDisk)[0]) as string | undefined;
      if (!anim) continue;
      const dir = (a.defaultDirection && onDisk[anim][a.defaultDirection] ? a.defaultDirection : a.directions.find(d => onDisk[anim][d])) as string | undefined;
      if (dir) return fileUrl(onDisk[anim][dir][0]);
    }
    return undefined;
  };

  /** An asset's standing references, each with the images it stands for (or why it doesn't resolve) */
  const referencesView = (a: AssetRecord) =>
    (a.references ?? []).map(spec => {
      try {
        return { spec, images: resolveRef(project, spec).map(i => ({ label: i.label, url: fileUrl(i.file) })) };
      } catch (e) {
        return { spec, images: [], error: e instanceof Error ? e.message : String(e) };
      }
    });

  /** The assets whose standing references point at this one */
  const usedBy = (id: string) => project.listAssets().filter(b => b.references?.some(r => r === `ref:${id}` || r.startsWith(`ref:${id}/`))).map(b => b.id);

  /** The style guide as the Style guide page shows it: files turned into URLs, colours read from the palette file */
  const styleView = () => {
    const guide = project.styleGuide();
    const paletteFile = guide.palette.file ? path.resolve(project.styleDir, guide.palette.file) : undefined;
    const found = !!paletteFile && fs.existsSync(paletteFile);
    // the palette's own strips are images too, but nothing to reference
    const strips = [guide.providerStyle.pixellab.colorImage, guide.palette.file?.replace(/\.[^.]+$/, '.png')];
    const image = (file: string) => {
      const abs = path.resolve(project.styleDir, file);
      return { file, url: fs.existsSync(abs) ? fileUrl(abs) : undefined };
    };
    return {
      guide,
      palette: { file: guide.palette.file, found, colours: found ? readPaletteFile(paletteFile).map(hex) : [] },
      references: guide.references.map(image),
      available: styleImages(project.styleDir).filter(f => !guide.references.includes(f) && !strips.includes(f)).map(image),
      /** how a prompt reads with this guide */
      prompt: buildPrompt(project, { description: '<the asset>' }),
    };
  };

  const has = (p: Parameters<Providers['has']>[0]) => providers.has(p);

  /** An asset's stage as the Production board and the Asset page show it, with its first next step */
  const stageView = (a: AssetRecord, ctx?: StageContext) => {
    const s = assetStage(project, a, ctx);
    const next = assetNextSteps(project, a, s, ctx);
    return {
      stage: s.stage,
      stageLabel: s.label,
      stages: s.stages,
      nextStage: s.next,
      next,
      qa: a.qa ? { ...a.qa, current: s.facts.qaCurrent } : undefined,
      review: a.review,
    };
  };

  /**
   * A kit as the Studio page draws it: each body's frames (after the lock) and
   * anchors in every direction, flipped ones included, each part's image per
   * direction and z, the slots and rules, the last sweep.
   */
  const kitView = (id: string) => {
    const { asset, kit } = kitOf(project, id);
    const bodies = kit.bodies.filter(b => project.hasAsset(b)).map(b => {
      const body = project.asset(b);
      const frames = project.framesOnDisk(b, 'frames');
      const animations = Object.fromEntries(
        Object.entries(frames)
          .filter(([a]) => !body.animations[a]?.derived)
          .map(([a, dirs]) => [
            a,
            {
              fps: body.animations[a]?.fps ?? 10,
              directions: Object.fromEntries(
                Object.entries(dirs).map(([d, files]) => {
                  const anchors = anchorsFor(project, kit, b, a, d);
                  return [d, { frames: files.map(fileUrl), anchors: anchors ?? null, joints: Object.fromEntries(Object.keys(kit.joints).map(j => [j, kit.joints[j][b]?.[a]?.[d] ?? null])) }];
                })
              ),
            },
          ])
      );
      return { id: b, canvas: body.canvas, pivot: body.pivot, directions: body.directions, mirror: body.mirror, locked: kit.lock[b] !== false, animations, thumbnail: thumbnail(b) };
    });
    const parts = Object.fromEntries(
      Object.entries(kit.parts).map(([name, part]) => {
        const images = Object.fromEntries(asset.directions.flatMap(d => {
          const f = project.listFrameFiles(id, 'frames', name, d)[0];
          return f ? [[d, fileUrl(f)]] : [];
        }));
        return [name, { ...part, images, z: Object.fromEntries(Object.keys(images).map(d => [d, zOf(kit, name, d)])) }];
      })
    );
    return {
      id,
      description: asset.description,
      directions: asset.directions,
      mirror: asset.mirror,
      partCanvas: asset.canvas,
      neck: kit.head.neck,
      headScale: kit.head.scale,
      slots: kit.slots,
      rules: kit.rules,
      tints: kit.tints,
      lock: kit.lock,
      parts,
      bodies,
      sweep: kit.sweep ?? null,
      gaps: anchorGaps(project, id),
      stage: assetStage(project, asset).stage,
    };
  };

  /** The recipes for an asset (by its kind) or for the project, each with its estimate and whether it would be a task */
  const recipesView = (assetId?: string) => {
    const asset = assetId && project.hasAsset(assetId) ? project.asset(assetId) : undefined;
    if (assetId && !asset) throw new HttpError(404, `No asset ${assetId}`);
    return {
      stages: STAGES.map(st => ({ id: st, label: STAGE_LABELS[st] })),
      perDayUsd: project.config().budgets.perDayUsd ?? null,
      recipes: RECIPES.filter(r => (asset ? r.kinds?.includes(asset.kind) : true)).map(r => {
        const defaults = asset ? { assetId: asset.id } : {};
        let judgement: boolean | null = null;
        let estimate: { text: string; usd: number | null; basis: string; note: string } | null = null;
        try {
          const { args } = parseArgs(r, defaults);
          judgement = needsJudgement(project, r, args);
          const e = r.estimate(project, args as never, has);
          estimate = { text: formatEstimate(e), usd: e.usd, basis: e.basis, note: e.note };
        } catch {
          // needs more inputs than the asset gives: the form asks for them
        }
        return {
          id: r.id,
          title: r.title,
          description: r.description,
          kinds: r.kinds,
          inputs: z.toJSONSchema(r.inputs, { io: 'input', unrepresentable: 'any' }),
          defaults,
          judgement,
          estimate,
          paid: r.steps(project, (parseArgsSafe(r, defaults) ?? {}) as never).some(st => st.paid),
        };
      }),
    };
  };
  const parseArgsSafe = (r: (typeof RECIPES)[number], args: Record<string, unknown>) => {
    try {
      return parseArgs(r, args).args;
    } catch {
      return undefined;
    }
  };
  const estimateOf = (t: Task) => {
    const e = estimateTask(project, has, t);
    return { ...e, text: formatEstimate(e) };
  };
  const depsReady = (t: Task) => t.dependsOn.every(d => hasTask(project, d) && ['review', 'done'].includes(readTask(project, d).status));

  /** A task as the Queue page lists it */
  const taskRow = (t: Task) => ({
    id: t.id,
    rev: t.rev,
    kind: t.kind,
    title: t.title,
    status: t.status,
    priority: t.priority,
    assetId: t.assetId,
    createdAt: t.createdAt,
    updatedAt: t.updatedAt,
    createdBy: t.createdBy,
    mode: modeOf(project, t),
    maxUsd: t.policy.maxUsd,
    dependsOn: t.dependsOn,
    ready: depsReady(t),
    claimLive: claimLive(t),
    estimate: estimateOf(t),
    last: t.thread.at(-1),
    thumbnail: t.assetId && project.hasAsset(t.assetId) ? thumbnail(t.assetId) : undefined,
  });

  /** One task with everything the Task page shows: file URLs, the frames before and after, linked requests and generations */
  const taskView = (t: Task) => {
    const dir = project.taskDir(t.id);
    const url = (rel?: string) => (rel && fs.existsSync(path.join(dir, rel)) ? fileUrl(path.join(dir, rel)) : undefined);
    const stage = scopeStage(project, t);
    const frames =
      t.assetId && project.hasAsset(t.assetId)
        ? scopeKeys(project, t).map(({ animation, direction }) => ({
            key: `${animation}/${direction}`,
            before: snapshotFrames(project, t.id, animation, direction).map(fileUrl),
            now: project.listFrameFiles(t.assetId!, stage, animation, direction).map(fileUrl),
          }))
        : [];
    const ids = new Set([...(t.result?.generations ?? [])]);
    const history = project.provenance().filter(e => e.task === t.id || ids.has(e.id));
    return {
      ...taskRow(t),
      task: t,
      stage,
      files: {
        mask: url(t.attachments.mask),
        paintover: url(t.attachments.paintover),
        references: t.attachments.references.map(r => ({ file: r, url: url(r) })),
        styleReferences: t.attachments.styleReferences.map(r => {
          const abs = path.join(project.styleDir, r);
          return { file: r, url: fs.existsSync(abs) ? fileUrl(abs) : undefined };
        }),
      },
      frames,
      requests: (t.result?.requests ?? [])
        .concat(db().requests({ limit: 500 }).filter(r => r.payload.task === t.id).map(r => r.id))
        .filter((id, i, all) => all.indexOf(id) === i)
        .map(id => db().request(id))
        .filter(Boolean)
        .map(r => ({ id: r!.id, kind: r!.kind, status: r!.status, title: r!.title })),
      history: history.map(e => ({ id: e.id, time: e.time, op: e.op, provider: e.provider, note: e.note, cost: e.cost })),
      dependencies: t.dependsOn.map(d => (hasTask(project, d) ? { id: d, title: readTask(project, d).title, status: readTask(project, d).status } : { id: d, missing: true })),
    };
  };
  const db = () => project.db();

  /** An asset's animations drawn from a skeleton motion: "walk" → { skeleton, motion } */
  const drawnFrom = (assetId: string) =>
    Object.fromEntries(Object.entries(project.asset(assetId).animations).flatMap(([name, spec]) => (spec.skeleton ? [[name, { skeleton: spec.skeleton.id, motion: spec.skeleton.animation }]] : [])));

  /** What the New asset form offers: canvases already in use, direction presets, skeleton motions */
  const briefOptions = () => {
    const assets = project.listAssets();
    const canvases = [...new Map(assets.map(a => [`${a.canvas.width}×${a.canvas.height}`, { ...a.canvas, used: assets.filter(x => x.canvas.width === a.canvas.width && x.canvas.height === a.canvas.height).map(x => x.id) }])).values()].sort(
      (a, b) => a.width * a.height - b.width * b.height
    );
    return {
      canvases,
      directions: PRESETS,
      mirror: project.config().defaults.mirror,
      motions: [
        ...project.listSkeletons().flatMap(sk => Object.keys(project.skeleton(sk).animations).map(m => ({ skeleton: sk, motion: m }))),
        ...listMotions(project).map(m => ({ motion: m.id, kind: '3d' })),
      ],
      render: project.styleGuide().render,
      ids: assets.map(a => a.id),
      /** reference assets and mockups to draw a new asset from, with their images */
      references: assets
        .filter(a => isReferenceKind(a))
        .map(a => ({ id: a.id, kind: a.kind, description: a.description, images: referenceImages(project, a).map(i => ({ label: i.label, url: fileUrl(i.file) })) })),
    };
  };

  /**
   * The keyframe strip saves one motion of a skeleton as a whole (its tracks
   * replace the old ones), then lists the frames drawn from it, which don't
   * change by themselves: the page offers to queue their redraw.
   */
  const saveMotion = (skeletonId: string, name: string | undefined, body: unknown) => {
    if (!name || !/^[a-z0-9][a-z0-9-_]*$/.test(name)) throw new HttpError(400, 'A motion name is lowercase letters, digits, - and _');
    const skeleton = project.skeleton(skeletonId);
    const motion = SkeletonAnimation.parse(body);
    const bones = new Set([...skeleton.bones.map(b => b.name), ...ROOT_TRACKS]);
    const unknown = Object.keys(motion.tracks).filter(t => !bones.has(t));
    if (unknown.length) throw new HttpError(400, `"${skeleton.id}" has no bone ${unknown.join(', ')}`);
    if (motion.contacts?.some(c => c >= motion.frames)) throw new HttpError(400, `Contacts must be frames below ${motion.frames}`);
    skeleton.animations[name] = motion;
    project.saveSkeleton(skeleton);
    project.record({ op: 'web_motion', note: `${skeleton.id}/${name}: ${motion.frames} frames, ${Object.keys(motion.tracks).length} tracks`, affectsExport: false });
    const redraw = project.listAssets().flatMap(a =>
      Object.entries(a.animations)
        .filter(([, spec]) => spec.skeleton?.id === skeleton.id && spec.skeleton.animation === name)
        .map(([animation]) => ({ assetId: a.id, animation, directions: a.directions.filter(d => !a.mirror[d] && project.listFrameFiles(a.id, 'raw', animation, d).length) }))
    );
    return { skeleton: skeleton.id, motion: name, saved: motion, redraw };
  };

  /** /api/tasks…: the Queue and Task pages */
  async function tasksApi(method: string, id: string | undefined, sub: string | undefined, query: URLSearchParams, body: unknown): Promise<unknown> {
    const b = (body ?? {}) as Record<string, unknown>;
    const rev = typeof b.rev === 'number' ? b.rev : undefined;
    if (!id && method === 'GET') {
      const status = query.get('status');
      return listTasks(project, { status: status ? (status.split(',') as Task['status'][]) : undefined, assetId: query.get('assetId') ?? undefined }).map(taskRow);
    }
    if (!id && method === 'POST') return taskView(createTask(project, TaskInput.parse(body), 'you'));
    if (id === 'order' && method === 'POST') {
      const ids = z.object({ ids: z.array(z.string()) }).parse(body).ids;
      return reorderTasks(project, ids).map(taskRow);
    }
    if (id === 'estimate' && method === 'GET') {
      const ids = (query.get('ids') ?? '').split(',').filter(Boolean);
      const list = ids.map(i => readTask(project, i));
      return { batch: batchEstimate(list.map(t => estimateTask(project, has, t))), tasks: list.map(t => ({ id: t.id, estimate: estimateOf(t) })) };
    }
    if (!id || !hasTask(project, id)) throw new HttpError(404, `No task ${id}`);
    if (!sub && method === 'GET') return taskView(readTask(project, id));
    if (!sub && method === 'PATCH') {
      const { rev: _rev, ...patch } = b;
      return taskView(editTask(project, id, TaskPatch.parse(patch), rev));
    }
    if (method === 'POST') {
      const text = typeof b.text === 'string' ? b.text : typeof b.note === 'string' ? b.note : '';
      const done = (t: Task) => taskView(t);
      if (sub === 'queue') return done(queueTask(project, id, rev));
      if (sub === 'cancel') return done(cancelTask(project, id, 'you', text || undefined));
      if (sub === 'accept') return done(acceptTask(project, id, text || undefined));
      if (sub === 'reopen') return done(reopenTask(project, id, text));
      if (sub === 'answer') return done(answerTask(project, id, text));
      if (sub === 'note') return done(addNote(project, id, 'you', text));
      if (sub === 'refs') return done(addReference(project, id, z.object({ name: z.string(), data: z.string() }).parse(b), rev));
      if (sub === 'markup') {
        const { rev: _rev, ...markup } = b;
        return done(await setMarkup(project, id, markup as Parameters<typeof setMarkup>[2], rev));
      }
      if (sub === 'reject') {
        const r = await rejectTask(project, id, text || undefined);
        return { ...taskView(r.task), restored: r.restored, warnings: r.warnings };
      }
    }
    if (sub === 'preview' && method === 'GET') {
      // what task_get shows Claude, so you can check it before queueing
      const t = readTask(project, id);
      const { images, missing } = await taskImages(project, t);
      return { images: images.map(i => ({ label: i.label, url: `data:image/png;base64,${i.png.toString('base64')}` })), missing };
    }
    throw new HttpError(404, `No route ${method} /api/tasks${id ? `/${id}` : ''}${sub ? `/${sub}` : ''}`);
  }

  async function api(method: string, parts: string[], query: URLSearchParams, body: unknown): Promise<unknown> {
    const [resource, id, sub] = parts;
    if (resource === 'instances' && method === 'GET') return instances();
    if (!project.isInitialised()) throw new HttpError(409, `No Atelier project at ${project.root}`);
    const db = project.db();

    if (resource === 'notes') {
      // standing direction notes (Phase 16): the style guide's (no assetId) or an asset's
      const home = (assetId: unknown) => {
        if (assetId === undefined || assetId === null || assetId === '') return {};
        if (typeof assetId !== 'string' || !project.hasAsset(assetId)) throw new HttpError(404, `No asset ${String(assetId)}`);
        return { assetId };
      };
      const noteError = (e: unknown) => (e instanceof Error && /^(No note|kinds are)/.test(e.message) ? new HttpError(400, e.message) : e);
      if (!id && method === 'GET') {
        const h = home(query.get('assetId'));
        const asset = h.assetId ? project.asset(h.assetId) : undefined;
        return { style: project.styleGuide().directionNotes, asset: asset?.directionNotes ?? null, applying: notesFor(project, asset), kind: asset?.kind ?? null };
      }
      const NoteBody = z.object({ assetId: z.string().nullable().optional(), text: z.string().min(1).max(500), prompt: z.boolean().optional(), kinds: z.array(AssetKind).optional(), task: z.string().optional() }).strict();
      if (!id && method === 'POST') {
        const b = NoteBody.parse(body);
        try {
          return addDirectionNote(project, home(b.assetId), { text: b.text, prompt: b.prompt, kinds: b.kinds, task: b.task, by: 'you' });
        } catch (e) {
          throw noteError(e);
        }
      }
      if (id && method === 'PATCH') {
        const b = z.object({ assetId: z.string().nullable().optional(), text: z.string().min(1).max(500).optional(), prompt: z.boolean().optional(), kinds: z.array(AssetKind).nullable().optional() }).strict().parse(body);
        try {
          return editDirectionNote(project, home(b.assetId), id, b);
        } catch (e) {
          throw noteError(e);
        }
      }
      if (id && method === 'DELETE') {
        const b = z.object({ assetId: z.string().nullable().optional() }).parse(body ?? {});
        try {
          removeDirectionNote(project, home(b.assetId), id);
          return { removed: id };
        } catch (e) {
          throw noteError(e);
        }
      }
    }

    if (resource === 'templates') {
      // task templates (Phase 16), in art/templates/
      if (!id && method === 'GET') return listTemplates(project);
      if (!id && method === 'POST') {
        const b = TaskTemplate.omit({ version: true, createdAt: true, updatedAt: true }).partial({ animations: true, instructions: true }).strict().parse(body);
        return saveTemplate(project, b);
      }
      if (id && method === 'DELETE') {
        try {
          deleteTemplate(project, id);
          return { deleted: id };
        } catch (e) {
          throw new HttpError(404, e instanceof Error ? e.message : String(e));
        }
      }
    }

    if (resource === 'work') {
      // Run the queue now (Phase 15): headless Claude Code, its progress kept in work_runs
      if (!id && method === 'GET') {
        const cfg = project.config().work;
        return { runs: listWork(project), budgetUsd: cfg.budgetUsd, schedule: queueSchedule(project) ?? null, claude: claudePath(), queued: listTasks(project, { status: ['queued'] }).length };
      }
      if (!id && method === 'POST') {
        const b = z.object({ budgetUsd: z.number().positive().max(1000).optional() }).parse(body ?? {});
        try {
          const { run } = await startWork(project, { budgetUsd: b.budgetUsd, trigger: 'web' });
          return run;
        } catch (e) {
          throw new HttpError(409, e instanceof Error ? e.message : String(e));
        }
      }
      if (id && sub === 'stop' && method === 'POST') return stopWork(project, id);
    }

    if (resource === 'export-frame' && method === 'GET') {
      const { buildExportFrame } = await import('../mcp/apps.js');
      return { html: buildExportFrame() };
    }

    if (resource === 'assistant') {
      try {
        const r = await assistant.json(method, parts.slice(1), body);
        if (r === undefined) throw new HttpError(404, 'Not found');
        return r;
      } catch (e) {
        if (e instanceof Error && /^No conversation /.test(e.message)) throw new HttpError(404, e.message);
        if (e instanceof Error && !(e instanceof HttpError) && !(e instanceof z.ZodError)) throw new HttpError(400, e.message);
        throw e;
      }
    }

    if (resource === 'status' && method === 'GET') {
      const style = project.styleGuide();
      return {
        project: { name: project.config().name, root: project.root },
        style: { render: style.render, projection: style.projection, promptPrefix: style.promptPrefix },
        budget: budgetStatus(project),
        keys: keyStatus(),
        pendingJobs: db.jobs({ status: 'pending' }).length,
        openRequests: db.requests({ status: 'pending' }).length,
        assets: project.listAssets().length,
        tasks: {
          /** review or blocked: waiting for you */
          waiting: listTasks(project, { status: ['review', 'blocked'] }).length,
          /** queued or claimed: waiting for Claude */
          queued: listTasks(project, { status: ['queued', 'claimed'] }).length,
        },
        /** recipe runs on the server (Phase 12); the last finished one, for the page's notifications */
        runs: (() => {
          const all = db.runs({ limit: 50 });
          const last = all.find(r => ['done', 'stopped', 'failed', 'interrupted'].includes(r.status));
          return {
            running: all.filter(r => r.status === 'running').length,
            waiting: all.filter(r => r.status === 'waiting').length,
            last: last ? { id: last.id, recipe: last.recipe, assetId: last.assetId, status: last.status, at: last.updatedAt } : undefined,
          };
        })(),
        reviews: listTasks(project, { status: ['review', 'blocked'] }).map(t => ({ id: t.id, title: t.title, status: t.status, at: t.updatedAt })),
        config: { budgets: project.config().budgets, assistant: project.config().assistant, work: { ...project.config().work, schedule: queueSchedule(project) }, assistantKey: !!assistantKey() },
      };
    }

    if (resource === 'config' && method === 'PATCH') {
      // the Settings page: budgets, the assistant and queue runs; keys stay in .env
      const b = BudgetPatch.parse(body);
      const { schedule, ...work } = b.work ?? {};
      project.updateConfig({ ...b, work });
      if (schedule !== undefined) setQueueSchedule(project, schedule);
      const c = project.config();
      return { budgets: c.budgets, assistant: c.assistant, work: { ...c.work, schedule: queueSchedule(project) } };
    }

    if (resource === 'next' && method === 'GET') {
      const assetId = query.get('assetId') ?? undefined;
      if (assetId && !project.hasAsset(assetId)) throw new HttpError(404, `No asset ${assetId}`);
      return projectNextSteps(project, { assetId });
    }

    if (resource === 'recipes') {
      if (!id && method === 'GET') return recipesView(query.get('assetId') ?? undefined);
      if (id && !sub && method === 'POST') {
        const b = z.object({ args: z.record(z.string(), z.unknown()).default({}), note: z.string().optional(), template: z.string().optional() }).parse(body ?? {});
        try {
          const r = await startRecipe(project, providers, id, b.args, { note: b.note, template: b.template });
          return r.kind === 'task' ? { kind: 'task', task: taskRow(r.task), estimate: { ...r.estimate, text: formatEstimate(r.estimate) } } : r;
        } catch (e) {
          if (e instanceof RecipeError || (e instanceof Error && /^(No (recipe|asset|template)|Template )/.test(e.message))) throw new HttpError(400, e.message);
          throw e;
        }
      }
    }

    if (resource === 'runs') {
      // waiting runs carry on as soon as anyone looks: requests answered here or in a widget, jobs finished
      await resumeRuns(project, providers).catch(e => log('runs:', e instanceof Error ? e.message : e));
      if (!id && method === 'GET') return listRuns(project, { assetId: query.get('assetId') ?? undefined, limit: Number(query.get('limit') ?? 30) });
      const row = id ? db.run(id) : undefined;
      if (!row) throw new HttpError(404, `No run ${id}`);
      if (!sub && method === 'GET') return viewRun(project, row);
      if (sub === 'stop' && method === 'POST') {
        try {
          return stopRun(project, id!);
        } catch (e) {
          throw new HttpError(400, e instanceof Error ? e.message : String(e));
        }
      }
    }

    if (resource === 'kits') {
      // the Studio page (Phase 13)
      if (!id && method === 'GET') return project.listAssets().filter(a => a.kind === 'kit').map(a => ({ id: a.id, description: a.description, bodies: a.kit?.bodies ?? [], parts: Object.keys(a.kit?.parts ?? {}).length }));
      if (!id || !project.hasAsset(id) || project.asset(id).kind !== 'kit') throw new HttpError(404, `No kit ${id}`);
      try {
        if (!sub && method === 'GET') return kitView(id);
        if (!sub && method === 'PATCH') {
          const b = z.object({ patch: z.record(z.string(), z.unknown()), recut: z.boolean().optional() }).parse(body);
          const r = await updateKit(project, id, b.patch, { recut: b.recut });
          return { ...kitView(id), changed: r.changed, warnings: r.warnings };
        }
        if (sub === 'track' && method === 'POST') {
          const b = z.object({ bodies: z.array(z.string()).optional() }).parse(body ?? {});
          const r = await trackAndLock(project, id, b.bodies);
          return { ...kitView(id), notes: [...r.lines, ...r.warnings] };
        }
        if (sub === 'sweep' && method === 'POST') {
          const b = z.object({ count: z.number().int().positive().max(500).optional(), seed: z.number().int().optional() }).parse(body ?? {});
          const r = await sweepKit(project, id, { count: b.count ?? 30, seed: b.seed });
          return { ...kitView(id), result: { count: r.count, frames: r.frames, failed: r.failed, checked: r.checked } };
        }
        if (sub === 'fix' && method === 'POST') {
          // Fix this beside a sweep issue: a task for Claude with the issue in words
          const issue = z.object({ kind: z.string(), where: z.string(), parts: z.array(z.string()).default([]), message: z.string() }).parse(body);
          const fixes: Record<string, string> = {
            scalp: 'Check the anchor on that frame (kit_update { anchors }) or the part\'s skirt and cut; then kit_sweep again.',
            region: 'Redraw the part in that direction with kit_part_add (masked, so the head stays), or trim its cut; then kit_sweep again.',
            z: "Fix the z of the parts or their slots for that direction (kit_update { slots | parts }).",
            jump: 'Look at the frames round it: a frame drawn off, or an anchor tracked wrong (kit_update { track } or { anchors }).',
            missing: 'Track the anchors: kit_update { track: true }.',
          };
          const t = createTask(project, { kind: 'note', title: `Kit ${id}: ${issue.kind} at ${issue.where}`, assetId: id, instructions: `The kit sweep found: ${issue.message} (${issue.where}${issue.parts.length ? `, ${issue.parts.join(', ')}` : ''}). ${fixes[issue.kind] ?? ''}`, status: 'queued' }, 'you');
          return taskRow(t);
        }
      } catch (e) {
        if (e instanceof HttpError) throw e;
        if (e instanceof Error && !(e instanceof z.ZodError)) throw new HttpError(400, e.message);
        throw e;
      }
    }

    if (resource === 'export' && method === 'POST' && !id) {
      // Ship: every asset's export and the combined content list
      const r = await exportProject(project);
      return { exported: r.exported.map(e => e.assetId), skipped: r.skipped, content: project.rel(r.content), items: r.items.length };
    }

    if (resource === 'motions') {
      // the Motions page (Phase 8): the game's and the library's 3D motions; edits and imports are free
      try {
        if (method === 'GET' && !id) {
          return {
            motions: listMotions(project),
            library: libraryDir(),
            characters: project
              .listAssets()
              .filter(a => a.rig && Object.keys(a.rig.rest).length)
              .map(a => ({ id: a.id, directions: Object.keys(a.rig!.rest), body: !!a.rig!.body })),
          };
        }
        if (method === 'POST' && id === 'import') {
          const b = MotionUpload.parse(body);
          const data = Buffer.from(b.data.slice(b.data.indexOf(',') + 1), 'base64');
          const r = await importMotionFile(project, { data, filename: b.name, id: b.id, into: b.into, clip: b.clip, inPlace: b.inPlace, overwrite: b.overwrite, tags: b.tags });
          return { ...r, file: undefined };
        }
        if (method === 'GET' && id === 'meshy') {
          // Meshy's library (Phase 18): free to list; importing is paid, so the page queues it for Claude
          return meshyCatalogue(project, { search: query.get('search') ?? undefined, category: query.get('category') || undefined, limit: Number(query.get('limit') ?? 60) || 60 });
        }
        if (method === 'POST' && id === 'blend') {
          const b = z
            .object({
              from: z.string(),
              to: z.string(),
              frames: z.number().int().min(2).max(120).optional(),
              at: z.number().int().nonnegative().optional(),
              toFrame: z.number().int().nonnegative().optional(),
              include: z.enum(['transition', 'all']).optional(),
              id: z.string().regex(/^[a-z0-9][a-z0-9-_]*$/).optional(),
              into: z.enum(['project', 'library']).optional(),
            })
            .strict()
            .parse(body);
          const r = blendStoredMotions(project, b);
          return { motion: r.motion, where: r.where, notes: r.notes, continueAt: r.continueAt, seam: null, history: historySummary(project, r.motion.id, r.where) };
        }
        if (method === 'POST' && id && sub === 'export') {
          const b = z.object({ rootMotion: z.boolean().optional() }).strict().parse(body ?? {});
          const r = exportMotion(project, { id, ...b });
          return { file: project.rel(r.file), url: fileUrl(r.file), bytes: r.bytes, warnings: r.warnings };
        }
        if (method === 'GET' && id && !sub) {
          const { motion, where } = getMotion(project, id);
          return { motion, where, seam: motion.loop ? describeSeam(seamReport(motion)) : null, history: historySummary(project, id, where) };
        }
        if (method === 'POST' && id && sub === 'edit') {
          const r = editStoredMotion(project, { ...MotionEditBody.parse(body), id });
          return { motion: r.motion, where: r.where, notes: r.notes, seam: r.motion.loop ? describeSeam(seamReport(r.motion)) : null, history: historySummary(project, r.motion.id, r.where) };
        }
        if (method === 'POST' && id && sub === 'history') {
          // undo, redo, or back to the motion as imported
          const b = z.object({ action: z.enum(['undo', 'redo', 'revert']), where: z.enum(['project', 'library']).optional() }).strict().parse(body);
          const r = stepHistory(project, id, b.action, b.where);
          return { motion: r.motion, where: r.where, notes: r.notes, seam: r.motion.loop ? describeSeam(seamReport(r.motion)) : null, history: historySummary(project, id, r.where) };
        }
        if (method === 'DELETE' && id && !sub) {
          const b = z.object({ where: z.enum(['project', 'library']).optional() }).strict().parse(body);
          const r = deleteMotion(project, id, b.where);
          return { where: r.where, notes: r.notes };
        }
        if (method === 'POST' && id && sub === 'preview') {
          // the motion on a character's projected skeleton, as animate_from_skeleton would send it
          const b = z.object({ assetId: z.string(), direction: z.string(), frames: z.number().int().min(2).max(64).optional() }).strict().parse(body);
          const asset = project.asset(b.assetId);
          const rest = asset.rig?.rest[b.direction];
          if (!rest) throw new HttpError(400, `"${asset.id}" has no rest pose facing ${b.direction}`);
          const motion = resolveMotion(project, undefined, { motion: id });
          const withBody = { ...motion, joints: resolveMotionFor(asset, id).joints };
          const frames = b.frames ?? motion.frames;
          return {
            frames: withBody.joints(rest.joints, { pitch: cameraPitch(project, asset), direction: b.direction }, frames),
            fps: frames / motion.duration,
            still: fileUrl(stillOf(project, asset, rest.animation, b.direction)),
            size: rest.size,
          };
        }
      } catch (e) {
        // an import whose id is taken: the page offers to replace it or keep both
        if (e instanceof MotionExistsError) throw new HttpError(409, e.message, { exists: { id: e.id, where: e.where, free: e.free } });
        if (e instanceof Error && !(e instanceof z.ZodError) && !(e instanceof HttpError)) throw new HttpError(400, e.message);
        throw e;
      }
    }

    if (resource === 'tasks') {
      try {
        return await tasksApi(method, id, sub, query, body);
      } catch (e) {
        // a refused move (reopen with no note, queue a done task) is the caller's mistake, not the server's
        if (e instanceof Error && !(e instanceof HttpError) && !(e instanceof TaskConflictError) && !(e instanceof z.ZodError)) throw new HttpError(400, e.message);
        throw e;
      }
    }
    if (resource === 'balance' && method === 'GET') {
      if (!balanceCache || Date.now() - balanceCache.time > 60_000 || query.get('refresh')) {
        const list = await balances(providers, IMAGE_PROVIDERS.filter(n => providers.has(n)), { project });
        balanceCache = { time: Date.now(), value: redactImages(list) };
      }
      return balanceCache.value;
    }
    if (resource === 'jobs' && method === 'GET') {
      return db.jobs({ limit: Number(query.get('limit') ?? 50) }).map(j => ({ ...j, op: { ...j.op, request: undefined } }));
    }
    if (resource === 'ledger' && method === 'GET') {
      return db.ledger({ limit: Number(query.get('limit') ?? 100), sessionId: query.get('session') ?? undefined });
    }
    if (resource === 'history' && method === 'GET') {
      const limit = Math.min(200, Math.max(1, Number(query.get('limit') ?? 200) || 200));
      return project.provenance(query.get('assetId') ?? undefined).slice(-limit).reverse().map(e => ({ ...e, request: undefined }));
    }

    if (resource === 'style' && method === 'GET') return styleView();
    if (resource === 'style' && method === 'PATCH') {
      const patch = StylePatch.parse(body);
      for (const file of patch.references ?? []) {
        if (!fs.existsSync(within(project.styleDir, file))) throw new HttpError(400, `No file art/style/${file}`);
      }
      project.updateStyleGuide(patch);
      return styleView();
    }

    if (resource === 'requests') {
      if (!id && method === 'GET') {
        const status = query.get('status') as 'pending' | 'done' | 'cancelled' | null;
        return db.requests({ status: status ?? undefined, limit: 100 });
      }
      const req = id ? db.request(id) : undefined;
      if (!req) throw new HttpError(404, `No request ${id}`);
      if (!sub && method === 'GET') {
        const candidates = req.kind === 'pick' ? (req.payload.candidates as string[]).map(rel => fileUrl(path.join(project.root, rel))) : undefined;
        const image = req.kind === 'mask' ? fileUrl(path.join(project.root, String(req.payload.image))) : undefined;
        const mask = req.kind === 'mask' && typeof req.result?.mask === 'string' ? fileUrl(path.join(project.root, req.result.mask)) : undefined;
        if (req.kind === 'pose') {
          const stills = Object.fromEntries(Object.entries(req.payload.poses as Record<string, PoseStart>).map(([d, p]) => [d, fileUrl(path.join(project.root, p.image))]));
          return { ...req, stills, motions: withMotions3d(project.skeleton(String(req.payload.skeleton))) };
        }
        return { ...req, candidates, image, mask };
      }
      if (!sub && method === 'POST') {
        const done = await submitRequest(project, id, body);
        // a recipe run waiting on this request carries on (Phase 12)
        resumeRuns(project, providers).catch(e => log('runs:', e instanceof Error ? e.message : e));
        return done;
      }
      if (sub === 'preview' && method === 'POST' && req.kind === 'pose') return posePreview(project, req, body);
      if (sub === 'cancel' && method === 'POST') {
        const cancelled = cancelRequest(project, id);
        resumeRuns(project, providers).catch(e => log('runs:', e instanceof Error ? e.message : e));
        return { cancelled };
      }
    }

    if (resource === 'widget') {
      // the widget preview (/widgets): free tools only, since nothing here asks before spending
      if (id === 'tools' && method === 'GET') return { tools: WIDGET_PREVIEW_TOOLS, uri: (await import('../mcp/apps.js')).widget().uri };
      if (id === 'resource' && method === 'GET') return (await widgetHost()).readWidget();
      if (id === 'call' && method === 'POST') {
        const b = z.object({ name: z.string(), arguments: z.record(z.string(), z.unknown()).optional() }).parse(body);
        if (!WIDGET_PREVIEW_TOOLS.includes(b.name) && !b.name.startsWith('ui_')) {
          throw new HttpError(403, `The widget preview only runs free tools; ${b.name} isn't one of them`);
        }
        return (await widgetHost()).callTool(b.name, b.arguments ?? {});
      }
    }

    if (resource === 'briefs') {
      if (method === 'GET') return briefOptions();
      if (method === 'POST') {
        try {
          return taskView(createBrief(project, body as Parameters<typeof createBrief>[1]));
        } catch (e) {
          if (e instanceof Error && !(e instanceof z.ZodError)) throw new HttpError(400, e.message);
          throw e;
        }
      }
    }

    if (resource === 'references' && method === 'POST') {
      const b = NewReference.parse(body);
      try {
        const r = await createReference(project, {
          id: b.id,
          description: b.description,
          pngs: b.images.map(i => Buffer.from(i.data.slice(i.data.indexOf(',') + 1), 'base64')),
          labels: b.split ? undefined : b.images.map((i, n) => slugLabel(path.basename(i.name, path.extname(i.name)), String(n + 1))),
          split: b.split,
        });
        return { assetId: r.asset.id, warnings: r.warnings };
      } catch (e) {
        if (e instanceof Error && !(e instanceof z.ZodError)) throw new HttpError(400, e.message);
        throw e;
      }
    }

    if (resource === 'skeletons') {
      if (!id || !project.hasSkeleton(id)) throw new HttpError(404, `No skeleton ${id}`);
      if (!sub && method === 'GET') return project.skeleton(id);
      if (sub === 'motions' && method === 'POST') return saveMotion(id, parts[3], body);
    }

    if (resource === 'assets') {
      if (!id && method === 'GET') {
        const ctx = stageContext(project);
        return project.listAssets().map(a => ({
          ...stageView(a, ctx),
          id: a.id,
          kind: a.kind,
          description: a.description,
          reference: isReferenceKind(a),
          references: a.references ?? [],
          labels: isReferenceKind(a) ? referenceImages(project, a).map(i => i.label) : undefined,
          status: a.status,
          canvas: a.canvas,
          animations: Object.keys(a.animations),
          directions: a.directions,
          pixel: project.isPixelArt(a),
          thumbnail: thumbnail(a.id),
          export: project.exportState(a.id),
        }));
      }
      if (!id || !project.hasAsset(id)) throw new HttpError(404, `No asset ${id}`);
      if (!sub && method === 'GET') {
        return {
          asset: project.asset(id),
          ...stageView(project.asset(id)),
          pixel: project.isPixelArt(project.asset(id)),
          export: project.exportState(id),
          frames: framesOf(id, 'frames'),
          raw: framesOf(id, 'raw'),
          candidates: listCandidates(project, id).map(c => ({ ...c, files: c.files.map(fileUrl) })),
          pending: project.pending(id).map(p => ({ id: p.id, kind: p.kind, provider: p.provider, animation: p.animation })),
          references: referencesView(project.asset(id)),
          images: isReferenceKind(project.asset(id)) ? referenceImages(project, project.asset(id)).map(i => ({ label: i.label, index: i.index, url: fileUrl(i.file) })) : undefined,
          usedBy: isReferenceKind(project.asset(id)) ? usedBy(id) : undefined,
        };
      }
      if (!sub && method === 'PATCH') {
        const patch = AssetPatch.parse(body);
        for (const r of patch.references ?? []) {
          try {
            resolveRef(project, r);
          } catch (e) {
            throw new HttpError(400, e instanceof Error ? e.message : String(e));
          }
        }
        const labels = patch.reference?.labels;
        if (labels) {
          const n = referenceImages(project, project.asset(id)).length;
          if (!isReferenceKind(project.asset(id))) throw new HttpError(400, `"${id}" is not a reference`);
          if (labels.length !== n) throw new HttpError(400, `"${id}" has ${n} image(s): give ${n} labels`);
          if (new Set(labels).size !== labels.length) throw new HttpError(400, 'Two images have the same label');
        }
        return project.editAsset(id, patch, 'web_edit').asset;
      }
      if (sub === 'extract' && method === 'POST') {
        // a free cut-out of what the marks show, into a reference (Claude's reference_extract, without the cleanup)
        const b = ExtractBody.parse(body);
        try {
          const r = await extractReference(project, providers, {
            assetId: id,
            id: b.id,
            description: b.description,
            image: `raw:${b.at}`,
            regions: b.regions,
            maskPng: b.mask ? Buffer.from(b.mask.slice(b.mask.indexOf(',') + 1), 'base64') : undefined,
            append: b.append,
          });
          return { assetId: r.assetId, created: r.created, pieces: r.pieces, warnings: r.warnings };
        } catch (e) {
          if (e instanceof Error && !(e instanceof z.ZodError)) throw new HttpError(400, e.message);
          throw e;
        }
      }
      if (sub === 'normalise' && method === 'POST') {
        const results = await normaliseAsset(project, { assetId: id });
        return results.map(r => ({ animation: r.animation, direction: r.direction, frames: r.frames, mirroredFrom: r.mirroredFrom, flags: r.report?.flags }));
      }
      if (sub === 'qa' && method === 'GET') return qaReport(project, id);
      if (sub === 'tiles' && method === 'PATCH') {
        // the tile picker (Phase 17): each tile's fields, replaced whole for the tiles given
        const b = z.object({ tiles: z.record(z.string(), z.object({ fields: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])) })) }).parse(body);
        const asset = project.asset(id);
        if (asset.kind !== 'tileset' || !asset.tileset) throw new HttpError(400, `"${id}" isn't a tileset`);
        const unknown = Object.keys(b.tiles).filter(t => !asset.tileset!.tiles[t]);
        if (unknown.length) throw new HttpError(400, `"${id}" has no tile ${unknown.join(', ')}`);
        const r = project.replaceAsset(id, a => {
          for (const [t, v] of Object.entries(b.tiles)) a.tileset!.tiles[t].fields = v.fields;
        }, 'tile_fields');
        return { tiles: r.asset.tileset!.tiles, changed: r.changed };
      }
      if (sub === 'objects' && method === 'POST') {
        // a scene's object picker (Phase 17): the dry run with pictures, then the cut (free)
        const b = z
          .object({
            dryRun: z.boolean().optional(),
            only: z.array(z.number().int().positive()).optional(),
            names: z.array(z.string().regex(/^[a-z0-9][a-z0-9-_]*$/)).optional(),
            into: z.enum(['assets', 'references']).optional(),
            sources: z.array(z.string()).optional(),
          })
          .strict()
          .parse(body ?? {});
        try {
          const r = await extractObjects(project, { assetId: id, ...b });
          return {
            objects: r.objects.map((o, i) => ({
              label: o.label,
              size: `${o.bbox.right - o.bbox.left + 1}×${o.bbox.bottom - o.bbox.top + 1}`,
              area: o.area,
              assetId: o.assetId,
              thumb: r.thumbnails?.[i] ? `data:image/png;base64,${r.thumbnails[i].toString('base64')}` : '',
            })),
            skipped: r.skipped,
            layerSets: listLayerSets(project, id).map(s => ({ genId: s.genId, layers: s.layers.length, matte: !!s.matte })),
          };
        } catch (e) {
          throw new HttpError(400, e instanceof Error ? e.message : String(e));
        }
      }
      if (sub === 'layout' && method === 'GET') {
        // a scene's layout (Phase 17): the props cut from it and where they stand
        const placed = scenePlacements(project, id);
        return { layout: placed.length ? sceneLayout(project, id) : null, opaque: project.asset(id).kind === 'scene' ? await isOpaque(resolveImage(project, project.asset(id), undefined).png).catch(() => false) : false };
      }
      if (sub === 'review-task' && method === 'POST') {
        // the art review (Phase 15): Fix this beside a finding
        const b = z.object({ index: z.number().int().nonnegative() }).parse(body);
        try {
          return taskRow(taskFromFinding(project, id, b.index));
        } catch (e) {
          throw new HttpError(400, e instanceof Error ? e.message : String(e));
        }
      }
      if (sub === 'qa-task' && method === 'POST') {
        // QA → task (Phase 12): Fix this beside an issue
        const issue = z.object({ level: z.enum(['error', 'warn', 'info']).default('warn'), where: z.string(), message: z.string() }).parse(body);
        return taskRow(await taskFromQaIssue(project, id, issue));
      }
      if (sub === 'effects' && method === 'POST' && !parts[3]) {
        // the Finishing tab (Phase 12): an effect or variant on or off, kept on the record either way, then re-normalised
        const b = z.object({ index: z.number().int().nonnegative().optional(), variant: z.string().optional(), off: z.boolean() }).parse(body);
        const asset = project.asset(id);
        if (b.variant === undefined && (b.index === undefined || !asset.effects[b.index])) throw new HttpError(400, `"${id}" has no effect ${b.index}`);
        if (b.variant !== undefined && !asset.variants[b.variant]) throw new HttpError(400, `"${id}" has no variant "${b.variant}"`);
        const r = project.replaceAsset(
          id,
          a => {
            const target = b.variant !== undefined ? a.variants[b.variant] : a.effects[b.index!];
            if (b.off) target.off = true;
            else delete target.off;
          },
          'web_edit'
        );
        if (r.changed.length && Object.keys(project.framesOnDisk(id, 'frames')).length) await normaliseAsset(project, { assetId: id });
        return { effects: project.asset(id).effects, variants: project.asset(id).variants };
      }
      if (sub === 'effects' && parts[3] === 'preview' && method === 'POST') {
        const b = z.object({ at: z.string().optional(), index: z.number().int().nonnegative().optional(), variant: z.string().optional() }).parse(body);
        try {
          const png = await previewEffect(project, id, b);
          return { image: `data:image/png;base64,${png.toString('base64')}` };
        } catch (e) {
          throw new HttpError(400, e instanceof Error ? e.message : String(e));
        }
      }
      if (sub === 'export' && method === 'POST') {
        const r = await exportAsset(project, id).catch(e => {
          throw new HttpError(400, e instanceof Error ? e.message : String(e));
        });
        return { sheet: project.rel(r.sheet), content: project.rel(r.content), preview: r.preview, warnings: r.warnings, export: project.exportState(id) };
      }
      if (sub === 'export-preview' && method === 'GET') {
        try {
          return previewBundle(project, project.asset(id));
        } catch (e) {
          throw new HttpError(400, e instanceof Error ? e.message : String(e));
        }
      }
      if (sub === 'model') {
        // the Model page (Phase 7): its edits are free and applied at once
        try {
          if (method === 'GET' && !parts[3]) return modelView(id);
          if (method === 'POST' && !parts[3]) {
            const edit = ModelEditBody.parse(body);
            const { changed } = await editModel(project, id, edit, 'web_model');
            return { ...(await modelView(id)), changed };
          }
          if (method === 'POST' && parts[3] === 'fit') {
            const b = z.object({ direction: z.string().optional(), pitch: z.number().min(0).max(90).optional(), keepFront: z.boolean().optional() }).strict().parse(body ?? {});
            const r = await fitModelView(project, { assetId: id, ...b });
            return { ...(await modelView(id)), warnings: r.warnings };
          }
          if (method === 'POST' && parts[3] === 'clips') {
            // keep one of a prompted clip's candidates (Phase 18): free
            const b = z.object({ keep: z.string(), as: z.string().regex(/^[a-z0-9][a-z0-9-_]*$/).optional(), drop: z.boolean().optional() }).strict().parse(body);
            const r = pickClip(project, { assetId: id, ...b });
            return { ...(await modelView(id)), kept: r.kept, dropped: r.dropped };
          }
          if (method === 'POST' && parts[3] === 'pose') {
            // the rigged model playing a motion or a clip (Phase 9), as frames for the page to play
            const b = z.object({ motion: z.string().optional(), clip: z.string().optional(), direction: z.string(), count: z.number().int().min(1).max(48).optional(), size: z.number().int().min(32).max(512).optional() }).strict().parse(body);
            const count = b.count ?? 12;
            const frames: string[] = [];
            for (let i = 0; i < count; i++) {
              const [img] = await renderRigImages(project, { assetId: id, motion: b.motion, clip: b.clip, at: count > 1 ? i / count : 0, direction: b.direction, passes: ['lit'], size: b.size ?? 200, supersample: 2 });
              frames.push(`data:image/png;base64,${img.png.toString('base64')}`);
            }
            const asset = project.asset(id);
            const clip = b.clip ? asset.model?.rig?.clips.find(c => c.name === b.clip) : undefined;
            const seconds = b.motion ? motionSeconds(getMotion(project, b.motion!).motion) : clip ? clip.frames / clip.fps : 1;
            return { frames, fps: count / Math.max(seconds, 1e-6) };
          }
          // Phase 14: the report card, the direction audit, scores and texture painting (all free)
          if (method === 'GET' && parts[3] === 'report') {
            const card = await reportCard(project, id);
            if (!card) return { score: null, stills: [] };
            const url = (b: Buffer) => `data:image/png;base64,${b.toString('base64')}`;
            return { score: card.record.score, source: card.record.source, stills: card.stills.map(({ still, render, ...s }) => ({ ...s, still: url(still), render: url(render) })) };
          }
          if (method === 'POST' && parts[3] === 'audit') {
            const b = z.object({ rename: z.object({ from: z.string(), to: z.string() }).optional(), keep: z.string().optional() }).strict().parse(body ?? {});
            if (b.rename) return { ...(await modelView(id)), notes: renameStill(project, id, b.rename) };
            if (b.keep) return { ...(await modelView(id)), notes: [`Kept as reference ${await keepStillAsReference(project, id, { direction: b.keep })}.`] };
            const r = await directionAudit(project, { assetId: id });
            return { ...(await modelView(id)), notes: r.notes, entries: r.entries };
          }
          if (method === 'POST' && parts[3] === 'score') {
            const b = z.object({ tournament: z.string().optional(), pick: z.boolean().optional(), all: z.boolean().optional() }).strict().parse(body ?? {});
            const s = await scoreModels(project, id, b);
            return { ...(await modelView(id)), notes: s.notes, standings: s.models.map(m => ({ ...m, score: { total: m.score.total, iou: m.score.iou, colour: m.score.colour } })) };
          }
          if (method === 'POST' && parts[3] === 'texture') {
            const uvs = z.array(z.number()).max(400000);
            const b = z
              .object({
                paint: z.object({ uvs, radius: z.number().min(0).max(32).optional() }),
                to: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
                sampleAt: uvs.optional(),
                fromStill: z.boolean().optional(),
                grow: z.number().int().min(0).max(32).optional(),
                dryRun: z.boolean().optional(),
              })
              .strict()
              .parse(body);
            const r = await editModelTexture(project, { assetId: id, ...b });
            return { ...(await modelView(id)), notes: r.notes, sheet: `data:image/png;base64,${r.sheet.toString('base64')}` };
          }
          if (method === 'POST' && parts[3] === 'render') {
            const b = z
              .object({
                animation: z.string().regex(/^[a-z0-9][a-z0-9-_]*$/).optional(),
                directions: z.union([z.string(), z.array(z.string()).min(1)]).optional(),
                output: z.enum(['direct', 'pixel']).optional(),
                engine: z.enum(['builtin', 'blender']).optional(),
              })
              .strict()
              .parse(body ?? {});
            const animation = b.animation ?? 'stand';
            // free outputs only: a redraw is paid, so the page queues it as a task instead
            const r = await rotateFromModel(project, providers, { assetId: id, animation, directions: b.directions, engine: b.engine, output: b.output ?? (project.styleGuide().render === 'pixel' ? 'pixel' : 'direct') });
            await normaliseAsset(project, { assetId: id, animation });
            return { ...(await modelView(id)), animation, warnings: r.warnings };
          }
        } catch (e) {
          if (e instanceof Error && !(e instanceof z.ZodError) && !(e instanceof HttpError)) throw new HttpError(400, e.message);
          throw e;
        }
      }
      if (sub === 'rig') {
        // the skeleton editor opened from the Asset page: joints are applied straight away (free)
        try {
          const starts = await poseStarts(project, { assetId: id, skipMissing: true });
          if (method === 'GET' && !parts[3]) {
            const skeleton = project.skeleton(starts.skeleton);
            return {
              ...starts,
              stills: Object.fromEntries(Object.entries(starts.poses).map(([d, p]) => [d, fileUrl(path.join(project.root, p.image))])),
              motions: withMotions3d(skeleton),
              skeletonData: skeleton,
              drawnFrom: drawnFrom(id),
            };
          }
          if (method === 'POST' && parts[3] === 'preview') return previewPose(project, starts.skeleton, body, project.asset(id));
          if (method === 'POST' && !parts[3]) return applyPoseEdit(project, { assetId: id, skeleton: starts.skeleton, starts: starts.poses, input: body, op: 'web_pose' });
        } catch (e) {
          if (e instanceof Error && !(e instanceof z.ZodError) && !(e instanceof HttpError)) throw new HttpError(400, e.message);
          throw e;
        }
      }
    }
    throw new HttpError(404, `No route ${method} /api/${parts.join('/')}`);
  }

  /**
   * Every running Atelier web app (one per project), for the project switcher,
   * with each one's open request count so work waiting elsewhere is visible.
   */
  async function instances() {
    const byRoot = new Map<string, { name: string; root: string; url: string; open: string; kind: string; self: boolean; openRequests?: number }>();
    const own = project.isInitialised() ? project.db().requests({ status: 'pending' }).length : undefined;
    byRoot.set(project.root, {
      name: project.isInitialised() ? project.config().name : path.basename(project.root),
      root: project.root,
      url: selfUrl,
      open: pageUrl(selfUrl, project.root, 'work'),
      kind: opts.kind ?? 'mcp',
      self: true,
      openRequests: own,
    });
    await Promise.all(
      listInstances()
        .filter(i => i.pid !== process.pid || i.port !== Number(new URL(selfUrl).port))
        .map(async i => {
          if (byRoot.has(i.root)) return;
          let openRequests: number | undefined;
          let name = i.name;
          try {
            const r = await fetch(`${i.url}/api/status`, { headers: { [TOKEN_HEADER]: projectToken(i.root) }, signal: AbortSignal.timeout(1500) });
            const body = (await r.json()) as { project?: { name?: string }; openRequests?: number };
            if (!r.ok) return;
            openRequests = body.openRequests;
            name = body.project?.name ?? name;
          } catch {
            return; // not answering: leave it out
          }
          if (!byRoot.has(i.root)) byRoot.set(i.root, { name, root: i.root, url: i.url, open: pageUrl(i.url, i.root, 'work'), kind: i.kind, self: false, openRequests });
        })
    );
    return [...byRoot.values()].sort((a, b) => Number(b.self) - Number(a.self) || a.name.localeCompare(b.name));
  }

  function send(res: http.ServerResponse, status: number, body: string | Buffer, type: string, headers: Record<string, string> = {}) {
    res.writeHead(status, {
      'Content-Type': type,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      // no other site may frame the app (and have its buttons clicked) or embed what it serves
      'Content-Security-Policy': "frame-ancestors 'none'; base-uri 'none'; object-src 'none'",
      'Cross-Origin-Resource-Policy': 'same-origin',
      'Referrer-Policy': 'same-origin',
      ...headers,
    });
    res.end(body);
  }

  /**
   * A file from the game's art/ folder, which may be someone else's: never
   * served as a page or a script on the web app's own address, where it could
   * use the app's token. Anything that isn't a picture, a model or data is a
   * download, and an SVG opened by itself runs nothing.
   */
  function sendProjectFile(res: http.ServerResponse, file: string) {
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return send(res, 404, 'Not found', 'text/plain');
    const type = PROJECT_MIME[path.extname(file).toLowerCase()];
    send(res, 200, fs.readFileSync(file), type ?? 'application/octet-stream', {
      'Content-Security-Policy': "sandbox; default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
      ...(type ? {} : { 'Content-Disposition': 'attachment' }),
    });
  }

  function sendFile(res: http.ServerResponse, file: string) {
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return send(res, 404, 'Not found', 'text/plain');
    send(res, 200, fs.readFileSync(file), MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream');
  }

  /** A 3D motion on a character's own body, without copying it into the game (the page only looks) */
  function resolveMotionFor(asset: AssetRecord, id: string) {
    const { motion } = getMotion(project, id);
    const body = bodyOf(project, asset, cameraPitch(project, asset));
    return { joints: (rest: Joints, camera: { pitch: number; direction: string }, frames: number) => motionJoints3d(body, motion, rest, camera, frames) };
  }

  /** A skeleton's animations, then the 3D motions (Phase 8) that don't share a name with one: humanoids only, since 3D motions move humanoid bodies */
  function withMotions3d(skeleton: { animations: Record<string, unknown>; body?: string }): string[] {
    return poseMotions(project, skeleton);
  }

  /** Everything the Model page needs: the record, the GLB, the camera, the stills and what was rendered */
  let blenderFound: boolean | undefined;
  /** whether Blender runs, checked once (it's slow to start) */
  function blenderAvailable(): boolean {
    return (blenderFound ??= !!blenderPath());
  }

  async function modelView(id: string) {
    const asset = project.asset(id);
    const model = modelOf(project, asset) ?? null;
    const style = project.styleGuide();
    const raw = project.framesOnDisk(id, 'raw');
    const stills: Record<string, Record<string, { url: string; width: number; height: number }[]>> = {};
    for (const [animation, dirs] of Object.entries(raw)) {
      for (const [direction, files] of Object.entries(dirs)) {
        if (asset.mirror[direction]) continue;
        const list = [];
        for (const f of files.slice(0, 1)) {
          const size = await imageSize(f);
          list.push({ url: fileUrl(f), width: size.width, height: size.height });
        }
        (stills[animation] ??= {})[direction] = list;
      }
    }
    const glb = model ? modelPath(project, asset, model) : undefined;
    return {
      asset: { id, kind: asset.kind, description: asset.description, canvas: asset.canvas, pivot: asset.pivot, baselineY: asset.baselineY, directions: asset.directions, mirror: asset.mirror },
      model,
      glb: glb && fs.existsSync(glb) ? fileUrl(glb) : null,
      view: viewOf(style, asset),
      camera: (() => {
        const v = viewSourceOf(style, asset);
        return { source: v.source, pitchFrom: v.pitchFrom, kind: asset.kind, text: describeViewSource(v) };
      })(),
      workingScale: style.resolution.workingScale,
      render: style.render,
      light: lightVector(style.light.direction),
      yaws: Object.fromEntries(asset.directions.map(d => [d, yawOf(d) ?? null])),
      presets: Object.fromEntries(['compass-8', 'compass-16', 'yaw-32'].map(p => [p, PRESETS[p]])),
      stills,
      rendered: Object.fromEntries(Object.entries(asset.animations).filter(([, a]) => a.rendered).map(([name, a]) => [name, a.rendered])),
      export: project.exportState(id),
      // Phase 14: the angle each still was drawn at, the models scored, and the render engine
      drawnAt: asset.drawnAt ?? {},
      drawnOff: DRAWN_OFF,
      history: (asset.modelHistory ?? []).map(m => ({ file: m.file, source: m.source, tournament: m.tournament, score: m.score ? { total: m.score.total, iou: m.score.iou, at: m.score.at } : undefined })),
      engine: { name: project.config().render.engine, blender: blenderAvailable() },
      shadows: Object.keys(project.framesOnDisk(id, 'shadow')),
    };
  }

  function within(base: string, rel: string): string {
    const resolved = path.resolve(base, rel);
    if (resolved !== base && !resolved.startsWith(base + path.sep)) throw new HttpError(403, 'Outside the project');
    return resolved;
  }

  const server = http.createServer(async (req, res) => {
    try {
      const hostHeader = (req.headers.host ?? '').replace(/:\d+$/, '');
      if (!['127.0.0.1', 'localhost', '[::1]'].includes(hostHeader)) throw new HttpError(403, 'Bad Host');
      const url = new URL(req.url ?? '/', `http://${req.headers.host}`);
      const method = req.method ?? 'GET';
      if (method !== 'GET' && method !== 'HEAD') {
        const origin = req.headers.origin; // "null" from a sandboxed frame
        if (origin && origin !== `http://${req.headers.host}`) throw new HttpError(403, 'Cross-origin request refused');
        if (!(req.headers['content-type'] ?? '').includes('application/json')) throw new HttpError(415, 'Send JSON');
      }

      if (url.pathname.startsWith('/api/')) {
        if (!sameSecret(req.headers[TOKEN_HEADER] as string | undefined, token)) {
          throw new HttpError(401, 'This needs a link from Atelier: ask Claude for the web app, or run `atelier web` in the game\'s folder, and open the link it gives.');
        }
        let body: unknown;
        if (method !== 'GET') {
          const chunks: Buffer[] = [];
          for await (const c of req) chunks.push(c as Buffer);
          const text = Buffer.concat(chunks).toString('utf8');
          body = text ? JSON.parse(text) : {};
        }
        const parts = url.pathname.slice(5).split('/').filter(Boolean).map(decodeURIComponent);
        // the assistant's turns stream (Phase 15)
        if (parts[0] === 'assistant' && project.isInitialised() && (await assistant.stream(method, parts, body, res))) return;
        const result = await api(method, parts, url.searchParams, body);
        return send(res, 200, JSON.stringify(result ?? null), MIME['.json']);
      }
      if (url.pathname.startsWith('/files/')) {
        if (!sameSecret(url.searchParams.get('k'), filesKey)) throw new HttpError(401, 'This file needs its full link from the web app');
        const rel = url.pathname.slice(7).split('/').map(decodeURIComponent).join(path.sep);
        return sendProjectFile(res, within(project.art, rel));
      }
      if (url.pathname.startsWith('/vendor/three/')) {
        const rel = url.pathname.slice('/vendor/three/'.length).split('/').map(decodeURIComponent).join(path.sep);
        if (!/^(build|examples)[\\/]/.test(rel)) throw new HttpError(404, 'Not found');
        return sendFile(res, within(THREE_DIR, rel));
      }
      if (url.pathname.startsWith('/vendor/')) {
        const spec = VENDOR[url.pathname.slice(8)];
        if (!spec) throw new HttpError(404, 'Not found');
        return sendFile(res, vendorFile(spec));
      }
      if (url.pathname === '/' || url.pathname === '/index.html') return sendFile(res, path.join(STATIC_DIR, 'index.html'));
      if (url.pathname === '/widgets') return sendFile(res, path.join(STATIC_DIR, 'widget-host.html'));
      return sendFile(res, within(STATIC_DIR, url.pathname.slice(1)));
    } catch (e) {
      const status =
        e instanceof HttpError ? e.status : e instanceof TaskConflictError ? 409 : e instanceof z.ZodError || e instanceof SyntaxError ? 400 : 500;
      const message = e instanceof z.ZodError ? z.prettifyError(e) : e instanceof Error ? e.message : String(e);
      if (status === 500) log('web:', message);
      send(res, status, JSON.stringify({ error: message, ...(e instanceof HttpError ? e.extra : {}) }), MIME['.json']);
    }
  });

  const tries = opts.maxTries ?? 20;
  for (let i = 0; i <= tries; i++) {
    const port = opts.port === 0 ? 0 : opts.port + i;
    const ok = await new Promise<boolean>((resolve, reject) => {
      const onError = (e: NodeJS.ErrnoException) => {
        server.off('listening', onListening);
        if (e.code === 'EADDRINUSE' && opts.port !== 0) resolve(false);
        else reject(e);
      };
      const onListening = () => {
        server.off('error', onError);
        resolve(true);
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(port, host);
    });
    if (ok) break;
    if (i === tries) throw new Error(`No free port in ${opts.port}–${opts.port + tries}`);
  }
  const port = (server.address() as AddressInfo).port;
  const url = `http://127.0.0.1:${port}`;
  selfUrl = url;
  const unregister = registerInstance({
    pid: process.pid,
    port,
    url,
    root: project.root,
    name: project.isInitialised() ? project.config().name : path.basename(project.root),
    kind: opts.kind ?? 'mcp',
    startedAt: new Date().toISOString(),
  });
  return {
    url,
    port,
    close: () =>
      new Promise<void>(resolve => {
        widgetClient?.then(c => c.close()).catch(() => {});
        void assistant.close().catch(() => {});
        clearInterval(schedule);
        unregister();
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
