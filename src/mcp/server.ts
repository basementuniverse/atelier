import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { ElicitResultSchema, type CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { Project } from '../core/project.js';
import { envFilePath, keyStatus, log } from '../core/env.js';
import { NeedsConfirmation } from '../core/confirm.js';
import { PRESETS } from '../core/directions.js';
import { AssetKind, BoneTrack, CollisionShape, type AnimationCollision, Easing, Hex, PixelLabProportions, Projection, RenderStyle, SpriteMode, type Effect } from '../core/schema.js';
import {
  animateFromKeyframes,
  generatePose,
  depthWarning,
  animateFromPrompt,
  animateTransferMotion,
  findMotionPresets,
  assetContactSheet,
  cleanStrays,
  collectPending,
  extractPaletteTo,
  generateCharacter,
  importFrames,
  normaliseAsset,
  previewGif,
  quantiseAsset,
  retimeAnimation,
  type OpResult,
} from '../core/ops.js';
import { cancelPending } from '../core/pipeline.js';
import { setMirror } from '../core/mirror.js';
import {
  editImage,
  generateImage,
  generateRotation,
  listCandidates,
  removeBackground,
  selectCandidate,
  type CandidateSet,
} from '../core/generate.js';
import { proxyPreview } from '../core/proxy.js';
import { editLudoSheet, upscaleStill } from '../core/sheets.js';
import { defaultOutput, fitModelView, generateModel, modelOf, modelSheet, renderModelImages } from '../core/models.js';
import { budgetStatus } from '../core/costs.js';
import { balances, formatBalances } from '../core/balance.js';
import { formatIssues, qaReport, qaWalkCycle } from '../core/qa.js';
import { cancelRequest, createAnnotateRequest, createLookRequest, createMaskRequest, createModelRequest, createPickRequest, createPoseRequest, createReviewRequest, waitForRequest } from '../core/human.js';
import { drawOnFrames, numbered, qaAnnotations, type AnnotationDraft } from '../core/annotate.js';
import { decomposeLayers, extractObjects, layerSheet, listLayerSets, resolveImage } from '../core/layers.js';
import { createReference, extractReference, generateReference, referenceSheet, sheetViews } from '../core/refsheets.js';
import { isReferenceKind, referenceImages, resolveRef } from '../core/references.js';
import { generateTileset, importTileSheet } from '../core/tiles.js';
import { animateFromSkeleton, cameraPitch, createSkeleton, estimateRest, renderGuides, resolveSkeleton, restSheet, setMotion } from '../core/rig.js';
import { exportMotion } from '../core/vrma.js';
import { LUDO_POSES } from '../providers/ludo.js';
import { motionFromVideo } from '../core/videoMotion.js';
import { SEAM_WARN_STEPS, blendStoredMotions, claimMotionId, deleteMotion, describeSeam, editStoredMotion, forgetHistory, getMotion, historySummary, libraryDir, listMotions, motionFacts, motionFrom2D, saveMotion, stepHistory, summarise, type MotionSummary } from '../core/motions.js';
import { estimateBodyFromRest, estimateBodySam3d, importMeshy, importMotionFile, meshyCatalogue } from '../core/motionImport.js';
import { bodyOf } from '../core/motion3d.js';
import { motionSheet } from '../core/mannequin.js';
import { addModelClip, animateFromModel, candidatesSheet, clipCandidates, heldSheet, performanceSheet, pickClip, setHeld, renderRigImages, rigModel } from '../core/rigmodel.js';
import { editModelTexture, shareModel } from '../core/modeltools.js';
import { MOTION_TEMPLATE_NAMES, QUADRUPED_TEMPLATE_NAMES, humanoid, type MotionTemplate, type QuadrupedTemplate } from '../core/skeleton.js';
import { collisionForExport, collisionPreview, computeAnimationCollision, computeCollision, paletteSwapAsset, setEffect } from '../core/effects.js';
import { setCutout } from '../core/cutout.js';
import { attachmentSheet, setAttachmentKeyframes } from '../core/attachments.js';
import { setNormalMap } from '../core/normals.js';
import { DEFAULT_MAX_COLOURS, deriveStyle } from '../core/style.js';
import { describeViewSource, viewSourceOf } from '../core/view.js';
import { DEFAULT_COLOURS, setPixelate } from '../core/pixelate.js';
import { listGenerations, revertAsset } from '../core/revert.js';
import { claimLive, claimTask, completeTask, createTask, hasTask, listTasks, modeOf, OPEN_STATUSES, readTask, updateTask } from '../core/tasks.js';
import { batchEstimate, estimateTask, formatEstimate } from '../core/estimate.js';
import { beforeAfterSheet, taskImages, taskSummary } from '../core/taskview.js';
import { Annotation, TaskKind, TaskMode, TaskScope, TaskStatus, type Task } from '../core/schema.js';
import { exportAsset, exportProject } from '../export/export.js';
import { IMAGE_PROVIDERS, Providers } from '../providers/registry.js';
import { redactImages } from '../providers/images.js';
import { startWebServer, type WebServer } from '../web/server.js';
import { defaultPort, findServing, listInstances } from '../web/registry.js';
import { pageUrl } from '../web/access.js';
import { annotated, annotationsOf } from './annotations.js';
import { fitWithin } from '../image/raw.js';
import { contactSheet } from '../image/sheet.js';
import { assetVersion, clientHasWidgets, registerApps, uiMeta } from './apps.js';
import { modelTournament, reportCard, type Standings } from '../core/tournament.js';
import { registerModelTools } from './models.js';
import { registerReviewTools } from './review.js';
import { registerDirectionTools } from './direction.js';
import { registerTileTools } from './tiles.js';
import { isOpaque, latestMatte, matteScene } from '../core/scene.js';
import { notesFor, withTemplate } from '../core/direction.js';
import { PLAYBOOK_URI, registerWorkflow } from './workflow.js';
import { registerKitTools } from './kit.js';
import { assetStage, stageContext, stageLine } from '../core/stage.js';
import { formatSuggestions, projectNextSteps } from '../core/nextsteps.js';
import { recipe as recipeOf } from '../core/recipes/index.js';

const VERSION = '0.2.0';

/**
 * Watch tool registrations: give each tool its annotations, and keep what was
 * registered, so the version the server reports changes with any tool's schema (QA 7.6: a client kept showing animate_from_model's old
 * schema after an update). Returns the hash of what was registered so far.
 */
function watchSchemas(server: McpServer): () => string {
  const seen: string[] = [];
  const register = server.registerTool.bind(server) as (...args: unknown[]) => unknown;
  (server as unknown as { registerTool: (...args: unknown[]) => unknown }).registerTool = (...args: unknown[]) => {
    const name = args[0] as string;
    const config = annotated(name, args[1] as { title?: string; description?: string; inputSchema?: z.ZodRawShape; _meta?: Record<string, unknown> });
    let schema: unknown;
    try {
      schema = config.inputSchema ? z.toJSONSchema(z.object(config.inputSchema), { unrepresentable: 'any' }) : null;
    } catch {
      schema = Object.keys(config.inputSchema ?? {});
    }
    seen.push(JSON.stringify([name, config.title, config.description, schema, annotationsOf(name)]));
    return register(name, config, ...args.slice(2));
  };
  return () => crypto.createHash('sha256').update([...seen].sort().join('\n')).digest('hex').slice(0, 10);
}

type Content = CallToolResult['content'][number];

function text(value: unknown): Content {
  return { type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) };
}

function image(png: Buffer, mimeType = 'image/png'): Content {
  return { type: 'image', data: png.toString('base64'), mimeType };
}

/** A tool's reply: content blocks, or with structuredContent for its widget (Phase 10) */
type Reply = Content[] | { content: Content[]; structuredContent?: Record<string, unknown> };

async function run(fn: () => Promise<Reply> | Reply): Promise<CallToolResult> {
  try {
    const r = await fn();
    return Array.isArray(r) ? { content: r } : r;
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
      `Still running: ${r.pending.map(p => `${p.id} (${p.provider}, ${p.jobs.length} job(s))`).join(', ')}.`,
      'Call job_wait with the id (or the assetId) later to fetch the results; nothing is lost.'
    );
  }
  if (r.warnings.length) lines.push('Warnings:', ...r.warnings.map(w => `- ${w}`));
  return lines.join('\n');
}

const providerArg = z
  .enum(IMAGE_PROVIDERS)
  .optional()
  .describe("pixellab | ludo | openai | replicate. Default: routed by the style guide's render (pixel → pixellab first; painted/prerendered-3d → ludo first; replicate last)");
const referencesArg = z
  .array(z.string())
  .optional()
  .describe('Images of the subject to build on (a concept, an earlier design): "ref:<asset>" (every image of a reference, e.g. a turnaround), "ref:<asset>/<n or label>" ("ref:knight-sheet/front"), frame references ("raw:stand/s") or PNG paths relative to the project root. Default: the asset\'s own references (asset_create / asset_update { references }). PixelLab (one image: the one labelled front/s, else the first) and OpenAI (up to 4); not Ludo.');
const styleReferencesArg = z
  .array(z.string())
  .optional()
  .describe("Style references for this call instead of the style guide's references ([] for none): frame references, ref: specs or project-relative PNG paths");
const styleFromImageArg = z
  .string()
  .optional()
  .describe(
    'Another asset to draw this in the style of: its id ("hero"), or "<id>/<animation>/<direction>" for one still. PixelLab (pixel art): /generate-with-style-v2, sized to this canvas, which returns as many candidates as the size allows (9 at 65-84 px, 16 at 51-64, 4 at 86-170; n is ignored) for about 15 generations. Other providers: its stills as the style references. Not with styleReferences.'
  );

const timeoutArg = z.number().int().nonnegative().max(900).optional();
const sheetArg = z.enum(['touched', 'all', 'none']).optional().describe("the contact sheet returned: 'touched' (default) only the directions this call drew (and their flips), 'all', or 'none'");
const acceptSeamArg = z.boolean().optional().describe('use a looping motion whose seam jumps more than 1.5 typical steps anyway (paid calls refuse it otherwise, before anything is sent)');
const qaArg = z
  .object({
    minHeadRatio: z.number().min(0.5).max(1).optional().describe('default 0.88 (back views 0.05 lower)'),
    maxSeam: z.number().min(1).max(5).optional().describe("a loop's last → first change, in typical steps, above which it's redrawn (default 1.75, as qa_walk_cycle)"),
    retries: z.number().int().min(0).max(3).optional().describe('default 1'),
  })
  .optional()
  .describe("after import, compare each direction's head width with its still's and its loop's seam with its steps, and redraw the ones that failed (paid, within the budget) with a prompt saying what to keep (the head and proportions, the facing for back views, a seamless loop), keeping the closer drawing");
const fitDurationArg = z
  .boolean()
  .optional()
  .describe("play the guide video slowed to the nearest length Ludo's model takes (hydra 3–5 s, ignis 1–5 s, in half seconds), for this call only; without it, a guide whose length the model refuses is stopped before anything is sent");
const motionTemplateArg = z.enum([...MOTION_TEMPLATE_NAMES, ...QUADRUPED_TEMPLATE_NAMES] as [MotionTemplate | QuadrupedTemplate, ...(MotionTemplate | QuadrupedTemplate)[]]);
const skeletonIdArg = z.string().optional().describe("Default: the asset's skeleton, or the project's only one");

export type ServerOptions = {
  /** inject provider clients (tests) */
  providers?: Providers;
  /** start the companion web app immediately (the CLI does; tests don't) */
  startWeb?: boolean;
  /** asked before every paid call (the web app's assistant, Phase 15) */
  spendGate?: Project['spendGate'];
};

/** A tournament's standings as lines, best first */
function standingsLines(s: Standings): string[] {
  return [
    'Standings (total = mean IoU − 0.3 × colour distance − flat-model penalties):',
    ...s.models.map((m, i) => `${i + 1}. ${m.source} ${m.genId ?? m.file}: total ${m.score.total}, IoU ${m.score.iou}, colour ${m.score.colour}, flat ${m.score.flat.whole}/${m.score.flat.head}${m.score.back !== undefined ? `, back ${m.score.back}` : ''}${m.current ? ' (current)' : ''}`),
    ...s.notes,
  ];
}

/** 'not exported' | 'up to date' | 'stale: …' */
function exportLabel(state: ReturnType<Project['exportState']>): string {
  if (!state.exported) return 'not exported';
  return state.stale ? `stale: changed since ${state.exportedAt.slice(0, 16).replace('T', ' ')} (${state.changesSince.join('; ')})` : 'up to date';
}

const mirrorPolicy = z.enum(['flip', 'generate']);
const MIRROR_HELP =
  "Default for new assets' east-facing directions: 'flip' (default) mirrors the west-facing ones, so they are never generated and cost nothing; 'generate' draws every direction, for designs that aren't symmetric (an item held in one hand, a one-sided cape). Ask the user which they want when it isn't obvious.";

const sizeSchema = z.object({ width: z.number().int().positive(), height: z.number().int().positive() });
const vecSchema = z.object({ x: z.number(), y: z.number() });

/** Told to every client on connect: how the task queue works, so "complete any queued tasks" needs no prompt */
export const INSTRUCTIONS = `Atelier makes 2D game art for one game project: a style guide, assets with fixed canvases, provider generation (paid, budgeted), local frame processing, QA and export.

Read the playbook (resource ${PLAYBOOK_URI}) at the start of a session: what the live runs taught about generators, durations and prompts. Every asset has a stage (concept → stills → directions → model → animated → checked → approved → exported; asset_get and asset_list show it), and next_steps (free) says what to do next. The proven pipelines are recipes, also prompts: new-prop, new-character, add-animation, fix-loop, vehicle-directions, audit-asset, what-next.

Reference images are assets of kind 'reference' (art direction, never exported): reference_create from images, reference_extract to cut props or a character out of a mockup (boxes, a mask, or a task's marks), reference_generate for variations, a turnaround or poses. Other assets draw from them with references: ["ref:<id>"] or ["ref:<id>/<label>"], per call or standing on the asset (asset_create / asset_update { references }).

3D models (Phase 7): generate_model (paid) makes a GLB of an asset from its still; model_fit_view (free) finds the view the still was drawn at; generate_rotation { method: 'model' } renders any number of directions (directionPreset compass-16 or yaw-32) at the asset's camera (style.views, by kind) with one scale; human_model opens the Model page.

Animated 3D characters (Phase 9): rig_model rigs an asset's model (Ludo, or Meshy through fal); animate_from_model plays a library motion or a clip (model_clip: Ludo's presets and prompted motions, also for animals) on it in any direction, as rendered frames (direct, pixel), a video for Ludo, or PixelLab keypoints.

3D motions (Phase 8): motion_list shows the game's and the shared library's (walks, attacks…); motion_import brings files (BVH, FBX, GLB, VRMA, SMPL) or Meshy's library in; animate_from_skeleton { motion }, skeleton_render_guides { motion }, export_cutout and animate_transfer_motion { motion } use them in any direction.

Standing direction notes (direction_note) on the style guide and on assets go into every prompt for them; pin one when the user says something should always hold. Task templates (template_list, template_save) hold instructions and recipe inputs the user reuses.

Human steps (human_pick, human_review, human_mask, human_pose, human_annotate, human_model) return a URL at once: give it to the user, open it in the browser, then job_wait. To show the user something on the frames, draw it with annotate_frames.

The task queue: the user writes tasks in the web app (Queue page) for you to do later. When asked to "complete queued tasks" (the complete-queued-tasks prompt has the full protocol): task_list (with the user's budgetUsd if they gave one), then for each ready task in order: task_claim, task_get (look at the images: they show what the user saw), do the work with the normal tools, normalise and QA, then task_complete with a summary. Policy "candidates": stop at a human_pick and complete with it. Policy "plan": spend nothing, task_update { plan }. A task's paint-over goes to edit_image { paintover } on its paintoverAt frame (its mask, if any, as mask); a brief's references and styleReferences go to generation as references and styleReferences. Need an answer? task_update { block: "<question>" } and move on: don't ask in chat mid-run. Never rewrite a task's instructions; write in its thread.`;

/** The processing protocol, as the complete-queued-tasks prompt hands it to Claude (SPEC §12, Phase 5) */
export function queuePrompt(args: { budgetUsd?: string; assetId?: string; limit?: string; tasks?: string }): string {
  const budget = args.budgetUsd ? Number(args.budgetUsd) : undefined;
  const ids = args.tasks?.split(/[\s,]+/).filter(Boolean);
  const scope = [
    ids?.length ? `only these tasks: ${ids.join(', ')}` : '',
    args.assetId ? `only tasks for asset "${args.assetId}"` : '',
    args.limit ? `at most ${args.limit} task(s)` : '',
  ].filter(Boolean);
  return `Using Atelier, complete the queued tasks${scope.length ? ` (${scope.join('; ')})` : ''}${budget ? ` within a budget of $${budget}` : ''}.

1. Plan. Call task_list${budget ? ` with budgetUsd ${budget}` : ''}${args.assetId ? ` and assetId "${args.assetId}"` : ''}. Work in its order, which is the queue's. Skip tasks that aren't ready (a dependency unfinished) or that another live session holds. Add up the estimates${budget ? `; if the batch is over $${budget}, say which tasks fit and do only those` : ''}.
2. Work. For each task:
   - task_claim, then task_get. Look at every image: the annotations are numbered to match their notes, the mask shows what may change, the paint-over shows what the user wants.
   - Do the work with the normal tools, then normalise_frames and qa_report for what changed. Finish with task_complete and a short summary of what you did and anything the user should check.
   - Masks and paint-overs are on raw frames (maskAt, paintoverAt). A paint-over: edit_image { paintover, mask if there is one } on that frame, with the instructions as the prompt; other frames in the scope get the same change by edit_image with the paint-over's result as reference, or by regenerating them. Annotations are on the scope's stage; their numbers match their notes.
   - A brief: the asset exists already. Draw it (generate_character, or generate_image for a prop) with the task's references as references and styleReferences as styleReferences (an asset with its own references, ref: ids picked in the brief, uses them when a call passes none: pass both when the task has references too), then each animation in brief.animations (animate_from_skeleton for one with a motion: { animation } for a skeleton motion, { motion } for a 3D one from motion_list; else animate_from_prompt with its frames and beats), at its fps.
   - A reference task: it's on a reference or a scene (mockup). Cut out what its boxes or mask show with reference_extract { taskId } into a new reference with a clear description (cleanup "redraw" when the cut is cluttered or partly hidden), then reference_generate what the instructions ask for (variations, a turnaround, poses). Name new references after what they show. Note their ref: ids in the summary.
   - A recipe task: task_get shows the recipe's steps (recipe.steps) with its inputs filled in. Follow them; the instructions, if any, are the user's extra words.
   - A pose task: the joints were changed in the web app. Redraw the animations in scope with animate_from_skeleton, then skeleton QA.
   - Policy "candidates": generate variations, create a human_pick for them, and task_complete without waiting for the pick.
   - Policy "plan": spend nothing. Write the plan and its estimate with task_update { plan }, which blocks the task for the user's go-ahead.
   - A question you can't settle from the task: task_update { block: "<question>" }, then move on. Don't ask in chat: the user may not be there.
   - Batch provider work: submit every task's generations first (timeoutSec 0 or a short one), then collect with job_wait, so rate limits overlap instead of adding up.
   - Never rewrite a task's instructions. If a budget refuses a call, stop submitting and say so.
3. Report. What's waiting for review, what's blocked and why, and the spend${budget ? ' against the budget' : ''}. Give the Queue page URL (web_app, then #/queue).`;
}

export function createServer(projectRoot: string, opts: ServerOptions = {}): McpServer {
  const project = new Project(projectRoot);
  project.spendGate = opts.spendGate;
  // the version is filled in once every tool is registered: the server keeps this object, not a copy
  const info = { name: 'atelier', version: VERSION };
  const server = new McpServer(info, { instructions: INSTRUCTIONS });
  const schemaHash = watchSchemas(server);
  const providers = opts.providers ?? new Providers();

  let web: Promise<WebServer> | undefined;
  /**
   * The project's web app: one already serving this project (e.g. `atelier
   * web`) is reused, otherwise this process starts its own. A reused one is
   * checked on every call, since it can be stopped at any time.
   */
  const ensureWeb = async (): Promise<WebServer> => {
    project.assertInitialised();
    const config = project.config().web;
    if (!config.enabled) throw new Error('The web app is disabled (atelier.json web.enabled = false).');
    if (web) {
      const current = await web.catch(() => undefined);
      if (current && (!current.external || listInstances().some(i => i.url === current.url))) return current;
      web = undefined;
    }
    web = (async (): Promise<WebServer> => {
      const existing = await findServing(project.root);
      if (existing) {
        log(`Web app: reusing ${existing.url} (started by ${existing.kind === 'web' ? '`atelier web`' : 'another MCP server'})`);
        return { url: existing.url, port: existing.port, close: async () => {}, external: true };
      }
      const w = await startWebServer(project, providers, { port: config.port ?? defaultPort(project.root), kind: 'mcp' });
      log(`Web app: ${w.url}`);
      return w;
    })();
    try {
      return await web;
    } catch (e) {
      web = undefined;
      throw e;
    }
  };
  if (opts.startWeb && project.isInitialised() && project.config().web.enabled) {
    ensureWeb().catch(e => log('Web app failed to start:', e instanceof Error ? e.message : e));
  }
  server.server.onclose = () => {
    web?.then(w => w.close()).catch(() => {});
    project.close();
  };

  registerApps(server, project);
  registerWorkflow(server, project);
  registerKitTools(server, project, providers);
  registerModelTools(server, project);
  registerReviewTools(server, project);
  registerDirectionTools(server, project);
  registerTileTools(server, project, providers);
  /** A recipe task's steps, as task_get shows them */
  const recipeTaskView = (r: { id: string; args: Record<string, unknown> }) => {
    try {
      const rc = recipeOf(r.id);
      return { id: r.id, title: rc.title, args: r.args, steps: rc.instructions(project, rc.inputs.parse(r.args) as never) };
    } catch (e) {
      return { id: r.id, args: r.args, error: e instanceof Error ? e.message : String(e) };
    }
  };
  /** The web app's URL for a hash route, for a widget's link; undefined when it can't start */
  const webLink = async (route: string): Promise<string | undefined> => {
    try {
      return pageUrl((await ensureWeb()).url, project.root, route);
    } catch {
      return undefined;
    }
  };
  // ---------------------------------------------------------------------------
  // Elicitation (Phase 20): small questions to the user, where the client can ask them
  // ---------------------------------------------------------------------------

  /** Whether the client takes form elicitation (an empty elicitation capability means form, from before modes) */
  const canAsk = (): boolean => {
    const e = server.server.getClientCapabilities()?.elicitation as Record<string, unknown> | undefined;
    return !!e && (!!e.form || !Object.keys(e).length);
  };
  /**
   * Ask the user something through the client, outside the conversation. Undefined when the client
   * can't ask, the user declines or cancels, or nobody answers in five minutes: nothing may depend on it.
   */
  const askUser = async (message: string, properties: Record<string, Record<string, unknown>>): Promise<{ answered: 'accept' | 'decline' | 'cancel' | 'none'; content?: Record<string, unknown> }> => {
    if (!canAsk()) return { answered: 'none' };
    const requestedSchema = { type: 'object' as const, properties, required: Object.keys(properties) };
    try {
      const caps = server.server.getClientCapabilities()?.elicitation as Record<string, unknown>;
      const r = caps.form
        ? await server.server.elicitInput({ mode: 'form', message, requestedSchema: requestedSchema as never }, { timeout: 300_000 })
        : await server.server.request({ method: 'elicitation/create', params: { message, requestedSchema } }, ElicitResultSchema, { timeout: 300_000 });
      return { answered: r.action, content: r.content as Record<string, unknown> | undefined };
    } catch (e) {
      log('elicitation:', e instanceof Error ? e.message : e);
      return { answered: 'none' };
    }
  };
  /**
   * A paid call that refuses until a flag is passed (NeedsConfirmation: a loop that jumps at its seam,
   * a typical body for a chibi) asks the user instead, where the client can, and runs again with the flag
   * on their yes. Where it can't, the refusal is as it always was.
   */
  const confirming = async <A extends Record<string, unknown>>(args: A, go: (a: A) => Promise<Reply>): Promise<Reply> => {
    try {
      return await go(args);
    } catch (e) {
      if (!(e instanceof NeedsConfirmation) || args[e.flag]) throw e;
      const r = await askUser(e.question, { go: { type: 'boolean', title: 'Go ahead anyway', default: false } });
      if (r.answered === 'accept' && r.content?.go === true) {
        const out = await go({ ...args, [e.flag]: true });
        const said = text(`The user was asked and said go ahead (${e.flag}: true).`);
        return Array.isArray(out) ? [said, ...out] : { ...out, content: [said, ...out.content] };
      }
      if (r.answered === 'none') throw e;
      throw new Error(`${e.reason} Nothing was sent: the user was asked whether to go ahead anyway and said no. Don't pass ${e.flag}; fix what's wrong, or ask them in the conversation.`);
    }
  };

  /** Content plus the frame viewer widget's data */
  const framesView = async (content: Content[], v: { assetId: string; stage?: 'raw' | 'frames'; animation?: string; direction?: string; qa?: { status: string; issues: unknown[] } }) => ({
    content,
    structuredContent: { view: 'frames', ...v, version: assetVersion(project, v.assetId), pixel: project.isPixelArt(project.asset(v.assetId)), webUrl: await webLink(`asset/${v.assetId}`) },
  });

  /** A contact sheet; `directions` keeps it to the ones a call touched (Phase 6: a redraw of one direction returned every direction's sheet) */
  const sheetFor = async (assetId: string, stage: 'raw' | 'frames', animation?: string, directions?: string[]) => {
    try {
      return [image(await assetContactSheet(project, { assetId, stage, animation, maxWidth: 1200, directions }))];
    } catch {
      return [];
    }
  };
  /** sheet: 'touched' (default: the directions asked for), 'all' or 'none' */
  const sheetChoice = async (choice: 'touched' | 'all' | 'none' | undefined, assetId: string, stage: 'raw' | 'frames', animation: string | undefined, touched?: string[] | string) => {
    if (choice === 'none') return [];
    const asset = project.asset(assetId);
    const list = choice === 'all' || !Array.isArray(touched) ? undefined : touched.flatMap(d => [d, ...Object.entries(asset.mirror).filter(([, src]) => src === d).map(([t]) => t)]);
    return sheetFor(assetId, stage, animation, list);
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
        mirror: mirrorPolicy.optional().describe(MIRROR_HELP),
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
      description: "Project config, style guide summary, assets (each with its stage), pending provider jobs, which API keys are configured, and the first next steps. With more than 25 assets the list is counted by kind unless compact is false; compact true always counts.",
      inputSchema: { compact: z.boolean().optional().describe('count assets by kind instead of listing each (default: when there are more than 25)') },
    },
    args =>
      run(async () => {
        const keys = keyStatus();
        if (!project.isInitialised()) {
          return [text({ root: project.root, initialised: false, keys, envFile: envFilePath() })];
        }
        const style = project.styleGuide();
        const all = project.listAssets();
        const compact = args.compact ?? all.length > 25;
        const ctx = stageContext(project);
        const stages = new Map(all.map(a => [a.id, assetStage(project, a, ctx)]));
        const assets = all.map(a => ({
          id: a.id,
          kind: a.kind,
          status: a.status,
          stage: stages.get(a.id)!.stage,
          directions: a.directions.length,
          animations: Object.keys(a.animations),
          pending: project.pending(a.id).length,
          export: exportLabel(project.exportState(a.id)),
        }));
        const budget = budgetStatus(project);
        let webUrl: string | undefined;
        try {
          webUrl = pageUrl((await ensureWeb()).url, project.root);
        } catch (e) {
          webUrl = `unavailable: ${e instanceof Error ? e.message : e}`;
        }
        return [
          text({
            root: project.root,
            initialised: true,
            config: project.config(),
            style: { name: style.name, render: style.render, projection: style.projection, resolution: style.resolution },
            ...(compact
              ? {
                  assets: {
                    count: all.length,
                    byKind: Object.fromEntries([...new Set(all.map(a => a.kind))].map(k => [k, all.filter(a => a.kind === k).length])),
                    pending: assets.filter(a => a.pending).map(a => `${a.id} (${a.pending})`),
                    stale: assets.filter(a => a.export.startsWith('stale')).map(a => a.id),
                    byStage: Object.fromEntries([...new Set(assets.map(a => a.stage))].map(st => [st, assets.filter(a => a.stage === st).length])),
                    note: 'asset_list lists them; project_status { compact: false } for each one here',
                  },
                }
              : { assets }),
            keys,
            envFile: envFilePath(),
            spend: { session: budget.session, today: budget.today, allTime: budget.allTime, caps: budget.caps, run: budget.run, exceeded: budget.exceeded },
            openHumanRequests: project.db().requests({ status: 'pending' }).length,
            tasks: Object.fromEntries(OPEN_STATUSES.map(st => [st, listTasks(project, { status: [st] }).length]).filter(([, n]) => n)),
            webApp: webUrl,
            directionPresets: PRESETS,
            /** the first ten; next_steps lists them all (Phase 12) */
            nextSteps: formatSuggestions(projectNextSteps(project), 10).split('\n'),
          }),
        ];
      })
  );

  server.registerTool(
    'project_config_update',
    {
      title: 'Update project config',
      description:
        'Deep-merge a patch into art/atelier.json (null deletes a key). Fields: defaults{mirror: flip|generate}, export{dir,imageUrlPrefix,processors{textureAtlas,sprite,tileMap}}, budgets{perSessionUsd, perSessionUnits{"ludo:credits":n,"pixellab:generations":n}, usdPerUnit{"ludo:credits":0.01}}, web{enabled,port}.',
      inputSchema: { patch: z.record(z.string(), z.unknown()).describe('Partial atelier.json') },
    },
    ({ patch }) => run(() => [text(project.updateConfig(patch))])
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
        'Deep-merge a patch into the style guide (null deletes a key; arrays are replaced). Fields: render (pixel|painted|prerendered-3d; picks the default provider), projection, promptPrefix, negative[], palette{file (one #rrggbb per line, in art/style/), enforce: off|warn|quantise}, light{direction}, resolution{workingScale,downscaleKernel}, references[] (style reference images in art/style/: sent with every new image to providers that take one: PixelLab stills and pro characters, Ludo, OpenAI), providerStyle.pixellab{outline,shading,detail,view,colorImage,forceColors,characterMode: standard|pro,imageModel: pixflux|pro,characterFill: 0.3-1,proportions: preset name or {headSize,armsLength,legsLength,shoulderWidth,hipWidth}}, providerStyle.ludo{artStyle,perspective,styleImage,animateModel,animateDuration}, providerStyle.openai{model,editModel,quality,background}, providerStyle.fal{model: trellis-2|hunyuan3d|sam3d, endpoints{name: endpoint id}}, views{default{pitch (degrees the camera looks down; default from projection: side 0, three-quarter 30, top-down 50), mode: orthographic|perspective, fov, directions (a preset for 3D work: compass-8|compass-16|yaw-32)}, byKind{<asset kind>{pitch, mode, fov, directions}: a camera per kind, e.g. characters nearly level and props from above}} (an asset view {…} changes it again; view{…} is the same as views.default), notes.',
      inputSchema: { patch: z.record(z.string(), z.unknown()).describe('Partial style guide') },
    },
    ({ patch }) => run(() => [text(project.updateStyleGuide(patch))])
  );

  server.registerTool(
    'style_guide_derive',
    {
      title: 'Derive a style guide from images',
      description:
        "Start a style guide from reference images, free, in two halves. What can be measured is done here: a shared palette (written to art/style/ and applied, replacing the palette of the same name), whether the art is pixels or smooth and its pixel size, and the images added to references (copied to art/style/refs/ if they're elsewhere). render and resolution change only while no asset has frames, since frames already drawn depend on them. Words can't be measured: the images come back in the result, so look at them yourself and write promptPrefix (their style, not their content), negative and light with style_guide_update, then adjust render if they look pre-rendered rather than painted, projection and provider settings. Existing wording is never touched. Then generate a few variations of a simple prop so the user can judge the match. dryRun measures and writes nothing.",
      inputSchema: {
        files: z.array(z.string()).optional().describe("image paths relative to the project root (PNG, JPEG or WebP). Default: the style guide's references"),
        maxColors: z.number().int().min(2).max(256).optional().describe(`palette size (default ${DEFAULT_MAX_COLOURS})`),
        name: z.string().regex(/^[\w-]+$/).optional().describe("palette file name without extension (default 'palette')"),
        dryRun: z.boolean().optional().describe('measure and report only'),
      },
    },
    args =>
      run(async () => {
        const r = await deriveStyle(project, args);
        const lines = ['Measured:'];
        for (const i of r.images) {
          const look = i.pixelArt ? `pixel art${i.pixelSize > 1 ? `, ${i.pixelSize} image px to each art pixel (about ${Math.round(i.width / i.pixelSize)}×${Math.round(i.height / i.pixelSize)} of art)` : ', drawn at this size'}` : 'smooth, no pixel grid';
          lines.push(`- ${i.file}: ${i.width}×${i.height}, ${i.colours} colours, ${look}`);
        }
        if (r.applied.length) lines.push('Applied:', ...r.applied.map(a => `- ${a}`));
        if (r.notApplied.length) lines.push('Not applied:', ...r.notApplied.map(a => `- ${a}`));
        if (r.colours.length) lines.push(`Palette: ${r.colours.join(' ')}`);
        if (!args.dryRun) lines.push(`Now look at the images below and write the rest with style_guide_update: promptPrefix describing their style, not their content; negative; light. Check render if they look pre-rendered (it's ${project.styleGuide().render}), projection and provider settings. promptPrefix is ${project.styleGuide().promptPrefix ? 'already set: replace it only if it no longer fits' : 'empty'}.`);
        const views: Content[] = [];
        for (const i of r.images) views.push(image(await fitWithin(fs.readFileSync(i.path), 1024, i.pixelArt ? 'nearest' : 'lanczos3')));
        return [text(lines.join('\n')), ...views];
      })
  );

  // ---------------------------------------------------------------------------
  // Assets
  // ---------------------------------------------------------------------------

  server.registerTool(
    'asset_create',
    {
      title: 'Create asset',
      description:
        'Create an asset record (for a reference image, use reference_create instead). Canvas, pivot and baseline are fixed per asset and every frame is normalised to them. directions: a preset ("8", "4", "side", "1") or a list of names. mirror: "flip" makes east-facing directions flips of west-facing ones (saves credits, but swaps anything held in one hand or worn on one side), "generate" draws every direction, or an explicit {target: source} map; the default is atelier.json defaults.mirror. If the design is clearly one-sided, or you are unsure, ask the user. Painted/3D styles are downscaled from about 1024px, so give them bigger canvases (128+) than pixel art.',
      inputSchema: {
        id: z.string().describe('lowercase id, e.g. "hero" or "goblin-archer"'),
        description: z.string().describe('What it looks like; used in prompts'),
        kind: AssetKind.optional(),
        canvas: sizeSchema.describe('Frame size in final pixels, e.g. {width:64,height:64}'),
        pivot: vecSchema.optional().describe('Sprite origin; default bottom-centre on the baseline'),
        baselineY: z.number().int().optional().describe('Row the feet stand on'),
        directions: z.union([z.string(), z.array(z.string())]).optional(),
        mirror: z.union([z.boolean(), mirrorPolicy, z.record(z.string(), z.string())]).optional(),
        references: z
          .array(z.string())
          .optional()
          .describe('Standing subject references for every generation of this asset that passes none: "ref:<reference>" (all its images), "ref:<reference>/<label>", frame references or paths. E.g. ["ref:knight-poses"] to draw a sprite from a character sheet.'),
      },
    },
    args =>
      run(() => {
        const { references, ...input } = args;
        for (const r of references ?? []) if (r.startsWith('ref:')) resolveRef(project, r);
        let asset = project.createAsset(input);
        if (references?.length) asset = project.updateAsset(asset.id, { references });
        const style = project.styleGuide();
        const notes: string[] = [];
        if (style.render !== 'pixel' && Math.max(asset.canvas.width, asset.canvas.height) < 96) {
          notes.push(`Note: ${style.render} art is drawn at about 1024px and shrunk to the canvas; at ${asset.canvas.width}×${asset.canvas.height} fine detail is lost. 128 or more keeps it.`);
        }
        return [text(asset), ...notes.map(n => text(n))];
      })
  );

  server.registerTool(
    'asset_set_mirror',
    {
      title: 'Set mirroring',
      description:
        'Change which directions of an asset are flipped copies. "generate" stops flipping: directions with a real view the provider already drew (PixelLab draws every rotation) get it back for free, the rest are listed to generate (generate_rotation / generate_character for still poses, animate_from_prompt with directions for animations). "flip" makes east-facing directions flips again (their current frames are kept aside). Re-normalise afterwards.',
      inputSchema: {
        assetId: z.string(),
        mirror: z.union([mirrorPolicy, z.boolean(), z.record(z.string(), z.string())]),
      },
    },
    args =>
      run(async () => {
        const r = await setMirror(project, args);
        const todo = Object.entries(r.needGenerating);
        return [
          text(
            [
              `Mirror: ${Object.keys(r.mirror).length ? Object.entries(r.mirror).map(([t, s]) => `${t} ← ${s}`).join(', ') : 'none (every direction is drawn)'}`,
              r.restored.length ? `Restored from the provider's real views: ${r.restored.join(', ')}` : '',
              r.mirrored.length ? `Now flipped: ${r.mirrored.join(', ')}` : '',
              todo.length ? `Still to generate:\n${todo.map(([a, d]) => `- ${a}: ${d.join(', ')}`).join('\n')}` : '',
              'Run normalise_frames to update frames/.',
            ]
              .filter(Boolean)
              .join('\n')
          ),
          ...(await sheetFor(args.assetId, 'raw')),
        ];
      })
  );

  server.registerTool(
    'asset_list',
    { title: 'List assets', description: 'All assets in the project, each with its stage and what the next one needs.', inputSchema: {} },
    () =>
      run(() => {
        const ctx = stageContext(project);
        return [
        text(
          project.listAssets().map(a => ({
            id: a.id,
            kind: a.kind,
            status: a.status,
            stage: stageLine(assetStage(project, a, ctx)),
            export: exportLabel(project.exportState(a.id)),
            canvas: a.canvas,
            directions: a.directions,
            animations: a.animations,
          }))
        ),
      ];
      })
  );

  server.registerTool(
    'asset_get',
    {
      title: 'Get asset',
      description: 'Asset record, its stage (and what the next one needs), frames on disk (raw and normalised), and pending provider jobs.',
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
        const stage = assetStage(project, project.asset(id));
        return [
          text({
            asset: project.asset(id),
            stage: { stage: stage.stage, next: stage.next, stages: stage.stages.map(s => `${s.id}${s.done ? ' ✓' : ''}`).join(' → ') },
            export: project.exportState(id),
            raw: summarise('raw'),
            frames: summarise('frames'),
            pending: project.pending(id).map(p => ({ id: p.id, kind: p.kind, provider: p.provider, animation: p.animation, jobs: p.jobs.length })),
            candidates: listCandidates(project, id).map(c => ({ genId: c.genId, count: c.files.length, target: c.target })),
            layers: listLayerSets(project, id).map(l => ({ genId: l.genId, count: l.layers.length, coverage: l.layers.map(x => x.coverage) })),
            // a proxy's GLB counts as the model when there is no other
            model: modelOf(project, project.asset(id)) ?? null,
          }),
        ];
      })
  );

  server.registerTool(
    'asset_update',
    {
      title: 'Update asset',
      description:
        'Deep-merge a patch into an asset record (e.g. canvas, pivot, baselineY, animations.walk.fps, animations.walk.contacts, attachmentPoints, defaultAnimation, status, references (standing subject references, e.g. ["ref:knight-poses"]), reference.labels for a reference\'s images; model.front { yaw, source: \'human\' } for a front set by hand (sources are default, fit and human), model.rig.front { yaw, source: \'human\' } for the rigged mesh\'s own front, model.colour { gamma } to lift a dark texture, view { pitch, mode, fov } for a camera of the asset alone, over the one for its kind (style.views), kind); null deletes a key. Recorded in the asset history. Use asset_set_mirror to change mirroring. After canvas/pivot/baseline changes, run normalise_frames. Returns what changed; full: true adds the whole record.',
      inputSchema: { id: z.string(), patch: z.record(z.string(), z.unknown()), full: z.boolean().optional().describe('also return the whole record') },
    },
    ({ id, patch, full }) =>
      run(() => {
        const r = project.editAsset(id, patch, 'asset_update');
        return [...(full ? [text(r.asset)] : []), text(r.changed.length ? `Changed: ${r.changed.join(', ')}` : 'Nothing changed.')];
      })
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

  server.registerTool(
    'asset_revert',
    {
      title: 'Revert to a generation',
      description:
        "Put an earlier generation back, free, from what its sources/ folder kept: no provider is called, and nothing in sources/ changes. Without genId, lists the generations that can be restored, newest first. A generation restores only what it made (a still, the rotations, one animation, one edited frame, a tileset), through the same fitting as the original import, on the asset as it is now; animations with normalised frames are normalised again, keeping effects and pixelate. A set of candidates needs index. Local work on those frames after that generation (import_frames, clean_strays, animate_retime) is replaced, and the result says so. Reverting a PixelLab character makes it the one later animations are drawn from. A 3D model or rig generation puts that model back, rig, front and fit included (earlier models are kept in modelHistory when a new one replaces them), and keeps the current one there. Layers, depth and joints aren't listed. Returns a contact sheet.",
      inputSchema: {
        assetId: z.string(),
        genId: z.string().optional().describe('the generation to restore (gen_…, from this list, asset_history or the web app\'s History page). Leave it out to list them'),
        index: z.number().int().positive().optional().describe('which candidate of a generate_variations set (1-based)'),
      },
    },
    ({ assetId, genId, index }) =>
      run(async () => {
        if (!genId) {
          const list = listGenerations(project, assetId);
          if (!list.length) return [text(`"${assetId}" has no generations to restore.`)];
          const short = (note = '') => (note.length > 80 ? `${note.slice(0, 77)}…` : note);
          return [text(list.map(g => `${g.genId}  ${g.time.slice(0, 16).replace('T', ' ')}  ${g.op}: ${g.restores.join(', ')}${g.note ? `  (${short(g.note)})` : ''}`).join('\n'))];
        }
        const r = await revertAsset(project, { assetId, genId, index });
        const lines = [`Restored from ${r.genId}: ${r.restored.join(', ')}.`];
        if (r.renormalised.length) lines.push(`Normalised again: ${r.renormalised.join(', ')}.`);
        if (r.warnings.length) lines.push('Warnings:', ...r.warnings.map(w => `- ${w}`));
        return [text(lines.join('\n')), ...(await sheetFor(assetId, r.renormalised.length ? 'frames' : 'raw'))];
      })
  );

  // ---------------------------------------------------------------------------
  // Generation (routed by render; provider overrides)
  // ---------------------------------------------------------------------------

  server.registerTool(
    'generate_character',
    {
      title: 'Generate character',
      description:
        "Generate a character's still pose in every direction the asset needs (mirrored directions are flipped locally), at its canvas size with the style guide applied. PixelLab creates a persistent character (4 or 8 directions) that animate_from_prompt can animate by id; Ludo/OpenAI draw the primary direction then rotate it (generate_image + generate_rotation). references: the character to build on. With PixelLab, standard mode rotates a south-facing sprite (e.g. an imported concept, \"raw:stand/s\") with /create-character-v3, and pro mode redraws a concept image; either way the result is a PixelLab character that animate_from_prompt can animate. The style guide's references are used by PixelLab pro mode, Ludo and OpenAI. Frames land in raw/<animation>/<direction>/ (animation defaults to 'stand'). Waits up to timeoutSec, then leaves jobs pending for job_wait. Returns a contact sheet.",
      inputSchema: {
        assetId: z.string(),
        extraPrompt: z.string().optional().describe('Appended to the asset description for this run'),
        seed: z.number().int().optional(),
        animation: z.string().optional().describe("Name for the single-frame pose (default 'stand')"),
        templateId: z.string().optional().describe('PixelLab body template: mannequin, bear, cat, dog, horse, lion'),
        proportions: PixelLabProportions.optional().describe(
          'PixelLab humanoid body proportions: a preset (default, chibi, cartoon, stylized, realistic_male, realistic_female, heroic) or multipliers 0.5-2 {headSize, armsLength, legsLength, shoulderWidth, hipWidth}, e.g. a dwarf {legsLength: 0.7, shoulderWidth: 1.3}. Default: style guide providerStyle.pixellab.proportions.'
        ),
        references: referencesArg,
        styleReferences: styleReferencesArg,
        styleFrom: z
          .string()
          .optional()
          .describe(
            "Another character to draw this one in the style of (its asset id): PixelLab's style character (/create-character-pro with style_character_id, 10-25 generations, 8 directions), every direction guided by that character's own. The natural way to make a kit's bodies or a cast look alike. It needs a PixelLab character of 8 directions; the size asked for grows to fit its figure."
          ),
        provider: providerArg,
        timeoutSec: timeoutArg,
      },
    },
    args =>
      run(async () => {
        const r = await generateCharacter(project, providers, args);
        return [text(opSummary(r)), ...(r.done.length ? await sheetFor(args.assetId, 'raw', args.animation ?? 'stand') : [])];
      })
  );

  server.registerTool(
    'generate_image',
    {
      title: 'Generate image',
      description:
        "Generate one still for an asset (prop, icon, tile, or one direction of a character) into raw/<animation>/<direction>/0001.png. The style prefix, asset description and facing are added to the prompt; the result is fitted to the canvas (× workingScale) standing on the pivot/baseline. The style guide's references are sent as style images (PixelLab then uses its Pro image model; OpenAI its edits endpoint); references adds images of the subject. Use generate_variations to get several to choose from.",
      inputSchema: {
        assetId: z.string(),
        prompt: z.string().optional().describe('Extra prompt for this image'),
        animation: z.string().optional().describe("default 'stand'"),
        direction: z.string().optional().describe("default 's' (or the asset's first direction)"),
        seed: z.number().int().optional(),
        transparent: z.boolean().optional().describe('default true'),
        references: referencesArg,
        styleReferences: styleReferencesArg,
        styleFrom: styleFromImageArg,
        provider: providerArg,
        timeoutSec: timeoutArg,
      },
    },
    args =>
      run(async () => {
        const r = await generateImage(project, providers, { ...args, n: 1 });
        const set = r.done.length ? listCandidates(project, args.assetId).find(c => c.genId === r.done[0]) : undefined;
        if (set) return candidateResult(args.assetId, r, set);
        return [text(opSummary(r)), ...(r.done.length ? await sheetFor(args.assetId, 'raw', args.animation ?? 'stand') : [])];
      })
  );

  server.registerTool(
    'generate_variations',
    {
      title: 'Generate variations',
      description:
        'Generate n candidates (2–8) for one still into candidates/<genId>/ without touching raw/. Review the returned sheet, then promote one with candidate_select, or ask the user with human_pick. Where widgets render, the result also shows the candidates to pick from.',
      inputSchema: {
        assetId: z.string(),
        n: z.number().int().min(2).max(8).optional().describe('default 4'),
        prompt: z.string().optional(),
        animation: z.string().optional(),
        direction: z.string().optional(),
        seed: z.number().int().optional(),
        references: referencesArg,
        styleReferences: styleReferencesArg,
        styleFrom: styleFromImageArg,
        provider: providerArg,
        timeoutSec: timeoutArg,
      },
      _meta: uiMeta(),
    },
    args =>
      run(async () => {
        const r = await generateImage(project, providers, { ...args, n: args.n ?? 4, candidates: true });
        const set = r.done.length ? listCandidates(project, args.assetId).find(c => c.genId === r.done[0]) : undefined;
        if (set) return candidateResult(args.assetId, r, set);
        return [text(opSummary(r))];
      })
  );

  /** A set of candidates: the summary, a sheet of them, and the picker where widgets render */
  async function candidateResult(assetId: string, r: OpResult, set: CandidateSet) {
    const out: Content[] = [text(opSummary(r) + `\nCandidates: ${set.genId} (${set.files.length}). Pick with candidate_select or human_pick.`)];
    out.push(
      image(
        await contactSheet([{ label: set.genId, note: `${set.files.length} candidate(s)`, frames: set.files.map(f => fs.readFileSync(f)), captions: set.files.map((_, i) => `#${i + 1}`) }], {
          title: `${assetId} — candidates`,
          maxWidth: 1200,
          smooth: project.styleGuide().render !== 'pixel',
        })
      )
    );
    return { content: out, structuredContent: { view: 'picker', assetId, genId: set.genId, target: set.target, pixel: project.isPixelArt(project.asset(assetId)) } };
  }

  server.registerTool(
    'candidate_select',
    {
      title: 'Select a candidate',
      description: 'Promote candidate #index (1-based) of a generate_variations set into raw/<animation>/<direction> (defaults to where the set was aimed).',
      inputSchema: {
        assetId: z.string(),
        genId: z.string().optional().describe('default: the latest set'),
        index: z.number().int().positive(),
        animation: z.string().optional(),
        direction: z.string().optional(),
      },
    },
    args =>
      run(async () => {
        const genId = args.genId ?? listCandidates(project, args.assetId).at(-1)?.genId;
        if (!genId) throw new Error(`"${args.assetId}" has no candidates`);
        const r = await selectCandidate(project, { ...args, genId });
        return [text(`${genId} #${args.index} → ${project.rel(r.file)}`), ...(await sheetFor(args.assetId, 'raw', r.animation))];
      })
  );

  server.registerTool(
    'generate_rotation',
    {
      title: 'Generate rotations',
      description:
        "Turn one still (raw/<animation>/<from>) into the asset's other non-mirrored directions. method 'redraw' (default): an image model draws each direction, which keeps a painted look best (PixelLab returns 8 rotations in one job; Ludo makes one camera-rotated image per direction, 0.5 credits each, from the larger original behind the still). method 'proxy' (Ludo Directional Sprites): builds a 3D model from the front view (prop 4 credits, hero 15), then renders each direction from it (0.5 credits each), so body shape, scale and details agree between directions. It reads as a 3D render, not a painting, and the back is invented unless proxy.backImage is given; try it with the user's approval when consistency matters more than brushwork. The model is kept, so later calls only pay for stills. proxy.preview shows a style for free once a model exists. Waits up to timeoutSec, then leaves jobs pending for job_wait; after that, call this again and it carries on from the last step. method 'model' (Phase 7): renders the asset's own 3D model (generate_model, or the Model page's boxes) at the asset's camera (style.views, by kind) in any directions, including directionPreset compass-16 or yaw-32, with one scale for all of them and the model's ground point on the pivot, so size and footing agree exactly; run model_fit_view first so the model keeps the source's size and front. Each render also gets the model's shadow on the ground beside it, for drop_shadow { shape: 'model' }. model.rig, model.motion or model.clip render the rigged model instead (at rest, or a pose `at` through the motion), with output redraw too, for a painted still in the motion's pose. Its frames are normalised straight away. Returns a contact sheet.",
      inputSchema: {
        assetId: z.string(),
        from: z.string().optional().describe("source direction (default 's')"),
        animation: z.string().optional().describe("default 'stand'"),
        directions: z.array(z.string()).optional().describe("subset to generate. With method 'proxy', naming the source direction renders it too, replacing the still (the original stays in sources/), so every direction matches."),
        method: z.enum(['redraw', 'proxy', 'model']).optional(),
        directionPreset: z.string().optional().describe("method 'model': a preset instead of a list (compass-8, compass-16, yaw-32), which becomes the asset's directions"),
        model: z
          .object({
            output: z.enum(['direct', 'pixel', 'redraw']).optional().describe("direct: the render as it is (free; right for prerendered-3d). pixel: the render, then the asset's pixelate recipe and palette (free). redraw: each render repainted in the source's style by an edit model (paid, one call a direction, or perImage directions to a call; provider replicate is Qwen-Image-Edit), laid back on the render's outline and checked against it. Default by render: pixel → pixel, painted → redraw, prerendered-3d → direct"),
            scale: z.number().positive().optional().describe("canvas px per model unit for every direction (default: model_fit_view's, so the model keeps the source's size; else one that fits every direction)"),
            supersample: z.number().int().min(1).max(4).optional().describe('samples per pixel along each side (default 3, or 1 for direct renders in pixel styles)'),
            styleImage: z.string().optional().describe('redraw: the picture whose style to keep (default: the larger original behind the fitted still)'),
            perImage: z.number().int().min(1).max(8).optional().describe('redraw: directions to a call, side by side in one image, so the model repaints them alike (default 1). Suits Qwen (provider replicate), which keeps the image\'s shape; OpenAI draws square or 3:2, so use 4 there'),
            pixel: z.enum(['local', 'pixellab']).optional().describe("pixel: 'local' (default, free) pixelates with the asset's recipe; 'pixellab' sends each render to PixelLab's /image-to-pixelart (about $0.02 a direction), drawn at the canvas size"),
            engine: z.enum(['builtin', 'blender']).optional().describe("what renders the model (default atelier.json render.engine). blender: Cycles light and the model's own soft shadow, needs Blender installed; rigs always use the built-in renderer"),
            rig: z.boolean().optional().describe('render the rigged model (rig_model) at rest instead of the static one'),
            motion: z.string().optional().describe('the rigged model posed by a library motion, `at` through it: e.g. a still in a carry pose to start animate_transfer_motion from (fromAnimation)'),
            clip: z.string().optional().describe("the rigged model posed by one of its clips, `at` through it"),
            at: z.number().min(0).max(1).optional().describe('how far through the motion or clip (default 0)'),
          })
          .optional(),
        proxy: z
          .object({
            model: z.enum(['prop', 'hero']).optional().describe("create3DModel generator. prop: 4 credits, brighter. hero: 15 credits, closer to the source's colours, softer on faces. Default prop."),
            style: z.string().optional().describe('Directional Sprites style: plain_3d (default: the closest colours), painted, render_3d, stylized_3d, animated_3d, cel_anime, cel_soft, cel_cartoon, flat, watercolor, comic, pixel_retro, pixel_art, pixel_hd, retro_3d. Everything but plain_3d repaints the character.'),
            styleParams: z.record(z.string(), z.unknown()).optional().describe("The style's settings, e.g. { ink: 'thin' } for painted"),
            perspective: z.enum(['horizon', 'low', 'isometric', 'high', 'top']).optional().describe('Camera height. Default by projection: three-quarter low, top-down high, side horizon. high is nearly overhead.'),
            image: z.string().optional().describe('The front view to model: a frame reference or a path. Default: the larger original behind the still'),
            backImage: z.string().optional().describe('The same character from behind, same scale and pose (prop only): a frame reference or a path. The back follows it instead of being invented.'),
            redraw: z.boolean().optional().describe('Redraw the image as a 3D render first (0.5 credits). Off by default: it came back in an A-pose, arms out.'),
            rebuild: z.boolean().optional().describe('Build a new model even though one exists for this image'),
            preview: z.boolean().optional().describe('Free: show the existing model in this style and camera, without writing frames or paying'),
          })
          .optional(),
        provider: providerArg,
        timeoutSec: timeoutArg,
      },
    },
    args =>
      run(async () => {
        if (args.method === 'proxy' && args.proxy?.preview) {
          const { method, proxy, model, directionPreset, ...shared } = args;
          const p = await proxyPreview(project, providers, { ...shared, ...proxy });
          return [text([`Preview of ${args.assetId}: nothing written, nothing charged.`, ...p.warnings].join('\n')), image(p.sheet)];
        }
        const r = await generateRotation(project, providers, args);
        if (args.method === 'model') {
          // renders are placed already, so normalising is only scaling (and the pixelate recipe): free
          const animation = args.animation ?? 'stand';
          const lines = [opSummary(r)];
          const output = args.model?.output ?? defaultOutput(project);
          if (!r.pending.length) {
            await normaliseAsset(project, { assetId: args.assetId, animation });
            lines.push(`Rendered from the model (${output}) and normalised ${animation}.${output === 'redraw' ? '' : ' Free.'}`);
          }
          return [text(lines.join('\n')), ...(r.pending.length ? [] : await sheetFor(args.assetId, 'frames', animation))];
        }
        return [text(opSummary(r)), ...(r.done.length ? await sheetFor(args.assetId, 'raw', args.animation ?? 'stand') : [])];
      })
  );

  server.registerTool(
    'edit_image',
    {
      title: 'Edit image',
      description:
        "Edit one raw frame with a text instruction, optionally limited by a mask (PNG, same size as the frame, white = area to change). paintover: an RGBA PNG of rough paint the frame's size (a task's paintover.png): it's laid over the frame and its area, grown by `grow` px, becomes the mask, so the provider redraws the paint cleanly in the sprite's style and leaves the rest. n > 1 writes candidates instead of replacing the frame (candidate_select puts one back on this frame). The result is brought to the frame's own size, not refitted; with a mask only the masked area is taken from it (feathered a few px) and the rest stays exactly the frame. An edit that moved, rescaled or cropped the figure (OpenAI treats a mask as a hint and may redraw everything) isn't applied: it's kept as a candidate and the result says why. OpenAI and Ludo take masks; PixelLab does not.",
      inputSchema: {
        assetId: z.string(),
        animation: z.string(),
        direction: z.string(),
        frame: z.number().int().positive().optional().describe('1-based, default 1'),
        prompt: z.string(),
        mask: z.string().optional().describe('PNG path relative to the project root'),
        paintover: z.string().optional().describe("RGBA PNG path relative to the project root, the raw frame's size: rough paint to redraw cleanly (joined with mask, if given)"),
        grow: z.number().int().min(0).max(64).optional().describe("px the paint-over's area grows by to make the mask; default about 3% of the frame's longer side"),
        reference: z.string().optional().describe('reference image: a path, a frame reference or a ref: spec ("ref:knight/front")'),
        n: z.number().int().min(1).max(4).optional(),
        provider: providerArg,
        timeoutSec: timeoutArg,
      },
    },
    args =>
      run(async () => {
        const r = await editImage(project, providers, args);
        return [text(opSummary(r)), ...(r.done.length ? await sheetFor(args.assetId, 'raw', args.animation) : [])];
      })
  );

  server.registerTool(
    'remove_background',
    {
      title: 'Remove background',
      description: 'Make the background of raw frames transparent (every frame of an animation, or one direction). One provider call per frame.',
      inputSchema: { assetId: z.string(), animation: z.string(), direction: z.string().optional(), provider: providerArg, timeoutSec: timeoutArg },
    },
    args =>
      run(async () => {
        const r = await removeBackground(project, providers, args);
        return [text(opSummary(r)), ...(r.done.length ? await sheetFor(args.assetId, 'raw', args.animation) : [])];
      })
  );

  server.registerTool(
    'decompose_layers',
    {
      title: 'Decompose into layers',
      description:
        "Split an image (a mockup, concept art or a busy frame) into 2-8 full-size RGBA layers with Replicate's qwen-image-layered (~$0.03 + $0.01 per layer, about 30 s). description decides the split: list every object you want apart plus the background (\"a wooden table, a round stool, a tall barrel, an iron-bound chest, stone floor and timber walls\"), and ask for one layer more than the things listed. Without one, objects that touch stay on one layer. Layers are in no fixed order. With a new assetId and an image path, creates a 'scene' asset for the mockup first. Layers go to assets/<id>/layers/<genId>/ aligned with the source; returns a sheet of them with each layer's coverage. Next: extract_objects to cut the objects out of the layers.",
      inputSchema: {
        assetId: z.string().describe('a scene asset (created if missing, from image) or any asset'),
        image: z.string().optional().describe('PNG path relative to the project root, or a frame reference ("raw:stand/default"); default: the asset\'s own image'),
        layers: z.number().int().min(2).max(8).optional().describe('default 4'),
        description: z.string().optional().describe('list the objects and the background: this decides the split. Default: the asset description, or auto-captioned, which leaves touching objects together'),
        seed: z.number().int().optional(),
        provider: providerArg,
        timeoutSec: timeoutArg,
      },
    },
    args =>
      run(async () => {
        const r = await decomposeLayers(project, providers, args);
        const out: Content[] = [text(opSummary(r))];
        if (r.done.length) {
          const set = listLayerSets(project, args.assetId).find(l => l.genId === r.done[0]);
          if (set) out.push(text(set.layers.map(l => `layers:${set.genId}/${l.index}  ${l.file}  ${Math.round(l.coverage * 100)}% visible`).join('\n')));
          out.push(image(await layerSheet(project, args.assetId, r.done[0])));
        }
        return out;
      })
  );

  server.registerTool(
    'extract_objects',
    {
      title: 'Extract objects',
      description:
        'Cut separate objects out of an image with transparency (local, free): by default every layer of the asset\'s latest decompose_layers set. Pieces close together are merged into one object, and specks are dropped. Skipped, and listed with the reason: anything covering most of the image (background), anything mostly faint (shadows, glows, ghosts of other layers) and an object on a second layer (the copy closest to the source is kept). into "assets" (default) creates one single-direction prop asset per object (raw/stand/default, canvas = the object plus padding, standing on its baseline), ready for normalise_frames and export_asset; into "candidates" fits them to targetAssetId\'s canvas as a candidate set for candidate_select / human_pick; into "references" makes each a reference asset (prefix default <assetId>-ref), to draw variations from or point other assets at. Use dryRun first to see what would be cut, then name the objects with names.',
      inputSchema: {
        assetId: z.string(),
        sources: z.array(z.string()).optional().describe('"layers:<genId>/<n>", "layers:<n>" (latest set), frame references or PNG paths'),
        into: z.enum(['assets', 'candidates', 'references']).optional().describe('assets (default): props to export; candidates: for targetAssetId; references: one reference asset per object, kept as drawn, for reference_generate or as ref: references'),
        targetAssetId: z.string().optional().describe('for into "candidates"'),
        names: z.array(z.string()).optional().describe('ids for the new assets, in the order objects are listed (reading order)'),
        prefix: z.string().optional().describe('id prefix for unnamed objects (default <assetId>-obj → -01, -02…)'),
        padding: z.number().int().nonnegative().max(64).optional().describe('canvas px around each prop (default 2)'),
        scale: z.number().positive().max(8).optional().describe('mockup px → game px, when the mockup is drawn bigger/smaller than the game (default 1)'),
        threshold: z.number().int().min(0).max(254).optional().describe('alpha above which a pixel is part of an object (default 16)'),
        mergeDistance: z.number().int().nonnegative().optional().describe('px gap within which pieces are one object (default 1.5% of the image)'),
        minArea: z.number().int().nonnegative().optional().describe('smallest object in visible px'),
        maxShare: z.number().min(0).max(1).optional().describe('objects whose box covers more of the image are backgrounds (default 0.6)'),
        includeBackground: z.boolean().optional(),
        minSolid: z.number().min(0).max(1).optional().describe('objects with a smaller share of solid pixels are skipped as faint (default 0.25; 0 keeps shadows and glows)'),
        dryRun: z.boolean().optional(),
        only: z.array(z.number().int().positive()).optional().describe('keep only these objects: 1-based, in the order a dry run lists them (names follow this order)'),
        matte: z.boolean().optional().describe("Paid (background removal). For a fully opaque mockup: remove its background first, kept as a one-layer set, and cut from that instead of paying for decompose_layers. Its latest matte is reused; job_wait if it's still running, then call again"),
        timeoutSec: timeoutArg,
      },
      _meta: uiMeta(),
    },
    ({ matte, timeoutSec, ...args }) =>
      run(async () => {
        if (matte && !args.sources?.length) {
          let ref = latestMatte(project, args.assetId);
          if (!ref) {
            const asset = project.asset(args.assetId);
            if (!(await isOpaque(resolveImage(project, asset, undefined).png))) throw new Error(`${args.assetId}'s image has transparency already: cut it without matte`);
            const m = await matteScene(project, providers, { assetId: args.assetId, timeoutSec });
            if (m.pending.length) return [text(`${opSummary(m)}\nThe matte is still running: job_wait, then extract_objects again (matte: true reuses it).`)];
            ref = latestMatte(project, args.assetId);
            if (!ref) return [text(`${opSummary(m)}\nThe matte came back empty.`)];
          }
          args.sources = [ref];
        }
        const r = await extractObjects(project, args);
        const lines = [
          `${r.objects.length} object(s)${args.dryRun ? ' (dry run, nothing written)' : ''}:`,
          ...r.objects.map(
            (o, i) =>
              `${i + 1}. ${o.label}: ${o.bbox.right - o.bbox.left + 1}×${o.bbox.bottom - o.bbox.top + 1} at (${o.bbox.left}, ${o.bbox.top}), ${o.area} px` +
              (o.assetId ? ` → asset ${o.assetId}` : o.candidate ? ` → candidate ${o.candidate}` : '')
          ),
          ...r.skipped.map(s => `- skipped ${s.label}: ${s.reason}`),
        ];
        if (r.candidates) lines.push(`Candidate set ${r.candidates} on ${args.targetAssetId}: pick with candidate_select or human_pick.`);
        if (!args.dryRun && r.objects.some(o => o.assetId)) {
          lines.push(
            args.into === 'references'
              ? 'Next: asset_update each new reference\'s description, then reference_generate for variations, a turnaround or poses, or point an asset at it (references: ["ref:<id>"]).'
              : 'Next: asset_update each new asset\'s description, then normalise_frames and export_asset (or export_project).'
          );
        }
        const content = [text(lines.join('\n')), ...(r.sheet ? [image(r.sheet)] : [])];
        if (!args.dryRun || !r.objects.length) return content;
        const { dryRun: _dry, only: _only, ...rest } = args;
        return { content, structuredContent: { view: 'objects', assetId: args.assetId, args: rest, webUrl: await webLink(`asset/${args.assetId}`) } };
      })
  );

  // ---------------------------------------------------------------------------
  // Reference images
  // ---------------------------------------------------------------------------

  const referenceText = (id: string) => {
    const a = project.asset(id);
    const labels = a.reference?.labels ?? [];
    return `Reference ${id} (${labels.length} image(s)): ${labels.map((l, i) => `ref:${id}/${l === String(i + 1) ? l : `${i + 1} (${l})`}`).join(', ')}`;
  };
  const refSheet = async (id: string): Promise<Content[]> => {
    try {
      return [image(await referenceSheet(project, id))];
    } catch {
      return [];
    }
  };

  server.registerTool(
    'reference_create',
    {
      title: 'Create a reference',
      description:
        "Local, free. A reference asset (kind 'reference') from images: a mockup, concept art, a character sheet, an image in art/style/refs/. A reference is art direction, never exported: other assets draw from it with references: [\"ref:<id>\"] (every image) or \"ref:<id>/<label>\" (one), per call or standing (asset_create / asset_update { references }). Its images are kept as they are (trimmed to what's visible and centred on one canvas), as the frames of raw/stand/default, labelled. split cuts each image into its separate figures (on transparency or a flat background), for a sheet that's already drawn. Mockups to take apart (decompose_layers, then extract_objects { into: 'references' }) or to point at with reference_extract can stay scene assets.",
      inputSchema: {
        id: z.string().describe('new reference id, e.g. "knight-concept"'),
        description: z.string().describe('what it shows; the subject in reference_generate prompts'),
        images: z.array(z.string()).min(1).describe('PNG/JPEG paths relative to the project root, or ref: specs to copy'),
        labels: z.array(z.string()).optional().describe('one per image (or per figure with split), used in ref:<id>/<label>: "front", "oak"'),
        split: z.boolean().optional().describe('cut each image into its separate figures'),
        append: z.boolean().optional().describe('add to an existing reference'),
      },
    },
    args =>
      run(async () => {
        const r = await createReference(project, args);
        return [text([`${r.created ? 'Created' : 'Added to'} ${referenceText(r.asset.id)}`, ...r.warnings.map(w => `- ${w}`)].join('\n')), ...(await refSheet(r.asset.id))];
      })
  );

  server.registerTool(
    'reference_extract',
    {
      title: 'Cut a reference out of an image',
      description:
        "Cut one or more things out of an image into a reference asset: props, a character, an element of a mockup. Point at them with regions (boxes in the image's pixels; look at the image first, e.g. contact_sheet stage raw), a mask (white = keep), or taskId: the box marks and mask the user drew on the asset in the web app. Each box becomes one image of the reference, labelled by its label (or the mark's note). The image is the asset's first raw image by default, or image: a frame reference, \"layers:<genId>/<n>\" (a decompose_layers layer, already cut out) or a path. cleanup: none (default, free: the crops as they are, with whatever was behind them), background (the provider's background removal on each: Replicate/PixelLab/Ludo/OpenAI, cheap) or redraw (each drawn again on its own from its crop, whole and on transparency, completing what was hidden: one image each, PixelLab or OpenAI). Next: reference_generate for variations, a turnaround or poses, or point an asset at it with references.",
      inputSchema: {
        assetId: z.string().describe('the asset to cut from: a scene (mockup), a reference, or any asset'),
        id: z.string().describe('the new reference, e.g. "trees" or "knight"'),
        description: z.string().optional().describe('what it shows (default "cut from <assetId>"); write it, since reference_generate uses it as the subject'),
        image: z.string().optional().describe('frame reference ("raw:stand/default/2"), "layers:<genId>/<n>" or a path; default the asset\'s first image'),
        regions: z.array(z.object({ x: z.number(), y: z.number(), width: z.number().positive(), height: z.number().positive(), label: z.string().optional() })).optional().describe("boxes in the image's pixels"),
        mask: z.string().optional().describe('PNG path, the image\'s size, white = keep (e.g. from human_mask)'),
        taskId: z.string().optional().describe("use this task's box marks (on raw frames) and mask"),
        marks: z.array(z.number().int().positive()).optional().describe("with taskId: only these marks' boxes"),
        padding: z.number().int().nonnegative().max(256).optional().describe('px kept around each box (default 0)'),
        cleanup: z.enum(['none', 'background', 'redraw']).optional(),
        prompt: z.string().optional().describe('redraw: added to the prompt'),
        append: z.boolean().optional().describe('add to an existing reference'),
        provider: providerArg,
        timeoutSec: timeoutArg,
      },
    },
    args =>
      run(async () => {
        const r = await extractReference(project, providers, args);
        const lines = [
          `${r.created ? 'Created' : 'Added to'} ${referenceText(r.assetId)}`,
          ...r.pieces.map((p, i) => `${i + 1}. ${p.label}: ${p.box.width}×${p.box.height} at (${p.box.x}, ${p.box.y}) of ${p.from}`),
          ...r.warnings.map(w => `- ${w}`),
        ];
        if (r.result) lines.push(opSummary(r.result));
        return [text(lines.join('\n')), ...(await refSheet(r.assetId))];
      })
  );

  server.registerTool(
    'reference_generate',
    {
      title: 'Draw a reference from a reference',
      description:
        "New reference images drawn from existing ones (an image model with the source as its subject reference; PixelLab or OpenAI, not Ludo), into a reference asset. mode: variations (more of the same kind of thing: trees from a tree, bushes, flowers; items name each, or count), turnaround (the same character in directions, default s w n: front, side, back), poses (items: \"running\", \"swinging a sword\"…) custom (items: what each shows), or model-sheet (Phase 14: front, side and back, level and orthographic, flat light, one scale and ground line, a character in an A-pose, on one sheet by default: what image-to-3D wants; checked for equal heights and a plausible side, then generate_model { sheet: 'ref:<id>' }). layout separate (default): one image per item, one request each, labelled. sheet: one image with them all side by side (one request, more consistent between them, smaller each), cut into its figures and labelled when the count matches. The subject is the source's description unless description is given, so write a good one. Results are ref:<id>/<label>: point a character at them (generate_character { references: [\"ref:<id>/s\"] }, or asset_create { references }) to draw a sprite from the sheet. Waits up to timeoutSec, then leaves the job for job_wait.",
      inputSchema: {
        id: z.string().describe('the reference to make, e.g. "knight-turnaround"'),
        from: z.array(z.string()).min(1).describe('what to draw from: "ref:<asset>", "ref:<asset>/<label>", a bare asset id, or an image path (up to 4 images are sent)'),
        mode: z.enum(['variations', 'turnaround', 'poses', 'custom', 'model-sheet']),
        items: z.array(z.string()).optional().describe('variations: what each should be ("a pine", "a birch"); poses: the poses; custom: what each image shows'),
        count: z.number().int().min(1).max(8).optional().describe('variations without items (default 4)'),
        directions: z.array(z.string()).optional().describe('turnaround facings (default ["s", "w", "n"]); any of s sw w nw n ne e se'),
        layout: z.enum(['separate', 'sheet']).optional(),
        prompt: z.string().optional().describe('added to every prompt (after the subject)'),
        description: z.string().optional().describe("the subject, and the new reference's description (default the source's description)"),
        styleReferences: styleReferencesArg,
        append: z.boolean().optional().describe('add to an existing reference'),
        seed: z.number().int().optional(),
        provider: providerArg,
        timeoutSec: timeoutArg,
      },
    },
    args =>
      run(async () => {
        const r = await generateReference(project, providers, args);
        const lines = [`Plan (${args.layout ?? (args.mode === 'model-sheet' ? 'sheet' : 'separate')}): ${r.plan.map(p => p.label).join(', ')}`, opSummary(r.result)];
        if (r.result.done.length) lines.unshift(referenceText(args.id));
        // a model sheet is checked before anything is paid for in 3D (Phase 14)
        if (args.mode === 'model-sheet' && r.result.done.length) {
          try {
            const v = await sheetViews(project, `ref:${args.id}`, true);
            lines.push(v.warnings.length ? v.warnings.map(w => `! ${w}`).join('\n') : `The sheet passes its checks: give it to generate_model { sheet: "ref:${args.id}" } (or candidates: 'default').`);
          } catch (e) {
            lines.push(`! ${e instanceof Error ? e.message : e}`);
          }
        }
        return [text(lines.join('\n')), ...(r.result.done.length ? await refSheet(args.id) : [])];
      })
  );

  server.registerTool(
    'reference_list',
    {
      title: 'List references',
      description: "Free. Every reference asset (and scene mockup) with its images' labels, where it came from, and which assets point at it in their references.",
      inputSchema: {},
    },
    () =>
      run(() => {
        const assets = project.listAssets();
        const refs = assets.filter(a => isReferenceKind(a));
        return [
          text(
            refs.map(a => ({
              id: a.id,
              kind: a.kind,
              description: a.description,
              images: referenceImages(project, a).map(i => `ref:${a.id}/${i.label}`),
              made: a.reference?.made,
              mode: a.reference?.mode,
              from: a.reference?.from,
              usedBy: assets.filter(b => b.references?.some(r => r === `ref:${a.id}` || r.startsWith(`ref:${a.id}/`))).map(b => b.id),
            }))
          ),
        ];
      })
  );

  server.registerTool(
    'generate_tileset',
    {
      title: 'Generate a tileset (PixelLab)',
      description:
        "A connected tileset as a 'tileset' asset (created if missing, from tileSize). Top-down: a Wang corner set of two terrains, lower (e.g. \"ocean water\") and upper (e.g. \"sandy beach\"): 16 tiles, one per combination of terrains at the 4 corners, named after the terrain (\"water\") or \"<lower>-<upper>-<NW NE SW SE as 0/1>\" (\"water-sand-0011\"), with the corners recorded for autotiling; transitionSize 1 makes a cliff set (25 tiles). Sidescroller (default when the projection is side): floating platform tiles of lower with an optional top layer, transition. Tiles are 16 or 32 px (64 with mode 'pro'). Then normalise_frames, qa_report (seams) and export_asset, which writes a tile-map item with the tiles and an autotile lookup. lowerReference / upperReference / transitionReference are images of each terrain for PixelLab to follow (a texture, a tile you like). For single tiles from any provider use generate_image on the tileset with animation = the tile's name.",
      inputSchema: {
        assetId: z.string(),
        lower: z.string().describe('the base terrain, e.g. "deep ocean water" (sidescroller: the platform material)'),
        upper: z.string().optional().describe('top-down: the raised terrain, e.g. "sandy beach"'),
        transition: z.string().optional().describe('the border between them (sidescroller: a top layer such as "moss")'),
        terrains: z.array(z.string()).optional().describe('short names for the terrains in tile names, lower first (default: from the descriptions)'),
        tileSize: z.union([z.literal(16), z.literal(32), z.literal(64)]).optional().describe('px, for a new asset'),
        transitionSize: z.number().min(0).max(1).optional().describe('0 flat (default), 0.25–0.5 raised banks, 1 cliffs (25 tiles)'),
        mode: z.enum(['standard', 'pro']).optional().describe('pro: richer tiles, 64 px, takes the style guide view and palette'),
        shapeStyle: z.enum(['square', 'round']).optional().describe('standard mode: the terrain border shape'),
        sidescroller: z.boolean().optional(),
        description: z.string().optional(),
        seed: z.number().int().optional(),
        chainFrom: z.string().optional().describe('another tileset to join this one onto, along a terrain they share: its pure tile (and its PixelLab base tile id) become this set\'s lower terrain, which takes its name'),
        chainTerrain: z.string().optional().describe("the shared terrain's name in chainFrom (default its upper)"),
        chainAs: z.enum(['lower', 'upper']).optional().describe("which of this set's terrains the shared one is (default lower)"),
        lowerReference: z.string().optional().describe('an image of the lower terrain: frame reference or project-relative PNG path'),
        upperReference: z.string().optional().describe('an image of the upper terrain (top-down sets)'),
        transitionReference: z.string().optional().describe('an image of the border / top layer'),
        provider: providerArg,
        timeoutSec: timeoutArg,
      },
    },
    args =>
      run(async () => {
        const r = await generateTileset(project, providers, args);
        return [text(opSummary(r)), ...(r.done.length ? await sheetFor(args.assetId, 'raw') : [])];
      })
  );

  server.registerTool(
    'import_tileset',
    {
      title: 'Import a tileset',
      description:
        "Slice an existing tile sheet (an artist's tileset, a sheet from another tool) into a 'tileset' asset, one tile per non-empty cell, named t-<row>-<col> or by names in reading order. Creates the asset from tileSize if it doesn't exist. Set per-tile fields for the game afterwards with asset_update, e.g. { tileset: { tiles: { \"t-1-3\": { fields: { solid: true } } } } } (tile-map's getLayerRectangles reads them).",
      inputSchema: {
        assetId: z.string(),
        file: z.string().describe('PNG path relative to the project root'),
        tileSize: z.number().int().positive().optional().describe('tile width px (for a new asset)'),
        tileHeight: z.number().int().positive().optional().describe('if taller than wide'),
        spacing: z.number().int().nonnegative().optional().describe('px between tiles'),
        margin: z.number().int().nonnegative().optional().describe('px around the sheet'),
        names: z.array(z.string()).optional(),
        keepEmpty: z.boolean().optional(),
        description: z.string().optional(),
      },
    },
    args =>
      run(async () => {
        const r = await importTileSheet(project, args);
        return [text(`${r.tiles.length} tile(s) into ${r.assetId}${r.skipped ? ` (${r.skipped} empty cells skipped)` : ''}: ${r.tiles.join(', ')}`), ...(await sheetFor(r.assetId, 'raw'))];
      })
  );

  server.registerTool(
    'motion_presets',
    {
      title: 'List motion presets (Ludo)',
      description:
        "The named motions animate_transfer_motion can put on a character: 641 at the last count, from walks, runs and idles to sword combos, spells and zombie gaits. Free. Give search words (\"walk\", \"sword idle\"), which must all match, because the whole list is long.",
      inputSchema: {
        search: z.string().optional().describe('words to look for in the id, name, category and description'),
        limit: z.number().int().positive().max(200).optional().describe('default 40'),
      },
    },
    ({ search, limit }) =>
      run(async () => {
        const found = await findMotionPresets(project, providers, search);
        const lines = found.slice(0, limit ?? 40).map(p => `${p.id}: ${p.name} (${p.category}, ${p.duration} s)`);
        return [text([`${found.length} preset(s)${found.length > lines.length ? `, showing ${lines.length}` : ''}:`, ...lines].join('\n'))];
      })
  );

  server.registerTool(
    'animate_transfer_motion',
    {
      title: 'Animate from a motion preset (Ludo)',
      description:
        "Put a named motion (motion_presets), the motion of a video, or a 3D motion (motion_list, played by a mannequin) on a character, from each direction's still: the same motion for every painted character, which is the painted route for what animate_from_skeleton does for PixelLab. One job per direction that isn't flipped, about 1.5 credits a second with the ignis model (the default for presets), so 3.8 credits for a 2.5 s walk. Ludo chooses the frame count and length, often shorter than asked; keep the count, and fps is set from the length that comes back unless you give one. Look at the sheet: it warns about a loop Ludo flags and about a black silhouette, which a poor still can cause. Frames are fitted as one set to the size of the still, so the bob stays and normalise_frames lines them up. Ludo is told the guide's own length, so one cycle of a loop comes back, and the result warns when the frames won't hold a whole number of cycles. Each Ludo model takes only some lengths (hydra, the model for videos, 3–5 s): a guide it would refuse is stopped before anything is sent, unless fitDuration plays it slowed to one it takes. qa measures each direction's head and loop seam and redraws the failures with a prompt saying what to keep. Writes raw/<animation>/; then normalise_frames and qa_walk_cycle (which compares heads with the stand).",
      inputSchema: {
        assetId: z.string(),
        animation: z.string().describe('Our name for it, e.g. "walk"'),
        preset: z.string().optional().describe('an id from motion_presets, e.g. "walk_forward"'),
        video: z.string().optional().describe("the URL of a clip of up to about 4 s, instead of a preset: e.g. the video_url of another animation's response, which is how one character's motion goes on to another"),
        motion: z.string().optional().describe("a 3D motion (motion_list) instead: the character's own rigged model plays it if it has one (as animate_from_model { output: 'video' }), else a mannequin with its body, at each direction's view; that video guides the direction (an MP4 data URL; Ludo takes them, 26–56 KB seen live). A character with no rest poses whose head is far bigger than an adult's is refused (the mannequin would be adult) unless confirmTypicalBody"),
        confirmTypicalBody: z.boolean().optional().describe('use a typical adult mannequin for a character with no rest poses, body or rig, even though its proportions differ'),
        acceptSeam: acceptSeamArg,
        qa: qaArg,
        sheet: sheetArg,
        videoFormat: z.enum(['mp4', 'gif']).optional().describe('the mannequin video: mp4 (needs ffmpeg; the default when it\'s installed) or gif'),
        directions: z.array(z.string()).optional().describe("Subset of the asset's directions"),
        frames: z.number().int().optional().describe('most frames wanted (default 16; about 16 a second is the most the model manages)'),
        duration: z.number().positive().optional().describe("seconds Ludo draws (ignis and ignis-pixel take half seconds from 1 to 5, hydra, the model for videos, 3 to 5); default the preset's own length, or the guide video's, so one cycle comes back"),
        fitDuration: fitDurationArg,
        fromAnimation: z.string().optional().describe("the still pose to start from (default 'stand')"),
        fps: z.number().positive().optional(),
        mode: SpriteMode.optional(),
        prompt: z.string().optional().describe('extra instructions, e.g. "keep the cape still", or for a carry "both forearms held out in front at waist height as if carrying a box, hands empty"'),
        model: z.enum(['ignis', 'ignis-pixel', 'hydra', 'forge', 'forge-pixel']).optional().describe('default ignis, ignis-pixel for pixel art, hydra for a video (ignis takes presets only). forge and forge-pixel are Ludo\'s legacy names, being removed'),
        perspective: z.enum(['horizon', 'low', 'isometric', 'high', 'top']).optional().describe('the camera of the preset clip (default from the style guide: three-quarter low, top-down high, side horizon)'),
        timeoutSec: timeoutArg,
      },
    },
    given =>
      run(() =>
        confirming(given, async args => {
          const { sheet, ...rest } = args;
          const r = await animateTransferMotion(project, providers, rest);
          return [text(opSummary(r)), ...(r.done.length ? await sheetChoice(sheet, args.assetId, 'raw', args.animation, args.directions) : [])];
        })
      )
  );

  server.registerTool(
    'animate_from_prompt',
    {
      title: 'Animate',
      description:
        'Animate an asset. PixelLab (pixel default when the asset has a PixelLab character): an action ("walking, arms swinging") for custom v3 animation (frames: even, 4-16) or a template id (e.g. "walking-8-frames"). Ludo (painted default, or any asset with still poses): animates each direction\'s raw/<fromAnimation>/<dir> pose into a sprite sheet (frames is a maximum: 4, 9, 16, 25, 36…; keep the count that comes back and set fps for the timing, since resampling a cycle to another count drops or repeats frames and can make the loop hitch). Only non-mirrored directions are generated. PixelLab v3 animates them one after another (the free tier runs one job at a time), so timeoutSec covers the whole sequence: allow about 120 per direction. Describe concrete pose beats for PixelLab; for Ludo, name the motion without restating the character.',
      inputSchema: {
        assetId: z.string(),
        animation: z.string().describe('Our name for it, e.g. "walk", "idle", "attack"'),
        action: z.string().optional(),
        template: z.string().optional().describe('PixelLab template animation id'),
        frames: z.number().int().optional(),
        fps: z.number().positive().optional(),
        mode: SpriteMode.optional(),
        directions: z.array(z.string()).optional().describe("Subset of the asset's directions"),
        seed: z.number().int().optional(),
        keepFirstFrame: z.boolean().optional().describe('PixelLab v3: keep the reference frame as frame 1 (default false)'),
        fromAnimation: z.string().optional().describe("Ludo: the still pose to animate from (default 'stand')"),
        provider: providerArg,
        timeoutSec: timeoutArg,
      },
    },
    args =>
      run(async () => {
        const r = await animateFromPrompt(project, providers, args);
        return [text(opSummary(r)), ...(r.done.length ? await sheetFor(args.assetId, 'raw', args.animation) : [])];
      })
  );

  server.registerTool(
    'generate_pose',
    {
      title: 'Re-pose a character by name (Ludo)',
      description:
        "Paid (Ludo /assets/sprite/pose, 0.5 credits a result). Each direction's still (raw/<fromAnimation>, default stand) redrawn in a named pose with the character kept, as a one-frame animation: a start for a transfer or an animation that begins from it (animate_transfer_motion or animate_from_prompt { fromAnimation: <animation> }). Poses: Attack Ready, Defending / Blocking, Jump Preparation, Crouching, Crawling, Sitting, Sleeping, Flying, the idles, walks and runs (these name a facing, so suit one direction), or Other with a description. Ludo's suggested motion prompt for it is kept as the animation's action (and in the result). variations (2–4, one direction) come back as candidates to pick from.",
      inputSchema: {
        assetId: z.string(),
        pose: z.enum(LUDO_POSES),
        description: z.string().optional().describe("extra direction, or the pose itself for Other: 'sword raised over the right shoulder'"),
        animation: z.string().regex(/^[a-z0-9][a-z0-9-_]*$/).optional().describe('default from the pose, e.g. attack-ready'),
        directions: z.array(z.string()).optional(),
        fromAnimation: z.string().optional(),
        variations: z.number().int().min(1).max(4).optional(),
        sheet: sheetArg,
        timeoutSec: timeoutArg,
      },
    },
    args =>
      run(async () => {
        const { sheet, ...rest } = args;
        const r = await generatePose(project, providers, rest);
        return [text(`${r.animation}: ${opSummary(r)}`), ...(r.done.length && (rest.variations ?? 1) === 1 ? await sheetChoice(sheet, args.assetId, 'raw', r.animation, args.directions) : [])];
      })
  );

  server.registerTool(
    'animate_from_keyframes',
    {
      title: 'Animate from keyframes (Ludo)',
      description:
        'Interpolate one direction through up to three keyframes (initial, middle, final). Each keyframe is a frame reference like "raw:stand/s", "frames:attack/w/3" (1-based frame) or a PNG path relative to the project root. Ludo (default) draws frames frames from them. provider pixellab (its /interpolation-v2, about $0.08 a pair of keyframes up to 128 px) needs initial and final (and middle for two halves): it draws 14 in-betweens a pair for keyframes up to 64 px, 2 above, whatever frames says, and the keyframes are put back around them (a loop whose final is its initial drops the copy); prompt is the transition in words ("swings the sword overhead").',
      inputSchema: {
        assetId: z.string(),
        animation: z.string(),
        direction: z.string(),
        initial: z.string().optional(),
        middle: z.string().optional(),
        final: z.string().optional(),
        prompt: z.string().optional().describe('optional motion description'),
        frames: z.number().int().optional(),
        fps: z.number().positive().optional(),
        mode: SpriteMode.optional(),
        provider: providerArg,
        timeoutSec: timeoutArg,
      },
    },
    args =>
      run(async () => {
        const r = await animateFromKeyframes(project, providers, args);
        return [text(opSummary(r)), ...(r.done.length ? await sheetFor(args.assetId, 'raw', args.animation) : [])];
      })
  );

  server.registerTool(
    'animate_edit',
    {
      title: "Change Ludo's sheets of an animation (Ludo)",
      description:
        "Change an animation Ludo drew (animate_from_prompt, animate_transfer_motion, animate_from_model with output video or ludo) from the sheets Ludo returned, which it accepts for 7 days. mode: prompt (re-prompt the motion: one short change, up to 5 references; hydra 3 credits/s, griffin-hd a flat 10), outpaint (more room round a figure that leaves the frame; 1 credit a second of the source), fix_loop (mends only the loop's seam, for a sheet Ludo flagged bad_loop; 1 credit/s), improve (finer detail, only for a sheet drawn on hydra; 1 credit/s), adjust (free: the same video cut again, e.g. another frame count or loop trimming), rotate (the same motion and timing drawn from another view, each new direction starting from its raw still; hydra 3 credits/s for at least 3 s). Every mode but fix_loop and adjust starts from the original sheet, not an earlier edit (Ludo: edits of edits drift). Each direction's new sheet replaces its frames in raw/, fitted as the original was; the cost is checked against the budget first. Returns the frames.",
      inputSchema: {
        assetId: z.string(),
        animation: z.string(),
        mode: z.enum(['prompt', 'outpaint', 'fix_loop', 'improve', 'adjust', 'rotate']),
        directions: z.array(z.string()).optional().describe("which to change (default every direction with a Ludo sheet; rotate: the directions to draw, default those with no frames yet, else every other one)"),
        prompt: z.string().optional().describe('prompt: the change, in under about 50 words (required); outpaint, rotate: optional instructions, e.g. "its back to the camera"'),
        references: z.array(z.string()).optional().describe('prompt: up to 5 pictures to guide the edit (two or three work best): frame references or PNG paths'),
        model: z.enum(['hydra', 'griffin-hd', 'hydra-plus']).optional().describe('prompt: hydra (default) or griffin-hd; rotate: hydra (default) or hydra-plus'),
        duration: z.number().positive().optional().describe("prompt, rotate: seconds (default the source's)"),
        frames: z.number().int().optional().describe("a new frame count (4, 9, 16, 25, 36, 49 or 64; default the source's)"),
        loop: z.boolean().optional().describe("trim to a seamless loop (default the source's)"),
        frameSize: z.number().int().optional().describe("adjust: the sprite's size in the sheet: -9 True Size, 0 the largest, or 32-384"),
        from: z.string().optional().describe('rotate: the direction whose sheet to turn (default the newest)'),
        fromAnimation: z.string().optional().describe("rotate: the still each new view starts from (default 'stand')"),
        fps: z.number().positive().optional(),
        sheet: sheetArg,
        timeoutSec: timeoutArg,
      },
    },
    args =>
      run(async () => {
        const { sheet, ...rest } = args;
        const r = await editLudoSheet(project, providers, rest);
        return [text(opSummary(r)), ...(r.done.length ? await sheetChoice(sheet, args.assetId, 'raw', args.animation, args.directions) : [])];
      })
  );

  server.registerTool(
    'upscale_image',
    {
      title: 'Upscale a still (Ludo)',
      description:
        "Ludo's upscale (0.5 credits): a still at up to 4× its size, kept in sources/ as the larger picture behind it; raw/ doesn't change. generate_rotation, the proxy and model routes and animate_transfer_motion send the largest picture they can find for a still, so after this they send the upscale instead of a small canvas-sized still (they warn when a still is under 256 px with nothing larger behind it). The source must be under 3 megapixels and 2048 px.",
      inputSchema: {
        assetId: z.string(),
        image: z.string().optional().describe('a frame reference ("raw:stand/w") or a PNG path; default the default animation\'s first generated direction'),
        timeoutSec: timeoutArg,
      },
    },
    args => run(async () => [text(opSummary(await upscaleStill(project, providers, args)))])
  );

  // ---------------------------------------------------------------------------
  // Skeletons
  // ---------------------------------------------------------------------------

  server.registerTool(
    'skeleton_create',
    {
      title: 'Create a skeleton',
      description:
        "A skeleton shared by every humanoid in the game, in art/skeletons/<id>.json, with motion templates: walk (walk-8), run (run-6) and idle. Local and free. Running it again adds missing templates and keeps the motions already there. Characters share a skeleton: each has its own bone lengths (skeleton_estimate), and the motion adapts to them. body 'quadruped' makes a four-legged one instead (default id quadruped): a spine from the hips to the withers, neck, head, tail and four two-part legs, with a four-beat walk (quad-walk-8), a trot (quad-trot-6) and an idle (quad-idle); PixelLab draws it from its own joints (a custom rig) with dog depth (skeleton.template: cat, horse, lion or bear for others), so quadrupeds animate in 2D without a 3D model. Its rest poses are fitted (skeleton_estimate) and adjusted by hand (human_pose).",
      inputSchema: {
        id: z.string().optional().describe('default: humanoid (quadruped for body quadruped)'),
        body: z.enum(['humanoid', 'quadruped']).optional(),
        templates: z.array(motionTemplateArg).optional().describe('default: all of them'),
      },
    },
    args =>
      run(() => {
        const { skeleton, added } = createSkeleton(project, args);
        return [
          text({
            id: skeleton.id,
            file: project.rel(project.skeletonFile(skeleton.id)),
            added,
            animations: Object.fromEntries(Object.entries(skeleton.animations).map(([k, a]) => [k, { frames: a.frames, duration: a.duration, mode: a.mode, contacts: a.contacts }])),
            bones: skeleton.bones.map(b => b.name),
            poses: Object.keys(skeleton.poses),
          }),
        ];
      })
  );

  server.registerTool(
    'skeleton_estimate',
    {
      title: 'Find the joints of a character',
      description:
        "Find a character's joints in each direction's still, as the rest poses a skeleton's motions start from. Run it once per character, after its stills exist. Returns the stills with the skeleton drawn on: check the joints are on the body, and left and right aren't swapped. Mirrored directions are skipped, since they're flips. method: pixellab reads the joints from the image (0.1 generations per direction); fit places a typical body inside the sprite's bounds (free and rough, the default without a PixelLab key).",
      inputSchema: {
        assetId: z.string(),
        skeletonId: skeletonIdArg,
        animation: z.string().optional().describe("the still to read (default: the asset's default animation, else stand)"),
        directions: z.array(z.string()).optional(),
        method: z.enum(['pixellab', 'fit']).optional(),
        timeoutSec: timeoutArg,
      },
    },
    args =>
      run(async () => {
        const { sheet, ...r } = await estimateRest(project, providers, args);
        return [text(opSummary(r)), image(sheet)];
      })
  );

  server.registerTool(
    'skeleton_animate',
    {
      title: 'Write a skeleton motion',
      description:
        "Add or change a motion on a skeleton: from a template, from key poses, or from tracks. Local and free. Angles are degrees in the side view of a character facing +x: a thigh at 90 hangs down and at 70 reaches forward, and a shin at 0 is straight with a knee bending at positive values; upper arms hang at 180 from the torso (160 reaches forward), forearms bend forward at negative values, and torso is -90 upright (-85 leans forward). Each direction is projected from these, so a motion is written once. Keep groundLock on for anything with feet on the floor: the hips then follow the legs for any body. Check the result with skeleton_render_guides before paying for it.",
      inputSchema: {
        skeletonId: z.string().optional(),
        animation: z.string(),
        template: motionTemplateArg.optional().describe('start from this motion'),
        keys: z
          .array(z.object({ at: z.number().min(0).max(1), pose: z.string().optional(), bones: z.record(z.string(), z.number()).optional() }))
          .optional()
          .describe('Key poses: `at` is the progress (0 to 1), `pose` a named pose and `bones` angles over it. A loop returns to its first key by itself.'),
        tracks: z.record(z.string(), BoneTrack).optional().describe('Per-bone AnimationOptions stops, used as they are. `root.x` and `root.y` move the body, in leg lengths.'),
        easing: Easing.optional().describe('how keys blend (default linear)'),
        poses: z.record(z.string(), z.record(z.string(), z.number())).optional().describe('named poses to keep on the skeleton'),
        frames: z.number().int().min(2).optional(),
        duration: z.number().positive().optional().describe('seconds'),
        mode: SpriteMode.optional(),
        contacts: z.array(z.number().int().nonnegative()).optional().describe('frames with a foot planted, for walk QA'),
        groundLock: z.boolean().optional().describe('keep the lowest foot on the ground (default true); off for jumps and flying'),
      },
    },
    args =>
      run(() => {
        const skeleton = setMotion(project, args);
        const a = skeleton.animations[args.animation];
        return [text(`${args.animation} on ${skeleton.id}: ${a.frames} frames over ${a.duration}s, ${Object.keys(a.tracks).length} tracks.`)];
      })
  );

  server.registerTool(
    'skeleton_render_guides',
    {
      title: 'Draw a skeleton motion',
      description:
        "Draw a motion (a skeleton animation, or a 3D motion projected through the game's camera) frame by frame, as a free check before animate_from_skeleton. Left limbs are blue, right orange. With an assetId it uses the character's rest poses and saves the skeletons under guides/<animation>/<direction>/, one transparent PNG per frame, for use as references. Without one it shows a stand-in figure. over: rest (default) draws on the still, none on nothing, and raw lays the requested skeletons on the frames that came back, to check the provider followed them.",
      inputSchema: {
        assetId: z.string().optional(),
        skeletonId: z.string().optional(),
        animation: z.string().describe("the skeleton's animation; with motion, the name the guides are saved under (default the motion's id); with over: 'raw', the asset's animation"),
        motion: z.string().optional().describe('a 3D motion (motion_list) instead of a skeleton animation'),
        directions: z.array(z.string()).optional(),
        frames: z.number().int().min(2).optional(),
        over: z.enum(['rest', 'raw', 'none']).optional(),
      },
    },
    args =>
      run(async () => {
        const { sheet, written, warnings } = await renderGuides(project, args);
        const lines = [written.length ? `Wrote ${written.length} guide frames.` : 'Drawn; nothing written.', ...warnings.map(w => `- ${w}`)];
        return [text(lines.join('\n')), image(sheet)];
      })
  );

  server.registerTool(
    'animate_from_skeleton',
    {
      title: 'Animate from a skeleton (PixelLab)',
      description:
        "Draw a skeleton's motion, or a 3D motion, on a character, so that it follows those exact poses. Several characters can share one motion. Needs a rest pose in each direction (skeleton_estimate). Check the motion first with skeleton_render_guides: this costs generations per direction (3 frames 2, 8 frames 3, 15 frames 4). PixelLab takes about 2 to 5 minutes a direction, and a free-tier account runs one at a time, so allow up to timeoutSec 900 and expect to continue with job_wait. Directions not sent by the timeout are listed to re-run. Output is in raw/, ready for normalise_frames; contacts come from the motion.",
      inputSchema: {
        assetId: z.string(),
        animation: z.string().optional().describe("the skeleton's animation"),
        motion: z.string().optional().describe("a 3D motion (motion_list: the game's own or the library's, which is copied into art/motions/) instead of a skeleton animation. Moves the character's body (body_estimate, else measured from its rest poses) through the game's camera at each direction's yaw; arms can cross the body and depth order changes mid-swing. 16 or 32 directions send PixelLab the nearest of its 8"),
        as: z.string().optional().describe("the name on the asset (default: the animation's or the motion's)"),
        skeletonId: skeletonIdArg,
        directions: z.array(z.string()).optional().describe('default: every non-mirrored direction'),
        frames: z.number().int().min(3).max(15).optional().describe("default: the skeleton motion's, or a 3D motion's length at 10 fps"),
        fps: z.number().positive().optional(),
        mode: SpriteMode.optional(),
        action: z.string().optional().describe("the motion's short label for the model, e.g. walk"),
        templateId: z.enum(['mannequin', 'bear', 'cat', 'dog', 'horse', 'lion']).optional().describe('the body joint depth comes from (default mannequin); use the animal for quadrupeds'),
        seed: z.number().int().nonnegative().optional(),
        acceptSeam: acceptSeamArg,
        sheet: sheetArg,
        provider: providerArg,
        timeoutSec: timeoutArg,
      },
    },
    given =>
      run(() =>
        confirming(given, async args => {
          const name = args.as ?? args.motion ?? args.animation!;
          const { sheet, ...rest } = args;
          const r = await animateFromSkeleton(project, providers, rest);
          return [text(opSummary(r)), ...(r.done.length ? await sheetChoice(sheet, args.assetId, 'raw', name, args.directions) : [])];
        })
      )
  );

  // ---------------------------------------------------------------------------
  // 3D motions (Phase 8)
  // ---------------------------------------------------------------------------

  const motionText = (m: MotionSummary) =>
    `${m.id}${m.name && m.name !== m.id ? ` (${m.name})` : ''}: ${m.seconds} s, ${m.frames} frames at ${m.fps} fps${m.loop ? `, loops${m.seamSteps !== undefined ? ` (seam ${m.seamSteps} steps${m.seamSteps > SEAM_WARN_STEPS ? ': JUMPS, motion_edit { cycle: true }' : ''})` : ''}` : ''}${m.tags.length ? `, tags ${m.tags.join(' ')}` : ''}, ${m.where}; from ${m.source.kind}${m.source.file ? ` ${m.source.file}` : ''}${m.from ? `, made from ${m.from}` : ''}${m.strideSkips ? `, SKIPS part of a stride (${m.strideSkips})` : ''}${m.source.license ? ` (${m.source.license})` : ''}${m.source.redistributable ? '' : ', NOT redistributable'}${m.notes ? `. Notes: ${m.notes}` : ''}`;

  server.registerTool(
    'motion_list',
    {
      title: 'List 3D motions',
      description:
        "Free. The 3D motions this game can use: its own (art/motions/) and the library shared by every game on this machine. Each with its length, whether it loops and how far its seam jumps in typical steps (above 1.5 is marked JUMPS), tags, notes, what it was made from and its licence (Mixamo's mustn't be redistributed). Use one by id as motion on animate_from_skeleton, skeleton_render_guides, export_cutout or animate_transfer_motion.",
      inputSchema: {
        where: z.enum(['project', 'library']).optional(),
        tag: z.string().optional(),
        search: z.string().optional(),
      },
    },
    args =>
      run(() => {
        const list = listMotions(project.isInitialised() ? project : undefined, args);
        return [text(list.length ? list.map(motionText).join('\n') : `No motions${args.tag || args.search ? ' match' : ' yet'}. Import some with motion_import (BVH, FBX, GLB, VRMA or SMPL files, Meshy's library, or a skeleton's own motions). Library: ${libraryDir()}`)];
      })
  );

  server.registerTool(
    'motion_get',
    {
      title: 'Look at a 3D motion',
      description: "Free. A motion's details (contacts, its loop seam against a typical step, the cycle it repeats on and how much the hips drift each cycle, whether its last frame repeats the first, travel, notes, edits) and a sheet of a mannequin playing it from four directions at the game's camera; with assetId, the mannequin has that character's body. sheet: false for the details alone.",
      inputSchema: {
        id: z.string(),
        assetId: z.string().optional(),
        sheet: z.boolean().optional().describe('default true'),
        directions: z.array(z.string()).optional().describe("default s, w, n, e"),
        frames: z.number().int().min(2).max(24).optional().describe('frames shown across the clip (default 8)'),
      },
    },
    args =>
      run(async () => {
        const { motion, where } = getMotion(project.isInitialised() ? project : undefined, args.id);
        const history = historySummary(project.isInitialised() ? project : undefined, motion.id, where);
        const facts = motionFacts(motion);
        const lines = [
          motionText({ ...summarise(motion, where), ...(history.from ? { from: history.from } : {}) }),
          `Contacts: left foot ${JSON.stringify(motion.contacts.leftFoot)}, right foot ${JSON.stringify(motion.contacts.rightFoot)}`,
          facts.seam ? `Loop seam: ${describeSeam(facts.seam)}${facts.seam.steps > SEAM_WARN_STEPS ? '. It jumps: motion_edit { cycle: true } keeps one whole cycle' : ''}` : 'Not a loop (motion_edit { cycle: true } keeps one whole cycle; { loop } cross-fades)',
          facts.cycle
            ? `Repeats every ${facts.cycle.period} frames (from frame ${facts.cycle.start}, within ${facts.cycle.score} steps)${facts.drift ? `; each cycle the hips drift ${facts.drift.height >= 0 ? '+' : ''}${facts.drift.height} hip heights${facts.drift.bone ? `, and ${facts.drift.bone.name} by ${facts.drift.bone.degrees}°` : ''}` : ''}${motion.loop && Math.abs(motion.frames - facts.cycle.period) > 1 && !facts.seam?.duplicate ? ` (the loop is ${motion.frames} frames)` : ''}`
            : 'No repeating cycle found',
          ...(facts.stride ? [facts.stride.skips ? `Stride: SKIPS part of one: ${facts.stride.why}. motion_edit { cycle: true } keeps one whole cycle` : `Stride: whole${facts.stride.cycles ? ` (${facts.stride.cycles} cycles)` : ''}`] : []),
          motion.root.travel ? `Travel taken out: ${motion.root.travel.map(v => Math.round(v * 100) / 100).join(', ')} hip heights` : 'Not in place',
          `Bones: ${Object.keys(motion.rotations).join(', ')}`,
        ];
        if (history.steps.length) lines.push(`Edits since import (motion_edit { history: 'undo' } or 'revert'): ${history.steps.map((s, i) => `${i + 1}. ${s}`).join('; ')}`);
        if (history.undone.length) lines.push(`Undone (motion_edit { history: 'redo' } puts back the first): ${history.undone.join('; ')}`);
        if (args.sheet === false) return [text(lines.join('\n'))];
        const subject = args.assetId ? project.asset(args.assetId) : undefined;
        const body = subject ? bodyOf(project, subject, cameraPitch(project, subject)) : undefined;
        const sheet = await motionSheet(motion, { body, pitch: project.isInitialised() ? cameraPitch(project, subject) : 30, directions: args.directions, count: args.frames });
        return [text(lines.join('\n')), image(sheet)];
      })
  );

  server.registerTool(
    'motion_catalogue',
    {
      title: "Search Meshy's motion library",
      description:
        "Free. Meshy's library of 677 humanoid animations (walks, runs, idles, fights, dances, everyday actions) by id, from a snapshot of Meshy's own list: every search word must match the name, category or subcategory (\"walk carry\", \"sword\", \"sit\"). Each line says if it's already here as meshy-<id>. Import up to 10 at a time with motion_import { meshy: [ids] } (paid through fal: $0.20 plus $0.12 a clip). The Motions page has the same list with previews.",
      inputSchema: {
        search: z.string().optional(),
        category: z.string().optional().describe('DailyActions, WalkAndRun, BodyMovements, Fighting or Dancing'),
        limit: z.number().int().positive().max(200).optional().describe('default 40'),
      },
    },
    args =>
      run(() => {
        const r = meshyCatalogue(project.isInitialised() ? project : undefined, { ...args, limit: args.limit ?? 40 });
        const lines = r.clips.map(c => `${c.id}: ${c.name} (${c.category}/${c.subcategory})${c.imported ? `, already in the ${c.imported} as meshy-${c.id}` : ''}`);
        return [text([`${r.total} clip(s)${r.total > lines.length ? `, showing ${lines.length}` : ''}${r.total ? '' : `. Categories: ${r.categories.join(', ')}`}:`, ...lines].join('\n'))];
      })
  );

  server.registerTool(
    'motion_import',
    {
      title: 'Import 3D motions',
      description:
        "Bring a motion in as VRM humanoid rotations, into the library (shared by every game; default) or this game's art/motions/. Free from a file: BVH (any channel order; CMU, Rokoko…), FBX (Mixamo, Unity…), GLB/glTF, VRMA, or SMPL/SMPL-H parameters (.npz like AMASS's, or HY-Motion's). Rigs are recognised by their bone names (Mixamo, CMU, Unreal, SMPL, Unity/VRM), else by keywords; pass boneMap for others. On the way in it's turned to face +Z, its travel is taken out (inPlace) and its foot contacts are found. Mixamo files are marked not redistributable. Or meshy: up to 10 of Meshy's library ids (0–696; motion_catalogue searches them), paid through fal ($0.20 to rig the stock mannequin plus $0.12 a clip), each saved as meshy-<id>. Or fromSkeleton: a skeleton's side-view motion made 3D (free), so it joins the library. Returns the motion and its sheet.",
      inputSchema: {
        file: z.string().optional().describe('relative to the project root, or absolute'),
        meshy: z.array(z.number().int().min(0).max(696)).max(10).optional(),
        fromSkeleton: z.object({ animation: z.string(), skeletonId: z.string().optional() }).optional(),
        id: z.string().regex(/^[a-z0-9][a-z0-9-_]*$/).optional().describe("default: from the clip's or the file's name"),
        name: z.string().optional(),
        into: z.enum(['library', 'project']).optional(),
        clip: z.union([z.string(), z.number().int().nonnegative()]).optional().describe('which animation of a file with several'),
        fps: z.number().positive().optional().describe('samples a second for FBX and glTF (default 30)'),
        boneMap: z.record(z.string(), z.string()).optional().describe('their bone name → VRM bone (hips, spine, chest, upperChest, neck, head, leftShoulder, leftUpperArm, leftLowerArm, leftHand, leftUpperLeg, leftLowerLeg, leftFoot, leftToes, and right…)'),
        inPlace: z.boolean().optional(),
        face: z.boolean().optional().describe('turn it to face +Z (default true)'),
        tags: z.array(z.string()).optional(),
        license: z.string().optional(),
        redistributable: z.boolean().optional(),
        up: z.enum(['auto', 'y', 'z']).optional().describe('SMPL: which way is up in the capture'),
        overwrite: z.boolean().optional(),
        timeoutSec: timeoutArg,
      },
    },
    args =>
      run(async () => {
        const target = args.into === 'project' ? project : project.isInitialised() ? project : undefined;
        if ([args.file, args.meshy, args.fromSkeleton].filter(Boolean).length !== 1) throw new Error('Give one of file, meshy or fromSkeleton.');
        if (args.meshy) {
          const r = await importMeshy(project, providers, { actionIds: args.meshy, into: args.into, timeoutSec: args.timeoutSec });
          return [text(opSummary(r))];
        }
        let summary: MotionSummary;
        const notes: string[] = [];
        if (args.fromSkeleton) {
          const skeleton = resolveSkeleton(project, undefined, args.fromSkeleton.skeletonId);
          const animation = skeleton.animations[args.fromSkeleton.animation];
          if (!animation) throw new Error(`Skeleton "${skeleton.id}" has no animation "${args.fromSkeleton.animation}"`);
          const motion = motionFrom2D(skeleton, args.id ?? args.fromSkeleton.animation, animation);
          const into = args.into ?? 'library';
          claimMotionId(target, motion.id, into, args.overwrite);
          saveMotion(target, { ...motion, ...(args.name ? { name: args.name } : {}), tags: [...motion.tags, ...(args.tags ?? [])] }, into);
          forgetHistory(target, motion.id, into);
          summary = summarise(motion, into);
        } else {
          const r = await importMotionFile(target, { ...args, file: args.file });
          summary = r.motion;
          notes.push(`Rig: ${r.rig}.`, ...r.notes);
        }
        const { motion } = getMotion(target, summary.id);
        const sheet = await motionSheet(motion, { pitch: project.isInitialised() ? cameraPitch(project, undefined) : 30 });
        return [text([`Imported ${motionText(summary)}`, ...notes].join('\n')), image(sheet)];
      })
  );

  server.registerTool(
    'motion_from_video',
    {
      title: 'A 3D motion from a video',
      description:
        "Paid (fal, SAM 3D Body: about $0.02 a frame). Motion capture from a video of a person (a phone clip, or a generated one): ffmpeg takes fps frames a second (default 15) from start for duration, up to maxFrames (default 60), and each goes to SAM 3D Body; when every frame is back, their 3D keypoints become a motion (each bone swung to where its joints point, the body's own up and left setting the axes, frames with nobody filled from their neighbours, smooth frames either side averaged), faced +Z with travel taken out and contacts found, saved like an import. Film the whole body, side-on or three-quarter, with a still camera. A tracker's own output (GVHMR's or WHAM's SMPL .npz) comes in free through motion_import { file }. Untested live: check the result with motion_get, then motion_edit { cycle: true } for a loop.",
      inputSchema: {
        video: z.string().describe('a video file, relative to the project root, or absolute (needs ffmpeg)'),
        id: z.string().regex(/^[a-z0-9][a-z0-9-_]*$/).optional().describe("default from the file's name"),
        name: z.string().optional(),
        into: z.enum(['library', 'project']).optional(),
        fps: z.number().positive().max(30).optional(),
        start: z.number().nonnegative().optional().describe('seconds'),
        duration: z.number().positive().optional().describe('seconds'),
        maxFrames: z.number().int().min(2).max(150).optional(),
        smooth: z.number().int().min(0).max(5).optional().describe('frames either side averaged (default 1)'),
        tags: z.array(z.string()).optional(),
        overwrite: z.boolean().optional(),
        timeoutSec: timeoutArg,
      },
    },
    args =>
      run(async () => {
        const r = await motionFromVideo(project, providers, args);
        return [text(opSummary(r))];
      })
  );

  server.registerTool(
    'motion_edit',
    {
      title: 'Edit a 3D motion',
      description:
        "Free. Change a motion where it is (the game's copy if it has one, else the library's): trim to frames; cycle (true: find the whole cycle whose pose comes back closest, keep just it and spread what's left of the seam across it, no frames lost; or { start, period }), the way to make a walk loop; loop (cross-fade that many frames of the end into the start: only for a clip already about one cycle long; the result reports the seam in typical steps and warns otherwise); mirror (left ↔ right); turn (degrees, or 'front' to face +Z); neutralise ({ bone: keep }: take away that share of a bone's constant turn, keeping its swing, e.g. { neck: 0, head: 0.5 } for a big-headed character's walk); speed; duration (seconds it should last, a loop one cycle: e.g. about 2 s fits Ludo); frames (resample to exactly that many, keeping the length); fps (resample, keeping the length); inPlace; rename (newId), name, notes and tags. Applied in that order. saveAs writes the result as a new motion instead. Contacts are found again after anything that moves frames. Every edit is kept: history 'undo' and 'redo' step through them, and 'revert' returns the motion as it was imported (redo then steps forward again); motion_get lists them. Importing it again with overwrite starts a new history. Returns its sheet.",
      inputSchema: {
        id: z.string(),
        where: z.enum(['project', 'library']).optional(),
        trim: z.tuple([z.number().int().nonnegative(), z.number().int().nonnegative()]).optional().describe('[first, last] frames, 0-based, inclusive'),
        cycle: z.union([z.literal(true), z.object({ start: z.number().int().nonnegative(), period: z.number().int().min(2) })]).optional(),
        loop: z.union([z.number().int().nonnegative(), z.boolean()]).optional(),
        mirror: z.boolean().optional(),
        turn: z.union([z.number(), z.literal('front')]).optional(),
        neutralise: z.record(z.string(), z.number().min(0).max(1)).optional().describe('VRM bone → how much of its constant turn to keep (0 takes it all out)'),
        speed: z.number().positive().optional(),
        duration: z.number().positive().optional().describe('seconds'),
        frames: z.number().int().min(2).max(1000).optional(),
        fps: z.number().positive().optional(),
        inPlace: z.boolean().optional(),
        newId: z.string().regex(/^[a-z0-9][a-z0-9-_]*$/).optional(),
        saveAs: z.string().regex(/^[a-z0-9][a-z0-9-_]*$/).optional(),
        name: z.string().optional(),
        notes: z.string().optional().describe("what it's for, or how it differs from similar ones ('' clears)"),
        sheet: z.boolean().optional().describe('default true'),
        tags: z.array(z.string()).optional(),
        addTags: z.array(z.string()).optional(),
        removeTags: z.array(z.string()).optional(),
        history: z.enum(['undo', 'redo', 'revert']).optional().describe('instead of an edit: undo the last, redo the last undone, or revert to the motion as imported'),
      },
    },
    args =>
      run(async () => {
        const { history, sheet: wantSheet, ...edit } = args;
        const target = project.isInitialised() ? project : undefined;
        if (history && Object.entries(edit).some(([k, v]) => v !== undefined && k !== 'id' && k !== 'where')) throw new Error('history goes on its own: undo, redo or revert, then edit.');
        const r = history ? stepHistory(target, args.id, history, args.where) : editStoredMotion(target, edit);
        const lines = [`${r.motion.id} (${r.where}): ${r.notes.join('; ') || 'nothing changed'}.`];
        if (wantSheet === false) return [text(lines.join('\n'))];
        const sheet = await motionSheet(r.motion, { pitch: project.isInitialised() ? cameraPitch(project, undefined) : 30 });
        return [text(lines.join('\n')), image(sheet)];
      })
  );

  server.registerTool(
    'motion_blend',
    {
      title: 'Blend one 3D motion into another',
      description:
        "Free. A transition from one motion into the next (walk into carry-walk, idle into run), saved as a motion of its own (tag transition) to play between them: over `frames` frames each bone fades from the first motion's pose to the second's with a smooth weight, both still playing (a one-shot is held at its end or start). Into a loop it lands on the phase closest to the first motion's, so the stride carries on; the result says which frame of the second motion to play on from (also in its notes). include 'all' saves the first motion up to the fade, the fade and the second to its end as one clip instead. Use the result like any motion (animate_from_model, export_cutout, animate_from_skeleton). Returns its sheet.",
      inputSchema: {
        from: z.string(),
        to: z.string(),
        frames: z.number().int().min(2).max(120).optional().describe("the fade's length, at the first motion's fps (default a third of a second)"),
        at: z.number().int().nonnegative().optional().describe("the first motion's frame where the fade starts (a one-shot: its last frames; a loop: 0)"),
        toFrame: z.number().int().nonnegative().optional().describe("the second motion's frame to fade into (default: a loop's closest phase, a one-shot's first)"),
        include: z.enum(['transition', 'all']).optional(),
        id: z.string().regex(/^[a-z0-9][a-z0-9-_]*$/).optional().describe('default <from>-to-<to>'),
        name: z.string().optional(),
        into: z.enum(['library', 'project']).optional().describe("default: this game's when either motion is the game's, else the library"),
        overwrite: z.boolean().optional(),
        sheet: z.boolean().optional().describe('default true'),
      },
    },
    args =>
      run(async () => {
        const { sheet: wantSheet, ...opts } = args;
        const r = blendStoredMotions(project.isInitialised() ? project : undefined, opts);
        const lines = [`${r.motion.id} (${r.where}): ${r.motion.frames} frames at ${Math.round(r.motion.fps * 100) / 100} fps; ${r.notes.join('; ')}.`];
        if (wantSheet === false) return [text(lines.join('\n'))];
        const sheet = await motionSheet(r.motion, { pitch: project.isInitialised() ? cameraPitch(project, undefined) : 30 });
        return [text(lines.join('\n')), image(sheet)];
      })
  );

  server.registerTool(
    'motion_export',
    {
      title: 'Write a 3D motion out as a file',
      description:
        "Free. A motion as a VRM Animation file (.vrma, a GLB with the VRMC_vrm_animation extension), so it can leave Atelier: three-vrm, UniVRM, VRoid and Blender's VRM add-on read it. Its bones stand in VRM's T-pose at about 1.7 m, so each track is the motion's own rotation, with the hips' height and sway on a translation track; a loop's first frame is written again at its end. rootMotion puts back the travel taken out on import. Default file exports/motions/<id>.vrma. Motions not marked redistributable (Mixamo's) are written, with a warning to keep the file private.",
      inputSchema: {
        id: z.string(),
        format: z.enum(['vrma']).optional(),
        file: z.string().optional().describe('relative to the project root, or absolute'),
        rootMotion: z.boolean().optional(),
      },
    },
    args =>
      run(() => {
        const r = exportMotion(project.isInitialised() ? project : undefined, args);
        return [text([`Wrote ${project.isInitialised() ? project.rel(r.file) : r.file} (${Math.round(r.bytes / 102.4) / 10} KB, from the ${r.where}).`, ...r.warnings].join('\n'))];
      })
  );

  server.registerTool(
    'motion_delete',
    {
      title: 'Delete a 3D motion',
      description:
        "Free. Remove a motion and its edit history: the game's copy if it has one, else the library's (which every game on this machine shares), or the one where names. This can't be undone. Sprites already drawn from it keep their frames; the result lists animations that would need it back to be redrawn.",
      inputSchema: {
        id: z.string(),
        where: z.enum(['project', 'library']).optional(),
      },
    },
    args =>
      run(() => {
        const r = deleteMotion(project.isInitialised() ? project : undefined, args.id, args.where);
        return [text([`Deleted ${args.id} from the ${r.where}.`, ...r.notes].join('\n'))];
      })
  );

  server.registerTool(
    'body_estimate',
    {
      title: "Measure a character's 3D body",
      description:
        "A character's body in 3D (asset.rig.body), which 3D motions move: limb lengths and shoulder and hip widths in the pixels of its stills. method 'rest' (default, free) measures it from its rest poses (skeleton_estimate or human_pose), undoing the camera's pitch; 3D motions do this anyway when there's no body. method 'sam3d' (about $0.02 on fal) measures its proportions with SAM 3D Body from one still, scaled to the rest poses' size. Returns the body and a mannequin with it.",
      inputSchema: {
        assetId: z.string(),
        method: z.enum(['rest', 'sam3d']).optional(),
        direction: z.string().optional().describe("sam3d: the still to measure (default 's')"),
        timeoutSec: timeoutArg,
      },
    },
    args =>
      run(async () => {
        const lines: string[] = [];
        if (args.method === 'sam3d') {
          const r = await estimateBodySam3d(project, providers, args);
          lines.push(opSummary(r));
          if (r.pending.length) return [text(lines.join('\n'))];
        } else estimateBodyFromRest(project, args.assetId);
        const body = project.asset(args.assetId).rig?.body;
        if (!body) return [text(lines.join('\n') || 'No body was measured.')];
        const len = (b: string) => Math.round(Math.hypot(...body.offsets[b]) * 10) / 10;
        lines.push(
          `Body (${body.source}, from ${body.from.join(', ')}): hips ${body.hipHeight} px up; thigh ${len('leftLowerLeg')}, shin ${len('leftFoot')}, upper arm ${len('leftLowerArm')}, forearm ${len('leftHand')}; shoulders ${Math.round((body.offsets.leftUpperArm[0] + body.offsets.leftShoulder[0]) * 20) / 10} wide, hips ${Math.round(body.offsets.leftUpperLeg[0] * 20) / 10}.`
        );
        const stand = motionFrom2D(humanoid('humanoid'), 'stand', { duration: 0.2, frames: 2, mode: 'repeat', groundLock: true, tracks: {} });
        const sheet = await motionSheet(stand, { body, pitch: cameraPitch(project, project.asset(args.assetId)), count: 1, directions: ['s', 'w', 'se'], title: `${args.assetId}: body` });
        return [text(lines.join('\n')), image(sheet)];
      })
  );

  // ---------------------------------------------------------------------------
  // Jobs, usage
  // ---------------------------------------------------------------------------

  const waitForAsset = async (assetId: string, timeoutSec: number) => {
    const r = await collectPending(project, providers, assetId, timeoutSec);
    return [text(opSummary(r)), ...(r.done.length ? await sheetFor(assetId, 'raw') : [])];
  };

  server.registerTool(
    'job_status',
    {
      title: 'Job status',
      description: 'Provider jobs and human requests: one by id, or the pending ones (optionally for one asset).',
      inputSchema: { id: z.string().optional(), assetId: z.string().optional() },
    },
    ({ id, assetId }) =>
      run(() => {
        const db = project.db();
        if (id) {
          const req = db.request(id);
          if (req) return [text(req)];
          const job = db.job(id);
          if (!job) throw new Error(`No job or request ${id}`);
          return [text({ ...job, op: { ...job.op, request: undefined } })];
        }
        return [
          text({
            jobs: db
              .jobs({ status: 'pending', assetId })
              .map(j => ({ id: j.id, assetId: j.assetId, provider: j.provider, kind: j.kind, createdAt: j.createdAt, providerJobs: j.op.jobs.length })),
            humanRequests: db
              .requests({ status: 'pending' })
              .filter(r => !assetId || r.assetId === assetId)
              .map(r => ({ id: r.id, kind: r.kind, assetId: r.assetId, title: r.title })),
          }),
        ];
      })
  );

  server.registerTool(
    'job_wait',
    {
      title: 'Wait for a job',
      description:
        "Wait for a provider job (gen_…) or a human request (hum_…) and collect its result. With assetId instead of id, collects every pending provider job for that asset. For a human request, make sure the user already has its URL (from human_pick / human_review) before waiting: they can't see anything new while this runs.",
      inputSchema: { id: z.string().optional(), assetId: z.string().optional(), timeoutSec: timeoutArg },
    },
    ({ id, assetId, timeoutSec }) =>
      run(async () => {
        const timeout = timeoutSec ?? 120;
        if (!id) {
          if (!assetId) throw new Error('Give id or assetId');
          return waitForAsset(assetId, timeout);
        }
        if (id.startsWith('hum_')) {
          const req = await waitForRequest(project, id, timeout);
          if (req.status === 'pending') {
            return [text(`Still waiting for the user: ${pageUrl((await ensureWeb()).url, project.root, `request/${req.id}`)}\nCall job_wait again later.`)];
          }
          const out: Content[] = [text({ id: req.id, kind: req.kind, status: req.status, result: req.result })];
          if (req.status === 'done' && req.kind === 'mask' && typeof req.result?.mask === 'string') {
            out.push(text(`Pass mask "${req.result.mask}" to edit_image (white = the area to change).`));
            out.push(image(fs.readFileSync(path.resolve(project.root, req.result.mask))));
          } else if (req.status === 'done' && req.kind === 'pose') {
            const redraw = req.result?.redraw as string[];
            if (redraw.length) out.push(text(`Frames drawn from the old joints: ${redraw.join(', ')}. Redraw them with animate_from_skeleton if the change matters.`));
            const saved = req.result?.saved as string[];
            out.push(...(saved.length ? [image(await restSheet(project, project.asset(req.assetId!), saved))] : []));
          } else if (req.status === 'done' && req.kind === 'annotate') {
            const marks = (req.result?.annotations ?? []) as Annotation[];
            const drawn = await drawOnFrames(project, req.assetId!, req.result?.stage === 'raw' ? 'raw' : 'frames', marks);
            if (marks.length) out.push(text(`Positions are in the ${req.result?.stage ?? 'frames'} frames' pixels. Numbers on the pictures match the notes.`));
            out.push(...drawn.images.map(i => image(i.png)));
          } else if (req.status === 'done' && req.kind === 'model') {
            if (req.result?.model) out.push(image(await modelSheet(project, req.assetId!)));
          } else if (req.status === 'done' && req.kind === 'look') {
            // nothing to draw: the user saw your marks
          } else if (req.status === 'done' && req.assetId) out.push(...(await sheetFor(req.assetId, req.kind === 'review' ? 'frames' : 'raw')));
          return out;
        }
        const job = project.db().job(id);
        if (!job) throw new Error(`No job ${id}`);
        if (job.status !== 'pending') return [text(`${id} is ${job.status}${job.error ? `: ${job.error}` : ''}`)];
        const r = await collectPending(project, providers, job.assetId, timeout, [id]);
        return [text(opSummary(r)), ...(r.done.length ? await sheetFor(job.assetId, 'raw', job.op.target?.animation ?? job.op.animation) : [])];
      })
  );

  server.registerTool(
    'job_cancel',
    {
      title: 'Cancel a job',
      description: 'Cancel a pending provider job (asks the provider too) or a human request.',
      inputSchema: { id: z.string() },
    },
    ({ id }) =>
      run(async () => {
        if (id.startsWith('hum_')) return [text(cancelRequest(project, id) ? `Cancelled ${id}` : `${id} was not pending`)];
        return [text(await cancelPending(project, providers, id))];
      })
  );

  server.registerTool(
    'asset_collect',
    {
      title: 'Collect pending jobs',
      description: 'Wait for and import every provider job still pending for an asset (same as job_wait with assetId).',
      inputSchema: { assetId: z.string(), timeoutSec: timeoutArg },
    },
    ({ assetId, timeoutSec }) => run(() => waitForAsset(assetId, timeoutSec ?? 60))
  );

  server.registerTool(
    'usage_balance',
    {
      title: 'Provider balance',
      description:
        "What's left at each configured provider (or one): remaining / total / renewal date per meter, as bars, plus the providers' raw responses. OpenAI's prepaid balance is an estimate from OPENAI_PREPAID_USD in .env.",
      inputSchema: { provider: providerArg },
      _meta: uiMeta(),
    },
    ({ provider }) =>
      run(async () => {
        const names = provider ? [provider] : IMAGE_PROVIDERS.filter(n => providers.has(n));
        if (!names.length) return { content: [text('No provider keys are configured.')], structuredContent: { view: 'balance', list: [] } };
        const list = await balances(providers, names, { project: project.isInitialised() ? project : undefined });
        return { content: [text(formatBalances(list)), text(redactImages(list))], structuredContent: { view: 'balance', list: redactImages(list), provider } };
      })
  );

  server.registerTool(
    'usage_report',
    {
      title: 'Usage report',
      description: 'Spend this session and all time (USD estimate plus raw provider units), budget caps, and the latest ledger entries.',
      inputSchema: { limit: z.number().int().positive().max(500).optional() },
      _meta: uiMeta(),
    },
    ({ limit }) =>
      run(async () => {
        const b = budgetStatus(project);
        const content = [
          text({
            session: b.session,
            today: b.today,
            run: b.run,
            allTime: b.allTime,
            caps: b.caps,
            exceeded: b.exceeded,
            usdPerUnit: project.config().budgets.usdPerUnit,
            ledger: project.db().ledger({ limit: limit ?? 20 }),
          }),
        ];
        return { content, structuredContent: { view: 'spend', budget: b, webUrl: await webLink('') } };
      })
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
        "raw/ → frames/: downscale by the style guide's workingScale, align to the asset's pivot and baseline, pad to the canvas. align 'set' (default) keeps the provider's motion and shifts the whole set; 'frame' centres every frame individually. Mirror targets are flipped about the pivot. directions normalises only those (and their flips), leaving the others as they are. Returns a drift report and a contact sheet with pivot (blue) and baseline (red) of the directions it normalised.",
      inputSchema: {
        assetId: z.string(),
        animation: z.string().optional(),
        directions: z.array(z.string()).optional().describe('only these directions (e.g. the ones just redrawn)'),
        sheet: sheetArg,
        align: z.enum(['set', 'frame']).optional(),
        tolerance: z.number().nonnegative().optional().describe('px of baseline drift before a frame is flagged (default 1)'),
      },
      _meta: uiMeta(),
    },
    args =>
      run(async () => {
        const { sheet, ...rest } = args;
        const results = await normaliseAsset(project, rest);
        const summary = results.map(r =>
          (r.derived
            ? `${r.animation}/${r.direction}: ${r.frames} frame(s), variant "${r.derived.variant}" of ${r.derived.from}`
            : r.mirroredFrom
            ? `${r.animation}/${r.direction}: ${r.frames} frame(s), mirrored from ${r.mirroredFrom}`
            : [
                `${r.animation}/${r.direction}: ${r.frames} frame(s), wobble ${r.report!.wobbleX}px, bounce ${r.report!.bounceY}px${
                  r.palette?.changed !== undefined ? `, quantised (${r.palette.changed} px changed)` : ''
                }`,
                ...r.report!.flags.map(f => `  ! ${f}`),
                ...r.report!.frames.filter(f => f.flags.length).map(f => `  frame ${f.index + 1}: ${f.flags.join('; ')}`),
              ].join('\n')) + (r.effects?.length ? '\n' + r.effects.map(e => `  ! ${e}`).join('\n') : '')
        );
        return framesView([text(summary.join('\n')), ...(await sheetChoice(sheet, args.assetId, 'frames', args.animation, args.directions))], { assetId: args.assetId, stage: 'frames', animation: args.animation });
      })
  );

  // ---------------------------------------------------------------------------
  // Deterministic variants (local, free; applied by normalise_frames)
  // ---------------------------------------------------------------------------

  const effectArgs = {
    assetId: z.string(),
    as: z.enum(['bake', 'variant']).optional(),
    name: z.string().regex(/^[a-z0-9][a-z0-9-_]*$/).optional().describe('variant name: its animations are <animation>-<name>'),
    animations: z.array(z.string()).optional().describe('variant: source animations (default: all that are not themselves variants)'),
    remove: z.boolean().optional().describe('remove this baked effect, or the variant with this name'),
    frames: z
      .union([z.array(z.number().int().positive()).min(1), z.record(z.string(), z.array(z.number().int().positive()).min(1))])
      .optional()
      .describe("variant: only these frames (1-based), as a list for every animation or { animation: [frames] }; the export adds <id>-variant-frames saying which source frame each holds"),
  };
  const shadowArg = z.boolean().optional().describe('variant: also give its frames the baked drop shadow (default: yes, except silhouettes)');

  const effectReply = async (
    args: { assetId: string; as?: 'bake' | 'variant'; name?: string; animations?: string[]; remove?: boolean; shadow?: boolean; frames?: number[] | Record<string, number[]> },
    effect: Effect,
    defaultAs: 'bake' | 'variant'
  ) => {
    if (args.frames && (args.as ?? defaultAs) !== 'variant') throw new Error('frames chooses which frames a variant keeps: pass as: \'variant\'.');
    const r = await setEffect(project, { ...args, as: args.as ?? defaultAs, effect }, assetId => normaliseAsset(project, { assetId }));
    const lines = [r.summary, r.changed.length ? '' : 'Nothing changed.'];
    if (!r.renormalised && r.changed.length) lines.push('It is applied the next time normalise_frames runs.');
    if (r.renormalised) lines.push('Re-normalised: frames/ now has the effect (base/ keeps the frames without it).');
    const shadow = r.asset.effects.find(e => e.type === 'drop_shadow');
    if (effect.type === 'drop_shadow' && shadow && 'width' in shadow) lines.push(`Shadow: ${shadow.width}×${shadow.height} px.`);
    return [text(lines.filter(Boolean).join('\n')), ...(r.renormalised ? await sheetFor(args.assetId, 'frames') : [])];
  };

  server.registerTool(
    'outline',
    {
      title: 'Outline',
      description:
        "An outline around the sprite, baked into every normalised frame (as 'bake', default) or as variant animations (as 'variant', e.g. a selection highlight: walk → walk-outline). Outer outlines grow the sprite by `width` px, so leave room on the canvas; inner recolours its edge instead. Kept on the asset and re-applied whenever normalise_frames runs.",
      inputSchema: {
        ...effectArgs,
        colour: Hex.optional().describe('#rrggbb (default black)'),
        width: z.number().int().min(1).max(8).optional(),
        corners: z.boolean().optional().describe('include diagonals (rounder); default false, the usual pixel-art outline'),
        inner: z.boolean().optional(),
      },
    },
    ({ colour, width, corners, inner, ...args }) => run(() => effectReply(args, { type: 'outline', colour: colour ?? '#000000', width: width ?? 1, corners: corners ?? false, inner: inner ?? false }, 'bake'))
  );

  server.registerTool(
    'drop_shadow',
    {
      title: 'Drop shadow',
      description:
        "A shadow baked under the sprite. 'ellipse' (default): a ground shadow centred on the pivot's column with its middle on the baseline, sized from the sprite's width unless width/height are given, and raised when the canvas has no room under the baseline (top-down, 3/4 and side games). 'offset': the sprite's silhouette shifted by offset (UI, icons). 'model': the asset's 3D model's own shadow on the ground, cast by the style guide's light, rendered beside each direction by generate_rotation { method: 'model' } (Blender's when render.engine is blender); directions with no render get none. Pixel art gets a hard-edged checkerboard below 75% opacity rather than soft alpha. Re-applied whenever normalise_frames runs; variants get it too unless shadow: false.",
      inputSchema: {
        ...effectArgs,
        shape: z.enum(['ellipse', 'offset', 'model']).optional(),
        colour: Hex.optional(),
        opacity: z.number().min(0).max(1).optional().describe('default 0.35'),
        width: z.number().int().positive().optional().describe('ellipse px'),
        height: z.number().int().positive().optional().describe('ellipse px'),
        offset: vecSchema.optional().describe('ellipse: from (pivot.x, baselineY); offset: the shift (e.g. {x: 2, y: 2})'),
      },
    },
    ({ shape, colour, opacity, width, height, offset, ...args }) =>
      run(() =>
        effectReply(
          args,
          { type: 'drop_shadow', shape: shape ?? 'ellipse', colour: colour ?? '#000000', opacity: opacity ?? 0.35, width, height, offset: offset ?? (shape === 'offset' ? { x: 1, y: 1 } : { x: 0, y: 0 }) },
          'bake'
        )
      )
  );

  server.registerTool(
    'hit_flash',
    {
      title: 'Hit flash',
      description:
        "Flash frames for when something is hit: every animation gets a copy tinted toward colour (default white, strength 1 = flat), as variant animations <animation>-hit (as 'variant', default). The game switches to e.g. walk-hit for a frame or two, keeping the frame index. Limit animations to keep the sheet small, or frames to keep only the frames the game flashes on ([1, 5], or { walk: [1, 5], attack: [3] }): walk-hit then holds just those, and the export's <id>-variant-frames item says which walk frame each one is (0-based), so the game swaps one in only when it's on one of them.",
      inputSchema: { ...effectArgs, colour: Hex.optional(), strength: z.number().min(0).max(1).optional(), shadow: shadowArg },
    },
    ({ colour, strength, ...args }) => run(() => effectReply(args, { type: 'hit_flash', colour: colour ?? '#ffffff', strength: strength ?? 1 }, 'variant'))
  );

  server.registerTool(
    'silhouette',
    {
      title: 'Silhouette',
      description:
        "Flat-colour copies of the sprite (default black), as variant animations <animation>-silhouette (as 'variant', default): for drawing a character hidden behind scenery, locked items, or 'who's that' reveals. Without the drop shadow unless shadow: true.",
      inputSchema: { ...effectArgs, colour: Hex.optional(), opacity: z.number().min(0).max(1).optional(), shadow: shadowArg },
    },
    ({ colour, opacity, ...args }) => run(() => effectReply(args, { type: 'silhouette', colour: colour ?? '#000000', opacity: opacity ?? 1 }, 'variant'))
  );

  server.registerTool(
    'palette_swap',
    {
      title: 'Palette swap',
      description:
        "Recolour an asset: map exact colours (from → to; tolerance lets nearby shades follow, keeping their shading), and/or shift hue/saturation/lightness. as 'asset' (default) makes a new asset newId with the source's raw frames and the swap baked in (an enemy's red variant; run it again to refresh it from the source); 'bake' recolours this asset; 'variant' adds <animation>-<name> animations. Pixel art: use exact palette colours (palette_extract lists them).",
      inputSchema: {
        ...effectArgs,
        as: z.enum(['asset', 'bake', 'variant']).optional(),
        newId: z.string().optional().describe("as 'asset': the copy's id (default <assetId>-alt)"),
        description: z.string().optional().describe("as 'asset': the copy's description"),
        map: z.record(Hex, Hex).optional(),
        tolerance: z.number().min(0).max(255).optional(),
        hue: z.number().min(-180).max(180).optional(),
        saturation: z.number().min(0).max(4).optional(),
        lightness: z.number().min(-1).max(1).optional(),
      },
    },
    ({ map, tolerance, hue, saturation, lightness, newId, description, ...args }) =>
      run(async () => {
        const effect = { type: 'palette_swap' as const, map: map ?? {}, tolerance: tolerance ?? 0, hue, saturation, lightness };
        if (!args.remove && !Object.keys(effect.map).length && hue === undefined && saturation === undefined && lightness === undefined) {
          throw new Error('Give map and/or hue, saturation, lightness');
        }
        if ((args.as ?? 'asset') !== 'asset') return effectReply({ ...args, as: args.as as 'bake' | 'variant' }, effect, 'bake');
        const id = newId ?? `${args.assetId}-alt`;
        const r = await paletteSwapAsset(project, { assetId: args.assetId, newId: id, effect, description }, assetId => normaliseAsset(project, { assetId }));
        return [
          text(`${r.refreshed ? 'Refreshed' : 'Created'} ${id}: ${args.assetId}'s raw frames with the swap baked in${Object.keys(project.framesOnDisk(id, 'frames')).length ? ', normalised' : ''}. Export it like any asset.`),
          ...(await sheetFor(id, 'frames')),
        ];
      })
  );

  server.registerTool(
    'collision_shape',
    {
      title: 'Collision shape',
      description:
        "Work out a collision shape from the normalised frames (before effects) and store it on the asset; export_asset then adds a plain JSON item <id>-collision with it relative to the sprite's origin (the pivot), and the preview page draws it. box: the sprite's bounds; feet: the bottom band, for top-down and 3/4 movement (default for characters in those projections); circle; polygon: a convex hull of up to maxPoints. Covers the union of the chosen animations (default: the default animation) over all directions. Or give the shape yourself with set. With animation, the shape is that animation's own (an attack's reach, a crouch's lower box), kept beside the asset's and exported in the same item under animations.<name>: perDirection gives each direction its own (a long body that turns with the sprite; flipped directions mirrored from their source's), and frames (1-based) measures only those frames and says it applies only on them (an attack's active frames; exported 0-based). set with animation (and direction) stores a shape you give; remove with animation drops just that one.",
      inputSchema: {
        assetId: z.string(),
        shape: z.enum(['box', 'feet', 'circle', 'polygon']).optional(),
        animations: z.array(z.string()).optional().describe("the asset's own shape: the animations it covers"),
        animation: z.string().optional().describe("this animation's own shape instead"),
        perDirection: z.boolean().optional().describe('with animation: a shape for each direction'),
        frames: z.array(z.number().int().positive()).optional().describe('with animation: the frames (1-based) it is measured on and applies to'),
        directions: z.array(z.string()).optional(),
        direction: z.string().optional().describe('with animation and set: the one direction the shape is for'),
        feet: z.number().min(0.05).max(1).optional().describe('feet: share of the sprite height (default 0.25)'),
        inset: z.number().int().nonnegative().optional().describe('px to shrink by on each side (forgiving hitboxes)'),
        maxPoints: z.number().int().min(3).max(32).optional(),
        threshold: z.number().int().min(0).max(254).optional(),
        set: CollisionShape.optional().describe('an explicit shape in canvas px, instead of computing one'),
        remove: z.boolean().optional(),
      },
    },
    ({ set, remove, animation, perDirection, direction, frames, ...args }) =>
      run(async () => {
        const asset = project.asset(args.assetId);
        const projection = project.styleGuide().projection;
        const kind = args.shape ?? (asset.kind === 'character' && (projection === 'three-quarter' || projection === 'top-down') ? 'feet' : 'box');
        if (animation) {
          if (!asset.animations[animation]) throw new Error(`"${asset.id}" has no animation "${animation}" (it has: ${Object.keys(asset.animations).join(', ')}).`);
          if (remove) {
            project.replaceAsset(asset.id, a => void (a.collisions && delete a.collisions[animation]), 'collision_shape');
            return [text(`Removed ${animation}'s collision shape.`)];
          }
          let entry: AnimationCollision;
          if (set) {
            const before = asset.collisions?.[animation] ?? {};
            entry = direction ? { ...before, directions: { ...before.directions, [direction]: set } } : { ...before, shape: set };
            if (frames?.length) entry = { ...entry, frames: [...new Set(frames)].sort((a, b) => a - b) };
          } else entry = await computeAnimationCollision(project, { ...args, shape: kind, animation, perDirection, frames });
          const { asset: updated } = project.replaceAsset(asset.id, a => void (a.collisions = { ...a.collisions, [animation]: entry }), 'collision_shape');
          const shown = entry.directions ? Object.entries(entry.directions) : entry.shape ? [[direction ?? asset.directions[0], entry.shape] as const] : [];
          const pics = await Promise.all(shown.slice(0, 8).map(([d, sh]) => collisionPreview(project, updated, sh, { animation, direction: d, frame: entry.frames?.[0] })));
          return [
            text(`${animation}'s collision (canvas px)${entry.frames ? ` on frames ${entry.frames.join(', ')}` : ''}: ${JSON.stringify(entry.directions ?? entry.shape)}\nExported in ${asset.id}-collision under animations.${animation}, relative to the pivot.`),
            ...pics.map(p => image(p)),
          ];
        }
        if (remove) {
          project.replaceAsset(asset.id, a => void delete a.collision, 'collision_shape');
          return [text(`Removed ${asset.id}'s collision shape.`)];
        }
        const shape = set ?? (await computeCollision(project, { ...args, shape: kind }));
        const { asset: updated } = project.replaceAsset(asset.id, a => void (a.collision = shape), 'collision_shape');
        return [
          text(`Collision (canvas px): ${JSON.stringify(shape)}\nExported relative to the pivot: ${JSON.stringify(collisionForExport(updated, shape))}`),
          image(await collisionPreview(project, updated, shape)),
        ];
      })
  );

  server.registerTool(
    'attachment_keyframes',
    {
      title: 'Per-frame attachment points',
      description:
        "Free. Move an attachment point frame by frame within one animation (a sword in a swinging hand, a muzzle that bobs): keyframes in canvas px (frames 1-based, each held until the next), or joint to follow a skeleton joint per frame in an animation drawn from a skeleton or a 3D motion (PixelLab labels: 'RIGHT ARM' is the right wrist, 'LEFT LEG' the left ankle, NOSE, NECK…), plus an offset. Flipped directions and variants use their source's, mirrored. A point the asset doesn't have yet is added at the first keyframe. Exported as sprite's attachmentPointKeyframes; the game reads sprite.getAttachmentPoint(name). Returns the frames with the point marked.",
      inputSchema: {
        assetId: z.string(),
        point: z.string().describe('attachment point name, e.g. "hand-right"'),
        animation: z.string(),
        directions: z.array(z.string()).optional().describe('default: every drawn direction the joint covers; one direction for keyframes'),
        keyframes: z.array(z.object({ frame: z.number().int().positive(), x: z.number(), y: z.number() })).optional().describe('canvas px, frames 1-based'),
        joint: z.string().optional().describe('a skeleton joint to follow per frame, e.g. "RIGHT ARM"'),
        offset: vecSchema.optional().describe('canvas px added to the joint, e.g. from the wrist to the grip'),
        remove: z.boolean().optional(),
      },
    },
    args =>
      run(async () => {
        const r = await setAttachmentKeyframes(project, args);
        const lines = Object.entries(r.keyframes)
          .filter(([, points]) => points[args.point])
          .map(([d, points]) => `${args.animation}/${d}: ${points[args.point].map(k => `#${k.frame + 1} (${k.x}, ${k.y})`).join(', ')}`);
        const sheet = args.remove ? undefined : await attachmentSheet(project, args.assetId, args.animation, args.point);
        return [
          text(
            [
              args.remove ? `Removed "${args.point}" keyframes from ${args.animation}.` : `"${args.point}" in ${args.animation}:`,
              ...lines,
              r.changed.length ? 'Export again to give the game the new keyframes.' : 'Nothing changed.',
            ].join('\n')
          ),
          ...(sheet ? [image(sheet)] : []),
        ];
      })
  );

  server.registerTool(
    'clean_strays',
    {
      title: 'Remove stray fragments',
      description:
        "Remove small detached islands of pixels (specks, slivers under the feet) from an asset's raw frames: anything smaller than maxShare (default 0.01) of the figure's area and not connected to it. Animations that were normalised are re-normalised. dryRun lists what would go. Check the sheet: a deliberately separate small part (a thrown object, a sparkle) would be removed too.",
      inputSchema: {
        assetId: z.string(),
        animation: z.string().optional(),
        direction: z.string().optional(),
        maxShare: z.number().positive().max(0.5).optional(),
        dryRun: z.boolean().optional(),
      },
    },
    args =>
      run(async () => {
        const r = await cleanStrays(project, args);
        const lines = r.sets.map(s => `${s.animation}/${s.direction}: ${s.pixels} px in frame(s) ${s.frames.map(i => i + 1).join(', ')}`);
        return [
          text(
            [
              r.sets.length ? `${args.dryRun ? 'Would remove' : 'Removed'}:\n${lines.join('\n')}` : 'No stray fragments found.',
              r.renormalised.length ? `Re-normalised: ${r.renormalised.join(', ')}` : '',
            ]
              .filter(Boolean)
              .join('\n')
          ),
          ...(r.sets.length && !args.dryRun ? await sheetFor(args.assetId, r.renormalised.length ? 'frames' : 'raw', args.animation) : []),
        ];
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
      _meta: uiMeta(),
    },
    ({ assetId, stage, animation }) =>
      run(async () => framesView([image(await assetContactSheet(project, { assetId, stage, animation, maxWidth: 1200 }))], { assetId, stage, animation }))
  );

  server.registerTool(
    'quantise_palette',
    {
      title: 'Quantise to palette',
      description:
        "Snap an asset's frames (default: normalised) to a palette, in place. Palette: an explicit file in art/style/, else the style guide's palette.file, else a shared palette of maxColors extracted from the frames. Pixel styles also snap alpha to 0/255. Set style palette.enforce to 'quantise' to do this on every normalise.",
      inputSchema: {
        assetId: z.string(),
        stage: z.enum(['raw', 'frames']).optional(),
        animation: z.string().optional(),
        palette: z.string().optional().describe('palette file relative to art/style/'),
        maxColors: z.number().int().min(2).max(256).optional(),
        binaryAlpha: z.boolean().optional(),
      },
    },
    args =>
      run(async () => {
        const r = await quantiseAsset(project, args);
        return [
          text(`${r.frames} frame(s), ${r.changed} px changed. Palette: ${r.source}\n${r.palette.join(' ')}`),
          ...(await sheetFor(args.assetId, args.stage ?? 'frames', args.animation)),
        ];
      })
  );

  server.registerTool(
    'palette_extract',
    {
      title: 'Extract palette',
      description:
        "Build a shared palette (median cut) from an asset's frames or from image files, saved as art/style/<name>.hex and <name>.png (1px strip). apply: true points the style guide's palette.file and PixelLab colorImage at it.",
      inputSchema: {
        assetId: z.string().optional(),
        files: z.array(z.string()).optional().describe('image paths relative to the project root'),
        stage: z.enum(['raw', 'frames']).optional(),
        maxColors: z.number().int().min(2).max(256),
        name: z.string().regex(/^[\w-]+$/).optional().describe("file name without extension (default 'palette')"),
        apply: z.boolean().optional(),
      },
    },
    args =>
      run(async () => {
        const r = await extractPaletteTo(project, args);
        return [text(`${r.colours.length} colours → ${project.rel(r.hexFile)}, ${project.rel(r.pngFile)}${args.apply ? ' (applied to the style guide)' : ''}\n${r.colours.join(' ')}`)];
      })
  );

  server.registerTool(
    'pixelate',
    {
      title: 'Pixelate',
      description:
        "Turn an asset's painted frames into pixel art, locally and free: every pixelSize × pixelSize cell becomes one flat colour with hard edges, then colours snap to the style guide's palette, or, if it has none, to a palette of `colours` shared by all the asset's frames. Stored on the asset and applied by every normalise, before effects, so regenerating keeps the look; raw/ and sources/ are never touched, so remove: true brings the painted frames back. The canvas stays the same, so pivots, baselines and collision shapes still hold. Calling again takes a new palette from the raw frames. Outlines and shadows then come out hard-edged: give an outline a width of pixelSize. Returns a contact sheet.",
      inputSchema: {
        assetId: z.string(),
        pixelSize: z.number().int().positive().optional().describe('cell size in canvas px (default: about 64 cells across the canvas, so 1 up to 95 px, 2 for 128). 1 keeps the canvas\'s pixels and only flattens colours and edges'),
        colours: z.number().int().min(2).max(256).optional().describe(`size of the asset's own palette when the style guide has none (default ${DEFAULT_COLOURS})`),
        remove: z.boolean().optional().describe('take it off and bring the painted frames back'),
      },
    },
    args =>
      run(async () => {
        const r = await setPixelate(project, args, id => normaliseAsset(project, { assetId: id }));
        if (!r.recipe) return [text(`"${args.assetId}" is no longer pixelated.`), ...(await sheetFor(args.assetId, 'frames'))];
        const colours = project.styleGuide().palette.file ? `the style guide's palette` : `${r.recipe.palette?.length ?? r.recipe.colours ?? DEFAULT_COLOURS} colours of its own`;
        const when = r.normalised ? 'Frames rebuilt.' : 'There are no raw frames yet, so this applies from the first normalise.';
        return [text(`"${args.assetId}": ${r.recipe.pixelSize} px cells, ${colours}. ${when}`), ...(await sheetFor(args.assetId, 'frames'))];
      })
  );

  server.registerTool(
    'animate_retime',
    {
      title: 'Retime animation',
      description:
        "Change fps or repeat mode, or resample an animation to a new frame count (nearest frame, raw and normalised). No provider call. Resampling a generated cycle drops or repeats frames, which can make the loop hitch: prefer changing fps, and only resample when the game needs an exact count (say so to the user).",
      inputSchema: {
        assetId: z.string(),
        animation: z.string(),
        fps: z.number().positive().optional(),
        mode: SpriteMode.optional(),
        frames: z.number().int().positive().optional(),
      },
    },
    args => run(async () => [text(await retimeAnimation(project, args))])
  );

  server.registerTool(
    'preview_gif',
    {
      title: 'Preview GIF',
      description: 'Write an animated GIF of one animation/direction to exports/<id>/ (for sharing or a quick look) and return it.',
      inputSchema: {
        assetId: z.string(),
        animation: z.string(),
        direction: z.string().optional(),
        stage: z.enum(['raw', 'frames']).optional(),
        scale: z.number().int().min(1).max(16).optional(),
      },
      _meta: uiMeta(),
    },
    args =>
      run(async () => {
        const r = await previewGif(project, args);
        return framesView([text(project.rel(r.file)), image(r.gif, 'image/gif')], { assetId: args.assetId, stage: args.stage, animation: args.animation, direction: args.direction });
      })
  );

  // ---------------------------------------------------------------------------
  // QA
  // ---------------------------------------------------------------------------

  server.registerTool(
    'qa_walk_cycle',
    {
      title: 'Walk-cycle QA',
      description:
        "Check a cycle's normalised frames: foot height on contact frames (animations.<name>.contacts, 0-based; suggests them if unset), the loop seam (last → first vs a typical step), silhouette-area / centre wobble, and for characters the head width and height against the same direction's stand (flagged below 0.88× the stand's head, back views 0.83×: a transfer that drew it taller and thinner). Mirrored directions are covered by their source.",
      inputSchema: { assetId: z.string(), animation: z.string(), direction: z.string().optional(), tolerance: z.number().nonnegative().optional(), sheet: sheetArg },
    },
    args =>
      run(async () => {
        const reports = await qaWalkCycle(project, args);
        const lines = reports.map(r =>
          [
            `${r.animation}/${r.direction}: ${r.frames} frames, seam ${r.seamRatio}×, area wobble ${Math.round(r.areaWobble * 100)}%, contacts ${r.contacts?.join(',') ?? `unset (suggest ${r.suggestedContacts.join(',')})`}${r.proportions ? `, head ${r.proportions.head}× and height ${r.proportions.height}× the stand's` : ''}`,
            formatIssues(r.issues),
          ]
            .filter(Boolean)
            .join('\n')
        );
        return [text(lines.join('\n\n')), ...(await sheetChoice(args.sheet, args.assetId, 'frames', args.animation, args.direction ? [args.direction] : undefined))];
      })
  );

  server.registerTool(
    'qa_report',
    {
      title: 'QA report',
      description:
        "Every deterministic check for an asset: missing/empty/mis-sized frames, content touching the canvas edge, soft alpha in pixel art, off-palette colours, direction/frame-count mismatches, walk-cycle QA for walk/run or animations with contacts, each animation's head width and height against its stand (characters), and, for animations drawn from the rig through a motion that holds the hands forward (a carry), whether side views have anything drawn at the hands. Status pass | warn | fail.",
      inputSchema: { assetId: z.string() },
      _meta: uiMeta(),
    },
    ({ assetId }) =>
      run(async () => {
        const r = await qaReport(project, assetId);
        const heads = r.proportions.length ? `\nHead × stand: ${[...new Set(r.proportions.map(p => p.animation))].map(a => `${a} ${r.proportions.filter(p => p.animation === a).map(p => `${p.direction} ${p.head}`).join(' ')}`).join('; ')}` : '';
        return framesView([text(`${assetId}: ${r.status.toUpperCase()} (${r.stage})\n${formatIssues(r.issues) || 'No issues.'}${heads}`)], {
          assetId,
          stage: r.stage === 'raw' ? 'raw' : 'frames',
          qa: { status: r.status, issues: r.issues },
        });
      })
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
      _meta: uiMeta(),
    },
    ({ assetId }) =>
      run(async () => {
        const r = await exportAsset(project, assetId);
        const content = [
          text(
            [
              `Sheet: ${project.rel(r.sheet)} (${r.size.width}×${r.size.height}, ${r.size.columns}×${r.size.rows} cells)`,
              `Content list: ${project.rel(r.content)}`,
              `Preview: ${r.preview}`,
              ...(r.cutout ? [`Cut-out: ${project.rel(r.cutout.sheet)}`, ...r.cutout.notes] : []),
              ...r.warnings.map(w => `! ${w}`),
            ].join('\n')
          ),
        ];
        if (project.asset(assetId).kind === 'tileset') return content;
        return { content, structuredContent: { view: 'export', assetId, sheet: project.rel(r.sheet), warnings: r.warnings, webUrl: await webLink(`export/${assetId}`) } };
      })
  );

  // ---------------------------------------------------------------------------
  // 3D models (Phase 7)
  // ---------------------------------------------------------------------------

  server.registerTool(
    'generate_model',
    {
      title: 'Make a 3D model of an asset',
      description:
        "Paid. Turn an asset's still into a 3D model (GLB in assets/<id>/models/, on asset.model), as a stand-in that renders every direction with one shape and scale. Sends the larger original behind the still, with its transparency. provider fal (default when FAL_KEY is set): model trellis-2 (about $0.30, textured, the most faithful), hunyuan3d ($0.48 textured) or sam3d ($0.02, also returns the object's pose); provider ludo: prop (4 credits; takes backImage, but came back as a thin card) or hero (15: a round head, the back invented). Multi-view (fal, untested live): hunyuan3d-mv (front, back and left side) or trellis-multi, with backImage and sideImage, or views: 'auto' to use the asset's own stand/n and stand/w. Otherwise the back is invented. A character modelled flat from the side (a head less than half as deep as wide) is warned about. seed for a different try; Hunyuan3D gets its image flattened onto white. Then: model_fit_view (free) to find the view the still was drawn at, so renders keep its size and front, and generate_rotation { method: 'model' } to render directions. Waits up to timeoutSec, else job_wait. Returns the model from eight directions at the game's camera.",
      inputSchema: {
        assetId: z.string(),
        from: z.string().optional().describe("the direction whose raw still to model (default 's'). Generators take the image as the front"),
        animation: z.string().optional().describe("default 'stand'"),
        image: z.string().optional().describe('a frame reference or path to model instead (a larger or cleaner picture)'),
        backImage: z.string().optional().describe('the same subject from behind, same scale (Ludo prop, or a fal multi-view model)'),
        sideImage: z.string().optional().describe("its left side (the still facing w), for a fal multi-view model"),
        views: z.literal('auto').optional().describe("the asset's own raw stand/n as the back and stand/w as the side, for a fal multi-view model"),
        seed: z.number().int().nonnegative().optional(),
        provider: z.enum(['fal', 'ludo']).optional(),
        model: z.string().optional().describe("fal: trellis-2 | hunyuan3d | hunyuan3d-mv | trellis-multi | tripo | sam3d | an endpoint id (default providerStyle.fal.model). ludo: prop | hero"),
        rig: z.boolean().optional().describe("Ludo: rigged as it's made (1 credit more), so rig_model isn't needed"),
        sheet: z.string().optional().describe("a model sheet (reference_generate { mode: 'model-sheet' }): 'ref:<id>', its front as the image and its back and side as the other views; checked first"),
        acceptSheet: z.boolean().optional().describe('use a sheet that fails its checks anyway'),
        candidates: z
          .union([
            z.literal('default'),
            z.array(z.object({ provider: z.enum(['fal', 'ludo']).optional(), model: z.string().optional(), seed: z.number().int().nonnegative().optional(), views: z.literal('auto').optional(), sheet: z.boolean().optional(), rig: z.boolean().optional() })).min(1),
          ])
          .optional()
          .describe("Phase 14: a tournament. Several models in one round, each kept in modelHistory, scored against every drawn still at its audited angle (direction_audit), and the best kept as the model. 'default': the multi-view generators from the sheet, plus Ludo hero (or prop) and TRELLIS.2 from the front still. An entrant's sheet: true takes the sheet"),
        timeoutSec: timeoutArg,
      },
    },
    args =>
      run(async () => {
        if (args.candidates) {
          const t = await modelTournament(project, providers, { assetId: args.assetId, candidates: args.candidates, sheet: args.sheet, acceptSheet: args.acceptSheet, from: args.from, timeoutSec: args.timeoutSec });
          const lines = [
            `Tournament ${t.tournament}: ${t.entrants.length} entrant(s).`,
            ...t.entrants.map(e => `- ${e.provider ?? 'default'}:${e.model ?? 'default'}${e.sheet ? ' (sheet)' : ''}${e.rig ? ' (rigged)' : ''}: ${e.genId ?? 'not made'}${e.warnings.length ? ` (${e.warnings.join('; ')})` : ''}`),
            opSummary(t.result),
            ...(t.scored ? standingsLines(t.scored) : []),
            ...t.notes,
          ];
          const card = t.scored ? await reportCard(project, args.assetId) : undefined;
          return [text(lines.join('\n')), ...(card ? [image(card.sheet)] : [])];
        }
        const r = await generateModel(project, providers, args);
        const lines = [opSummary(r)];
        const model = project.asset(args.assetId).model;
        if (model && r.done.length) lines.push(`Model: assets/${args.assetId}/${model.file} (${model.source}). Next: model_fit_view, then generate_rotation { method: 'model' }.`);
        return [text(lines.join('\n')), ...(r.sheet ? [image(r.sheet)] : [])];
      })
  );

  server.registerTool(
    'model_fit_view',
    {
      title: "Fit a model to its source's view",
      description:
        "Free. Find the yaw, pitch, scale and offset an asset's still was drawn at, by rendering its model on a grid of views and scoring each against the still's silhouette (IoU) and colours, then refining. Writes model.fit, which sets the scale frames are rendered at (so the model keeps the source's size), turns the model's front to face s unless it was set by hand, and, when the model's texture renders darker than the still (TRELLIS.2 bakes a de-lit albedo), sets model.colour.gamma so renders lift it. The pitch it finds is the game's camera as drawn: with fits on a few assets of a kind agreeing, set that kind's camera to it (style_guide_update { views: { byKind: { <kind>: { pitch } } } }, or views.default for the whole game); the result says when the fit is far from the asset's camera. With a front set by hand (or keepFront), only ±30° round it is searched, then the whole turn too if that overlaps under 50%. Returns the model from eight directions and the fit: source, render, and the two overlaid (red: only the source, blue: only the render).",
      inputSchema: {
        assetId: z.string(),
        direction: z.string().optional().describe("the still to fit to (default: the last fit's, else 's')"),
        animation: z.string().optional().describe("default 'stand'"),
        frame: z.number().int().positive().optional().describe('1-based, default 1'),
        pitch: z.number().min(0).max(90).optional().describe('fix the pitch (e.g. the style guide\'s) instead of searching'),
        keepFront: z.boolean().optional().describe("keep the model's front, searching only ±30° round it"),
      },
    },
    args =>
      run(async () => {
        const r = await fitModelView(project, args);
        const f = r.fit;
        const lines = [
          `Fitted ${args.assetId} to raw/${f.frame}: pitch ${f.pitch}°, turned ${f.yaw}° beyond ${f.direction}, ${f.scale} canvas px per unit, offset ${f.offset.join(', ')} px, IoU ${f.iou}.`,
          `Front: ${r.front.yaw}° (${r.front.source}).`,
          `${args.assetId}'s camera: ${describeViewSource(viewSourceOf(project.styleGuide(), project.asset(args.assetId)))} (${f.pitch}° measured here).`,
          ...r.warnings.map(w => `Warning: ${w}`),
        ];
        return [text(lines.join('\n')), image(r.sheet)];
      })
  );

  server.registerTool(
    'render_model',
    {
      title: "Render an asset's model",
      description:
        "Free. The asset's 3D model from any view, as images: a direction (any compass name or yNNN) or a yaw, at the style guide's camera unless pitch, mode or fov say otherwise. passes: colour (unlit albedo), lit (the style guide's light), depth (light = near), normals (green up), mask (white on black), parts (a colour per mesh). Framed on the asset's canvas as frames are (pivot, baseline, the model's scale), or a square of `size` px that fits it from every side. Nothing is written: generate_rotation { method: 'model' } writes frames.",
      inputSchema: {
        assetId: z.string(),
        direction: z.string().optional(),
        yaw: z.number().optional().describe('degrees: 0 faces the camera, 90 faces screen-right'),
        pitch: z.number().min(0).max(90).optional(),
        mode: z.enum(['orthographic', 'perspective']).optional(),
        fov: z.number().min(1).max(120).optional(),
        passes: z.array(z.enum(['colour', 'lit', 'depth', 'normals', 'mask', 'parts'])).optional().describe("default ['colour']"),
        size: z.number().int().min(16).max(2048).optional(),
        supersample: z.number().int().min(1).max(4).optional(),
        motion: z.string().optional().describe("the rigged model (Phase 9) in a library motion, at `at`; it's turned by the rig's own front (model.rig.front)"),
        clip: z.string().optional().describe("the rigged model in one of its clips, at `at`"),
        at: z.number().min(0).max(1).optional().describe('how far through the motion or clip (default 0)'),
      },
    },
    args =>
      run(async () => {
        if (args.motion || args.clip) {
          const images = await renderRigImages(project, args);
          return [text(`${args.assetId}'s rigged model in ${args.motion ?? args.clip} at ${args.at ?? 0}. Passes: ${images.map(i => i.pass).join(', ')}.`), ...images.map(i => image(i.png))];
        }
        const r = await renderModelImages(project, args);
        const v = r.view;
        return [
          text(`${args.assetId}: yaw ${v.yaw}°, pitch ${v.pitch}°, ${v.mode}${v.mode === 'perspective' ? ` (fov ${v.fov}°)` : ''}, ${Math.round(r.scale * 100) / 100} px per unit. Passes: ${r.images.map(i => i.pass).join(', ')}.`),
          ...r.images.map(i => image(i.png)),
        ];
      })
  );

  // ---------------------------------------------------------------------------
  // Animated 3D characters (Phase 9)
  // ---------------------------------------------------------------------------

  server.registerTool(
    'rig_model',
    {
      title: "Rig an asset's model",
      description:
        "Paid. Give the asset's 3D model (generate_model) a skeleton and skin weights, so it can play motions: provider ludo (default; 1 credit) with type humanoid (its 22-joint template, named as Mixamo names them, so library motions play on it) or quadruped/other (its general rig, for any body; play Ludo's clips on it with model_clip), or fal (Meshy's rigging, humanoids only, about $0.20). The rigged GLB is kept in models/ as model.rig, with its bones mapped to VRM's, and its own front (model.rig.front): riggers hand back their own mesh, often turned differently from the model (Ludo's faces +Z), so it's measured from the skeleton (or against the model, for non-humanoids). A wrong one is set with asset_update { model: { rig: { front: { yaw, source: 'human' } } } }. Returns the rig from four directions.",
      inputSchema: {
        assetId: z.string(),
        type: z.enum(['humanoid', 'quadruped', 'other']).optional().describe('default: humanoid for a character, else other'),
        provider: z.enum(['ludo', 'fal']).optional(),
        timeoutSec: timeoutArg,
      },
    },
    args =>
      run(async () => {
        const r = await rigModel(project, providers, args);
        const lines = [opSummary(r)];
        const rig = project.asset(args.assetId).model?.rig;
        if (rig && r.done.length) lines.push(`Rig: ${rig.file} (${rig.source}, ${rig.joints} joints${rig.humanoid ? ', a humanoid: library motions play on it' : ''}).`);
        return [text(lines.join('\n')), ...(rig && r.done.length ? [image(await performanceSheet(project, args.assetId, {}))] : [])];
      })
  );

  server.registerTool(
    'model_clip',
    {
      title: 'Add a motion clip to a rigged model (Ludo)',
      description:
        "Paid (Ludo). A motion made for this rig, kept with the model (models/clips/) to play with animate_from_model { clip }: a preset (an id from motion_presets: walks, runs, attacks, idles, also for animals) retargeted onto it, or a motion in words (prompt), which returns several candidates (variants, default 2) named <name>-1, <name>-2 to choose from. This is how quadrupeds and other non-humanoid rigs get motions; humanoids can also play library motions for free. mirror swaps left and right; inPlace removes travel.",
      inputSchema: {
        assetId: z.string(),
        preset: z.string().optional(),
        prompt: z.string().optional(),
        name: z.string().regex(/^[a-z0-9][a-z0-9-_]*$/).optional(),
        mirror: z.boolean().optional(),
        inPlace: z.boolean().optional(),
        variants: z.number().int().min(1).max(8).optional(),
        loop: z.boolean().optional(),
        timeoutSec: timeoutArg,
      },
    },
    args =>
      run(async () => {
        const r = await addModelClip(project, providers, args);
        const clips = project.asset(args.assetId).model?.rig?.clips ?? [];
        const lines = [opSummary(r), `Clips: ${clips.map(c => `${c.name} (${Math.round((c.frames / c.fps) * 100) / 100} s)`).join(', ') || 'none yet'}.`];
        const newest = clips.at(-1);
        if (!newest || !r.done.length) return [text(lines.join('\n'))];
        // several candidates: side by side, to pick one with model_clip_pick
        const group = clipCandidates(project, args.assetId, newest.name);
        return [text(lines.join('\n')), image(group.length > 1 ? await candidatesSheet(project, args.assetId, newest.name) : await performanceSheet(project, args.assetId, { clip: newest.name, count: 6 }))];
      })
  );

  server.registerTool(
    'model_hold',
    {
      title: 'Put an item in a rigged model\'s hand',
      description:
        "Free. Another asset's model (a sword, a torch, a box: generate_model on it, or boxes on the Model page) held on one of the rigged model's bones: placed once at rest (its grip on the bone, plus offset, turned by rotation, its longest side `length` of the character's height) and carried by the bone from there. animate_from_model { output: 'direct' | 'pixel' } then renders each held item as a layer of its own, <animation>-<name>: its own pixels with what the body hides already taken out, so the game draws it over the body frame for frame (export_asset lists them in <id>-layers) and can swap or drop it. render_model shows the model holding it. Frames already drawn don't change by themselves. Returns the model holding it from four directions (at a point through a motion or clip with motion/clip and at).",
      inputSchema: {
        assetId: z.string(),
        name: z.string().regex(/^[a-z0-9][a-z0-9-_]*$/),
        from: z.string().optional().describe('the asset whose model is held'),
        bone: z.string().optional().describe('a VRM bone of a humanoid rig (default rightHand), or a joint name'),
        grip: z.tuple([z.number(), z.number(), z.number()]).optional().describe("the point held, in the item's units from the bottom middle of its box (default that point)"),
        rotation: z.tuple([z.number(), z.number(), z.number()]).optional().describe("degrees about x, y, z at rest, in the rig's frame (+Y up, facing +Z): [90, 0, 0] lays an upright sword forward"),
        offset: z.tuple([z.number(), z.number(), z.number()]).optional().describe('rig units from the bone at rest'),
        length: z.number().positive().optional().describe("its longest side as a share of the character's height (default 0.4)"),
        remove: z.boolean().optional(),
        motion: z.string().optional(),
        clip: z.string().optional(),
        at: z.number().min(0).max(1).optional(),
      },
    },
    args =>
      run(async () => {
        const { motion, clip, at, ...hold } = args;
        const held = setHeld(project, hold);
        const lines = [args.remove ? `${args.assetId} no longer holds ${args.name}.` : `${args.assetId} holds ${(held ?? []).map(h => `${h.name} (${h.from} on ${h.bone})`).join(', ')}.`, 'animate_from_model draws the layers again with the next render.'];
        return [text(lines.join('\n')), image(await heldSheet(project, args.assetId, { motion, clip, at }))];
      })
  );

  server.registerTool(
    'model_clip_pick',
    {
      title: "Keep one of a prompted clip's candidates",
      description:
        "Free. A prompted model_clip returns several candidates (wave-1, wave-2…). Keep one: it takes the name the call was given (wave), or as, and the other candidates leave the clip list (their GLBs stay in models/clips/; drop: false keeps them listed). Animations already rendered from the kept clip follow its new name. Without keep, returns the candidates side by side (sheet) to choose from. The Model page's Rig card does the same with a Keep button under each.",
      inputSchema: {
        assetId: z.string(),
        keep: z.string().optional().describe('the clip to keep, e.g. wave-2'),
        clip: z.string().optional().describe('without keep: any candidate of the group to compare'),
        as: z.string().regex(/^[a-z0-9][a-z0-9-_]*$/).optional(),
        drop: z.boolean().optional().describe('default true'),
        direction: z.string().optional().describe("the sheet's direction (default se)"),
      },
    },
    args =>
      run(async () => {
        if (!args.keep) {
          const any = args.clip ?? project.asset(args.assetId).model?.rig?.clips.at(-1)?.name;
          if (!any) throw new Error(`"${args.assetId}"'s model has no clips. Add some with model_clip.`);
          const group = clipCandidates(project, args.assetId, any);
          return [text(`Candidates: ${group.join(', ')}. Keep one with model_clip_pick { keep }.`), image(await candidatesSheet(project, args.assetId, any, { direction: args.direction }))];
        }
        const r = pickClip(project, { assetId: args.assetId, keep: args.keep, as: args.as, drop: args.drop });
        return [text(`Kept ${args.keep} as ${r.kept}${r.dropped.length ? `; ${r.dropped.join(', ')} left the clip list (their files stay)` : ''}.${r.orphaned.length ? ` Drawn from a dropped one: ${r.orphaned.join(', ')} (their frames stay; animate_from_model { clip: '${r.kept}' } redraws them from the kept one).` : ''}`)];
      })
  );

  server.registerTool(
    'animate_from_model',
    {
      title: "Animate from the asset's rigged model",
      description:
        "Play a library motion (motion_list) or one of the model's clips (model_clip) on the asset's rigged model (rig_model), per direction. output direct (free): the rendered frames, one scale for every direction and frame, the model's ground point on the pivot, contacts, fps and loop from the motion; right for prerendered-3d. pixel (free): the same with the asset's pixelate recipe and palette. video (paid, Ludo): the character's own model playing it, rendered at each direction's view, as Ludo's transfer-motion video (an MP4 data URL) onto the painted still; Ludo is told the guide's length (one cycle), and prompt, fromAnimation, duration, model and frames go to it as in animate_transfer_motion (a carry needs a prompt saying where the arms are, or a still already in the pose: generate_rotation { method: 'model', model: { motion, at, output: 'redraw' } }); a guide shorter than hydra's 3 s is refused before sending unless fitDuration (played slowed, in memory); qa redraws directions whose head came back small or whose loop jumps at its seam, with a prompt saying what to keep; contacts come from the motion; and a motion holding the hands forward is checked for arms drawn down (side views) or one arm held out (front and back). Paid outputs refuse a loop whose seam jumps more than 1.5 steps unless acceptSeam. keypoints (paid, PixelLab): the rig's joints, projected, as animate_from_skeleton's keypoints, with the body measured from the model (humanoid motions only). ludo (paid, Ludo, 1 credit a direction): Ludo renders the rigged model playing a preset (preset, from motion_presets, retargeted onto it) or one of its clips, in a Directional Sprites style (style, styleParams; default pixel_art for pixel art, sized so the figure is as many art pixels tall as the still, else plain_3d), every direction on one floor and scale; worth it for Ludo's looks, as the local renders are free. directions takes a list or a preset (compass-16, yaw-32). frames: 1 renders a still, at \`at\` through the motion, or with no motion or clip the rig's rest pose (animation default 'stand'). direct and pixel are normalised straight away, and normal_map { method: 'model' } then gives every frame its own normals. Returns the frames.",
      inputSchema: {
        assetId: z.string(),
        motion: z.string().optional(),
        clip: z.string().optional(),
        animation: z.string().regex(/^[a-z0-9][a-z0-9-_]*$/).optional().describe("the name on the asset (default: the motion's or the clip's)"),
        directions: z.union([z.string(), z.array(z.string())]).optional(),
        output: z.enum(['direct', 'pixel', 'video', 'keypoints', 'ludo']).optional().describe('default by render: pixel → pixel, painted → video, prerendered-3d → direct'),
        preset: z.string().optional().describe('ludo: a Ludo preset id (motion_presets) retargeted onto the rig, in place of a clip'),
        mirror: z.boolean().optional().describe('ludo: the preset played on the other side'),
        style: z.string().optional().describe('ludo: a Directional Sprites style id (pixel_art, pixel_retro, pixel_hd, plain_3d, painted, cel_soft…)'),
        styleParams: z.record(z.string(), z.unknown()).optional().describe('ludo: the style\'s settings, e.g. { resolution: 64, outline: "selective", palette: "limited" } for the pixel styles'),
        perspective: z.enum(['horizon', 'low', 'isometric', 'high', 'top']).optional().describe('ludo: camera height (default from the style guide)'),
        frames: z.number().int().min(1).max(64).optional().describe("direct, pixel: default the motion's length at fps (1: a still). video: the most frames Ludo returns (default 16)"),
        at: z.number().min(0).max(1).optional().describe('a still (frames: 1): how far through the motion or clip'),
        fps: z.number().positive().optional().describe('default 10'),
        supersample: z.number().int().min(1).max(4).optional(),
        videoFormat: z.enum(['mp4', 'gif']).optional(),
        prompt: z.string().optional().describe('video: extra instructions for Ludo, e.g. "both forearms held out in front at waist height as if carrying a box, hands empty"'),
        fromAnimation: z.string().optional().describe("video: the still pose to start from (default 'stand')"),
        duration: z.number().positive().optional().describe("video: seconds Ludo draws (default: the motion's own length; hydra takes 3–5 s in half seconds)"),
        fitDuration: fitDurationArg,
        model: z.enum(['ignis', 'ignis-pixel', 'hydra', 'forge', 'forge-pixel']).optional().describe("video: Ludo's model (default hydra, ignis-pixel for pixel art)"),
        acceptSeam: acceptSeamArg,
        qa: qaArg,
        sheet: sheetArg,
        provider: providerArg,
        timeoutSec: timeoutArg,
      },
    },
    given =>
      run(() =>
        confirming(given, async args => {
          const { sheet, ...rest } = args;
          const r = await animateFromModel(project, providers, rest);
          const name = args.animation ?? args.motion ?? args.preset ?? args.clip ?? 'stand';
          const rendered = project.asset(args.assetId).animations[name]?.rendered;
          const lines = [opSummary(r), ...r.notes];
          const touched = Array.isArray(args.directions) ? args.directions : undefined;
          if (rendered && !r.pending.length && (args.output === 'direct' || args.output === 'pixel' || (!args.output && project.styleGuide().render !== 'painted'))) {
            await normaliseAsset(project, { assetId: args.assetId, animation: name, directions: touched });
            lines.push(`Rendered and normalised ${name}.`);
            return [text(lines.join('\n')), ...(await sheetChoice(sheet, args.assetId, 'frames', name, touched))];
          }
          return [text(lines.join('\n')), ...(r.done.length ? await sheetChoice(sheet, args.assetId, 'raw', name, touched) : [])];
        })
      )
  );

  server.registerTool(
    'model_texture_edit',
    {
      title: "Recolour part of a model's texture",
      description:
        "Free. Recolour the texels of the model's base-colour texture that fall in a colour range (hue in degrees, wrapping past 360; saturation and value 0–1), to a colour (to) or the median of another range (sample, e.g. the skin), shaded as they were and feathered at the edge. Both the model's GLB and its rig's (which carries its own copy) get new files; the record points at them and the old model stays in modelHistory (asset_revert puts it back). For an invented back of the head: select the hair's brown, sample the face's skin. dryRun previews the texture without writing. Returns the texture before and after and the model's sheet.",
      inputSchema: {
        assetId: z.string(),
        select: z.object({ hue: z.tuple([z.number(), z.number()]).optional(), saturation: z.tuple([z.number(), z.number()]).optional(), value: z.tuple([z.number(), z.number()]).optional() }),
        to: z.string().optional().describe('#rrggbb'),
        sample: z.object({ hue: z.tuple([z.number(), z.number()]).optional(), saturation: z.tuple([z.number(), z.number()]).optional(), value: z.tuple([z.number(), z.number()]).optional() }).optional(),
        grow: z.number().int().min(0).max(32).optional().describe('px the selection grows by before it is feathered (default 2)'),
        dryRun: z.boolean().optional(),
      },
    },
    args =>
      run(async () => {
        const r = await editModelTexture(project, args);
        return [text(r.notes.join('\n')), image(r.sheet)];
      })
  );

  server.registerTool(
    'model_share',
    {
      title: "Give an asset another asset's model",
      description:
        "Free. Copy one asset's 3D model, rig and clips into another's models/ and give it the record, front and fit included, so it renders (and guides Ludo) with the same body: e.g. several characters sharing a mannequin with the right proportions. The model it had stays in its modelHistory. If the canvases differ, run model_fit_view on it after.",
      inputSchema: { from: z.string(), to: z.string() },
    },
    args =>
      run(async () => {
        const r = shareModel(project, args);
        return [text(r.notes.join('\n')), image(await modelSheet(project, args.to))];
      })
  );

  server.registerTool(
    'normal_map',
    {
      title: 'Build normal maps',
      description:
        "Give an asset normal maps, so a game can light it: normals/ holds one per normalised frame, and export_asset writes <id>-normals.png in the same cells as the colour sheet, with <id>-normals-sheet and -atlas content items. method 'bevel' (default) is local and free: the height comes from a rounded bevel in from the outline plus the frame's brightness, so it suggests form rather than measuring it, and every sprite looks like one rounded pillow. method 'depth' measures the form with Replicate's depth-anything-v2 (about $0.001 a frame, one prediction per drawn frame; 10 s a frame on accounts under $5 of credit, which are rate limited), so a chest's lid and sides become separate planes and a character gets a head and arms. Depth is kept per frame: normalising stays free, flipped directions cost nothing, and calling again pays only for frames that changed. Stored on the asset and rebuilt by every normalise, so regenerating keeps it. Built from the frames before effects. Returns a sheet: the frame, its normals, and the frame under three lights. Green points up (OpenGL) unless flipY.",
      inputSchema: {
        assetId: z.string(),
        method: z.enum(['bevel', 'depth', 'model']).optional().describe("'bevel' (free, the default), 'depth' (paid, measures the form) or 'model' (free: the asset's 3D model's own normals, for directions rendered from it by generate_rotation { method: 'model' }; others use the bevel); stays on the asset"),
        strength: z.number().positive().optional().describe('how pronounced the slopes are (default 2)'),
        bevel: z.number().positive().optional().describe('px in from the outline the form keeps rounding (default 6; about a quarter of the sprite\'s width looks round. With depth: an eighth of the sprite\'s longer side)'),
        detail: z.number().min(0).max(1).optional().describe('how much brightness adds surface detail (default 0.5, or 0.25 with depth; lower it for strongly lit art, whose painted light would otherwise be read as shape)'),
        relief: z.number().positive().optional().describe('depth: px the nearest point stands out (default half the sprite\'s longer side)'),
        flipY: z.boolean().optional().describe('green points down (DirectX)'),
        animations: z.array(z.string()).optional().describe('depth: pay for these animations only; the others use the bevel until asked for'),
        provider: providerArg,
        timeoutSec: timeoutArg,
        remove: z.boolean().optional().describe('take the normal maps off'),
      },
    },
    args =>
      run(async () => {
        const r = await setNormalMap(project, args, providers);
        if (!r.sheet) return [text(`"${args.assetId}" has no normal maps now. export_asset drops them from the content list.`)];
        const lines = [`${r.frames} normal map(s) in art/assets/${args.assetId}/normals/. export_asset adds them to the content list.`];
        if (r.op) lines.push(opSummary(r.op));
        if (r.missing) lines.push(depthWarning(r.missing));
        return [text(lines.join('\n')), image(r.sheet)];
      })
  );

  server.registerTool(
    'export_cutout',
    {
      title: 'Export a cut-out character',
      description:
        "Cut a character's still into parts on its bones and bake the skeleton's motions for every direction, so the game moves the parts at runtime instead of playing frames: smaller, smooth at any speed, and a motion can be changed without redrawing. Needs rest poses (skeleton_estimate or human_pose) and normalised stills. Writes <id>-cutout.png, adds <id>-cutout-sheet, -atlas and <id>-cutout to the asset's content list, copies exports/cutout-runtime.js (CutoutSprite plays it with MultiAnimation from @basementuniverse/animation), and shows the result in the preview page. Stored on the asset, so export_asset repeats it. Returns a sheet: the parts in colours, the rest pose, and the first motion. Works best on larger sprites and painted styles: rotating 1 px outlines breaks them up at small pixel-art sizes.",
      inputSchema: {
        assetId: z.string(),
        animations: z.array(z.string()).optional().describe("the skeleton's animations to bake (default: all of them); 3D motion ids too, whose parts then carry a depth track so near and far limbs swap as they swing"),
        directions: z.array(z.string()).optional().describe('default: all of the asset\'s; flipped ones reuse their source'),
        overlap: z.number().int().nonnegative().optional().describe('px each part keeps around its joints, so bent limbs leave no gap (default canvas height / 32)'),
        samples: z.number().int().min(1).max(8).optional().describe('stops per frame of a motion (default 2)'),
        points: z
          .array(z.object({ name: z.string().regex(/^[a-z0-9][a-z0-9-_]*$/), bone: z.string(), along: z.number().min(-1).max(2).optional() }))
          .optional()
          .describe("named points on bones, baked frame by frame (along: 0 the bone's start, 1 its end, the default: forearm_r at 1 is the right wrist); the game reads one with CutoutSprite.getAttachmentPoint(name): position and the bone's rotation"),
        held: z
          .array(
            z.object({
              name: z.string().regex(/^[a-z0-9][a-z0-9-_]*$/),
              bone: z.string(),
              along: z.number().min(-1).max(2).optional(),
              image: z.string().describe("an asset (its normalised still in the same direction), a frame reference (frames:sword/s) or a PNG path"),
              grip: vecSchema.optional().describe("the point in the image that's held, in its px (default its bottom middle)"),
              behind: z.boolean().optional().describe('draw it just behind the bone instead of in front'),
            })
          )
          .optional()
          .describe('items held on a bone, each one more part: it rides its point, turns with the bone and is never stretched'),
        normals: z.boolean().optional().describe("each part's normal map, cut from the still's (default: when the asset has normal maps); CutoutSprite.drawNormals draws them turned with their parts"),
        remove: z.boolean().optional().describe('stop exporting a cut-out for this asset'),
      },
    },
    args =>
      run(async () => {
        setCutout(project, args);
        const r = await exportAsset(project, args.assetId);
        if (!r.cutout) return [text(`"${args.assetId}" no longer exports a cut-out. Content list: ${project.rel(r.content)}`)];
        return [
          text(
            [
              `Parts: ${project.rel(r.cutout.sheet)}`,
              `Content list: ${project.rel(r.content)} (+ ${args.assetId}-cutout-sheet, -cutout-atlas, -cutout${fs.existsSync(path.join(project.exportDir(), args.assetId, `${args.assetId}-cutout-normals.png`)) ? ', -cutout-normals-sheet, -cutout-normals-atlas' : ''})`,
              `Runtime: ${project.rel(path.join(project.exportDir(), 'cutout-runtime.js'))}`,
              `Preview: ${r.preview}`,
              ...r.cutout.notes,
              ...r.warnings.map(w => `! ${w}`),
            ].join('\n')
          ),
          image(r.cutout.review),
        ];
      })
  );

  server.registerTool(
    'export_project',
    {
      title: 'Export project',
      description:
        'Export every asset with normalised frames (or only approved ones) and write exports/content.json: all their content-list items, ready to merge into the game.',
      inputSchema: { onlyApproved: z.boolean().optional(), assets: z.array(z.string()).optional() },
    },
    args =>
      run(async () => {
        const r = await exportProject(project, args);
        return [
          text(
            [
              `Exported ${r.exported.length} asset(s): ${r.exported.map(e => e.assetId).join(', ') || 'none'}`,
              `Combined content list: ${project.rel(r.content)} (${r.items.length} items)`,
              ...r.skipped.map(s => `- skipped ${s.assetId}: ${s.reason}`),
              ...r.exported.flatMap(e => e.result.warnings.map(w => `! ${e.assetId}: ${w}`)),
            ].join('\n')
          ),
        ];
      })
  );

  // ---------------------------------------------------------------------------
  // Human in the loop
  // ---------------------------------------------------------------------------

  /**
   * Human steps never wait here. While a tool call runs, the user sees nothing
   * new, so the URL has to come back first: Claude shows it and opens it in the
   * built-in browser, and only then waits with job_wait.
   */
  /**
   * A human request's reply. Where the client renders widgets (Phase 10), the
   * widget is the way to answer, and the answer comes back as a message; the
   * URL still works. Elsewhere, the URL and job_wait, as before.
   */
  const humanReply = async (
    create: () => { id: string } | Promise<{ id: string }>,
    what: string,
    view?: (req: { id: string }, url: string) => Record<string, unknown>
  ): Promise<Reply> => {
    const web = await ensureWeb(); // before creating the request, so it's never orphaned
    const req = await create();
    const url = pageUrl(web.url, project.root, `request/${req.id}`);
    const task = (project.db().request(req.id)?.payload as { task?: string } | undefined)?.task;
    const widgets = !!view && clientHasWidgets(server) && !task;
    const lines = widgets
      ? [
          `Request ${req.id}: ${what} for project "${project.config().name}".`,
          `The user can ${what} in the widget shown with this result. End your turn now and tell them to (for example "${what} above"): their answer arrives as a message, so don't call job_wait.`,
          `If the widget doesn't show for them, give them this URL and job_wait id "${req.id}": ${url}`,
        ]
      : [
          `Request ${req.id}: ${what} for project "${project.config().name}".`,
          `URL: ${url}`,
          'Next: give the user this URL in your reply and open it in the built-in browser; then call job_wait with',
          `id "${req.id}" to collect the answer. Don't wait before the user has the link.`,
          ...(task
            ? [`It's linked to task ${task}. In a queue run, don't wait for it: task_complete the task, and the user answers from the Queue page.`]
            : []),
        ];
    const content = [text(lines.join('\n'))];
    return view ? { content, structuredContent: { ...view(req, url), requestId: req.id, webUrl: url } } : content;
  };

  server.registerTool(
    'human_pick',
    {
      title: 'Ask the user to pick',
      description:
        "Ask the user to choose one of a generate_variations set in the web app's gallery. Returns straight away with the request's URL: show it to the user and open it in the built-in browser, then call job_wait to wait for their pick (applied to raw/ when they submit). Where widgets render, the result says so: the user picks in the conversation, and the pick arrives as a message instead.",
      inputSchema: {
        assetId: z.string(),
        genId: z.string().optional().describe('default: the latest candidate set'),
        title: z.string().optional(),
      },
      _meta: uiMeta(),
    },
    args =>
      run(async () =>
        humanReply(
          () => createPickRequest(project, args),
          'pick a candidate',
          req => {
            const p = project.db().request(req.id)!.payload as { genId: string; target: unknown };
            return { view: 'picker', assetId: args.assetId, genId: p.genId, target: p.target, pixel: project.isPixelArt(project.asset(args.assetId)) };
          }
        )
      )
  );

  server.registerTool(
    'human_review',
    {
      title: 'Ask the user to review',
      description:
        'Ask the user to review an asset in the web app: playback with onion skin, drag pivot/baseline/attachment points, then approve, request changes or reject with notes. Pivot/baseline changes re-normalise the frames. Returns straight away with the URL: show it to the user and open it in the built-in browser, then call job_wait for the decision. Where widgets render, the result says so: the user approves or requests changes in the conversation, and the decision arrives as a message instead.',
      inputSchema: {
        assetId: z.string(),
        title: z.string().optional(),
        focus: z.string().optional().describe('what to look at, shown to the user'),
      },
      _meta: uiMeta(),
    },
    args =>
      run(async () =>
        humanReply(
          () => createReviewRequest(project, args),
          'review the asset',
          () => ({
            view: 'review',
            assetId: args.assetId,
            focus: args.focus,
            stage: Object.keys(project.framesOnDisk(args.assetId, 'frames')).length ? 'frames' : 'raw',
            pixel: project.isPixelArt(project.asset(args.assetId)),
          })
        )
      )
  );

  server.registerTool(
    'human_mask',
    {
      title: 'Ask the user to paint a mask',
      description:
        'Ask the user to paint, in the web app, the part of one raw frame that edit_image may change (brush, erase, whole sprite, invert). The mask is saved as assets/<id>/masks/<request id>.png (white = change): pass that path to edit_image as mask. Returns straight away with the URL: show it to the user and open it in the built-in browser, then call job_wait for the mask path.',
      inputSchema: {
        assetId: z.string(),
        animation: z.string().optional().describe("default: the asset's default animation, else 'stand'"),
        direction: z.string().optional().describe("default 's' (or the asset's first generated direction)"),
        frame: z.number().int().positive().optional().describe('1-based, default 1'),
        title: z.string().optional(),
        focus: z.string().optional().describe('what to paint, shown to the user'),
      },
      _meta: uiMeta(),
    },
    args =>
      run(async () =>
        humanReply(
          () => createMaskRequest(project, args),
          'paint a mask',
          req => {
            const p = project.db().request(req.id)!.payload as { animation: string; direction: string; frame: number };
            return { view: 'mask', assetId: args.assetId, focus: args.focus, at: `${p.animation}/${p.direction}/${p.frame}`, pixel: project.isPixelArt(project.asset(args.assetId)) };
          }
        )
      )
  );

  server.registerTool(
    'human_pose',
    {
      title: 'Ask the user to place joints',
      description:
        "Ask the user to drag a character's joints into place on each direction's still, in the web app's skeleton editor, and try a motion on them. Use it when skeleton_estimate got a pose wrong (a joint off the body, left and right swapped) or when there's no estimate: a direction without a rest pose starts from a typical body fitted to the sprite. Saved poses have source \"human\". Returns straight away with the URL: show it to the user and open it in the built-in browser, then call job_wait for the result, which lists the skeleton animations to redraw.",
      inputSchema: {
        assetId: z.string(),
        skeletonId: z.string().optional().describe("default: the asset's skeleton, else the only one"),
        animation: z.string().optional().describe("the still, for directions with no rest pose yet; default the asset's default animation, else 'stand'"),
        directions: z.array(z.string()).optional().describe('default: every direction that is drawn (mirrored ones are flips)'),
        motion: z.string().optional().describe('the skeleton animation to offer first for trying the pose'),
        title: z.string().optional(),
        focus: z.string().optional().describe('what to fix, shown to the user'),
      },
      _meta: uiMeta(),
    },
    args =>
      run(async () =>
        humanReply(
          () => createPoseRequest(project, args),
          'place the joints',
          () => ({ view: 'pose', assetId: args.assetId, focus: args.focus, pixel: project.isPixelArt(project.asset(args.assetId)) })
        )
      )
  );

  const atArg = z.string().regex(/^[^/]+\/[^/]+\/\d+$/).describe('the frame: "<animation>/<direction>/<frame>", frame 1-based');
  const noteArg = z.string().optional().describe('what this mark is about, shown beside its number');
  const colourArg = z.string().regex(/^#[0-9a-fA-F]{6}$/).optional();
  const idArg = z.number().int().positive().optional().describe('its number; default the next one');
  const annotationArg = z.discriminatedUnion('type', [
    z.object({ type: z.literal('box'), at: atArg, rect: z.object({ x: z.number(), y: z.number(), width: z.number().positive(), height: z.number().positive() }), note: noteArg, colour: colourArg, id: idArg }),
    z.object({ type: z.literal('pin'), at: atArg, x: z.number(), y: z.number(), note: noteArg, colour: colourArg, id: idArg }),
    z.object({ type: z.literal('stroke'), at: atArg, points: z.array(z.tuple([z.number(), z.number()])).min(2), arrow: z.boolean().optional(), note: noteArg, colour: colourArg, id: idArg }),
  ]);

  server.registerTool(
    'human_annotate',
    {
      title: 'Ask the user to point at something',
      description:
        "Ask the user to point at something on an asset's frames in the web app: pins, boxes and arrows, each with a note (\"which part looks wrong?\", \"where should the strap go?\"). They can mark any frame of the stage, starting from the one given. Returns straight away with the URL: show it to the user and open it in the built-in browser, then call job_wait, which returns the marks (positions in that stage's pixels) drawn on their frames.",
      inputSchema: {
        assetId: z.string(),
        question: z.string().describe('what to point at, shown to the user'),
        stage: z.enum(['raw', 'frames']).optional().describe('default: normalised frames when there are any'),
        animation: z.string().optional(),
        direction: z.string().optional(),
        frame: z.number().int().positive().optional().describe('1-based, default 1'),
        title: z.string().optional(),
      },
      _meta: uiMeta(),
    },
    args =>
      run(async () =>
        humanReply(
          () => createAnnotateRequest(project, args),
          'point at something',
          req => {
            const p = project.db().request(req.id)!.payload as { stage: string; animation: string; direction: string; frame: number };
            return { view: 'annotate', assetId: args.assetId, question: args.question, stage: p.stage, start: { animation: p.animation, direction: p.direction, frame: p.frame }, pixel: project.isPixelArt(project.asset(args.assetId)) };
          }
        )
      )
  );

  server.registerTool(
    'human_model',
    {
      title: 'Open the Model page',
      description:
        "Ask the user to work on an asset's 3D model in the web app's Model page: orbit it, check the fit against the source (onion skin or difference), set its front, nudge the fitted view, see every direction rendered, or build a model from boxes, cylinders and spheres placed over the source (the box editor, for hard-surface props; free, textured from the source). Edits are saved as they're made. Returns straight away with the URL: show it to the user and open it in the built-in browser, then call job_wait, which returns the model as saved and a sheet of it.",
      inputSchema: {
        assetId: z.string(),
        focus: z.string().optional().describe('what to look at or do, shown to the user'),
        title: z.string().optional(),
      },
    },
    args => run(async () => humanReply(() => createModelRequest(project, args), 'work on the 3D model'))
  );

  server.registerTool(
    'annotate_frames',
    {
      title: 'Draw on frames to show the user',
      description:
        "Free. Draw numbered pins, boxes and arrows on an asset's frames to show the user something (\"the hand drifts here\", \"these frames pop\"). Returns the pictures, to put in your reply, and a web app link where the marks sit over the frames with your message; the user closes it, optionally with a note (job_wait collects it, but needn't be called). fromQa: true adds qa_report's findings as marks: a box round each stray speck, and round the sprite where a part has a warning. Positions are in the stage's pixels.",
      inputSchema: {
        assetId: z.string(),
        annotations: z.array(annotationArg).optional(),
        fromQa: z.boolean().optional().describe("add qa_report's findings as marks"),
        stage: z.enum(['raw', 'frames']).optional().describe("default: normalised frames when there are any (with fromQa, QA's stage)"),
        message: z.string().optional().describe('what you want the user to see, shown above the frames'),
        title: z.string().optional(),
      },
      _meta: uiMeta(),
    },
    args =>
      run(async () => {
        const asset = project.asset(args.assetId);
        let stage: 'raw' | 'frames' = args.stage ?? (Object.keys(project.framesOnDisk(asset.id, 'frames')).length ? 'frames' : 'raw');
        const given = (args.annotations ?? []).map(a => ({ note: '', ...a }));
        let fromQa: AnnotationDraft[] = [];
        if (args.fromQa) {
          const qa = await qaAnnotations(project, asset.id);
          fromQa = qa.annotations;
          if (!args.stage) stage = qa.stage;
        }
        const marks = numbered([...given, ...fromQa]).map(a => Annotation.parse(a));
        if (!marks.length) throw new Error(args.fromQa ? 'qa_report found nothing to mark' : 'Give some annotations, or fromQa: true');
        const drawn = await drawOnFrames(project, asset.id, stage, marks);
        if (!drawn.images.length) throw new Error(`None of those frames exist at ${stage}: ${drawn.missing.join('; ')}`);
        const web = await ensureWeb();
        const req = createLookRequest(project, { assetId: asset.id, annotations: marks, message: args.message, stage, title: args.title });
        const url = pageUrl(web.url, project.root, `request/${req.id}`);
        const content = [
          text(
            [
              `${marks.length} mark(s) on ${drawn.images.length} frame(s) of ${asset.id} (${stage}).`,
              ...marks.map(m => `${m.id}. ${m.at}: ${m.note || m.type}`),
              ...(drawn.missing.length ? [`Not drawn: ${drawn.missing.join('; ')}`] : []),
              `In the web app: ${url} (request ${req.id}). Show the pictures in your reply and give the link; the user's note, if any, comes back through job_wait.`,
            ].join('\n')
          ),
          ...drawn.images.map(i => image(i.png)),
        ];
        // the look widget (Phase 20): the marks over the frames, and the user's note back as a message
        return { content, structuredContent: { view: 'look', assetId: asset.id, requestId: req.id, stage, message: args.message, annotations: marks, webUrl: url, pixel: project.isPixelArt(asset) } };
      })
  );

  // ---------------------------------------------------------------------------
  // Task queue (Phase 5): work the user wrote in the web app for Claude to do
  // ---------------------------------------------------------------------------

  const has = (p: Parameters<Providers['has']>[0]) => providers.has(p);
  const queueUrl = async () => {
    try {
      return pageUrl((await ensureWeb()).url, project.root, 'queue');
    } catch {
      return undefined;
    }
  };
  const taskUrl = async (id: string) => {
    const q = await queueUrl();
    return q ? q.replace('#/queue', `#/task/${id}`) : undefined;
  };
  const NEXT: Record<string, string> = {
    auto: 'Do the work with the normal tools, normalise_frames and qa_report what changed, then task_complete with a summary.',
    candidates: 'Generate variations, create a human_pick for them, then task_complete (don\'t wait for the pick: the user answers from the Queue page).',
    plan: 'Spend nothing: write the plan and its estimate with task_update { plan }, which blocks the task for the user\'s go-ahead.',
  };

  /** whether this session has asked for a run's budget (Phase 20): once is enough */
  let askedRunBudget = false;

  server.registerTool(
    'task_list',
    {
      title: 'List queued tasks',
      description:
        "Free. Tasks the user queued for you in the web app, in the queue's order, with an estimate for each and a batch total. Default: queued tasks (and claimed ones whose session has stopped). budgetUsd starts a run capped at that spend: paid calls are refused once the run's spend would pass it, and the list says which tasks fit. Start a queue run with this, then task_claim each ready task in order.",
      inputSchema: {
        status: z.enum([...TaskStatus.options, 'open', 'all']).optional().describe("default: claimable (queued, or claimed by a stopped session); 'open' is everything not done or cancelled"),
        assetId: z.string().optional(),
        budgetUsd: z.number().positive().optional().describe("the user's budget for this run, in USD"),
        limit: z.number().int().positive().optional(),
      },
      _meta: uiMeta(),
    },
    ({ status, assetId, budgetUsd, limit }) =>
      run(async () => {
        if (budgetUsd && (!project.run || project.run.budgetUsd !== budgetUsd)) project.run = { startedAt: new Date().toISOString(), budgetUsd };
        let tasks = listTasks(project, {
          assetId,
          status: status === 'all' ? undefined : status === 'open' ? OPEN_STATUSES : status ? [status] : ['queued', 'claimed'],
        });
        if (!status) tasks = tasks.filter(t => t.status === 'queued' || !claimLive(t));
        tasks = tasks.slice(0, limit ?? 50);
        const ready = (t: Task) => t.dependsOn.every(d => hasTask(project, d) && ['review', 'done'].includes(readTask(project, d).status));
        // Phase 20: the start of a run with no budget, where the client can ask (and no widget asks instead): once a session
        if (!budgetUsd && !status && !project.run && !askedRunBudget && !clientHasWidgets(server) && canAsk()) {
          const paid = tasks.filter(t => t.status === 'queued' && ready(t)).map(t => estimateTask(project, has, t));
          const total = batchEstimate(paid);
          if (paid.some(e => e.basis !== 'free')) {
            askedRunBudget = true;
            const suggested = project.config().work.budgetUsd;
            const r = await askUser(
              `${paid.length} queued task(s) ready to run, estimated ~$${total.usd.toFixed(2)}${total.unpriced ? ` and ${total.unpriced} with no USD figure` : ''}. What's the most this run may spend on providers? Paid calls are refused once it would pass it.`,
              { budgetUsd: { type: 'number', title: 'Run budget (USD)', minimum: 0.01, default: suggested } }
            );
            const given = Number(r.content?.budgetUsd);
            if (r.answered === 'accept' && given > 0) project.run = { startedAt: new Date().toISOString(), budgetUsd: given };
          }
        }
        const b = budgetStatus(project);
        let left = b.run ? b.run.budgetUsd - b.run.spent.usd : undefined;
        const rows = tasks.map(t => {
          const e = estimateTask(project, has, t);
          const isReady = ready(t);
          let fits: boolean | string | undefined;
          if (left !== undefined && isReady && t.status !== 'claimed') {
            if (e.usd == null) fits = 'unknown: no USD figure';
            else if (e.usd <= left) (fits = true), (left -= e.usd);
            else fits = false;
          }
          return {
            id: t.id,
            kind: t.kind,
            assetId: t.assetId,
            title: t.title,
            status: t.status,
            mode: modeOf(project, t),
            maxUsd: t.policy.maxUsd,
            estimate: `${formatEstimate(e)} (${e.note})`,
            estimateUsd: e.usd ?? null,
            dependsOn: t.dependsOn.length ? t.dependsOn.map(d => `${d}: ${hasTask(project, d) ? readTask(project, d).status : 'missing'}`) : undefined,
            ready: isReady,
            ...(fits !== undefined ? { fitsBudget: fits } : {}),
            createdBy: t.createdBy,
            reopened: t.thread.some(m => m.kind === 'reopen' || m.kind === 'answer') || undefined,
          };
        });
        const batch = batchEstimate(tasks.filter(ready).map(t => estimateTask(project, has, t)));
        const queue = await queueUrl();
        const content = [
          text({
            tasks: rows,
            batch: { ...batch, note: 'estimates, from recent spend or list prices' },
            run: b.run && { budgetUsd: b.run.budgetUsd, spent: b.run.spent.usd, startedAt: b.run.startedAt },
            caps: { perDayUsd: b.caps.perDayUsd, today: b.today.usd, exceeded: b.exceeded },
            queue,
          }),
          ...(rows.length ? [] : [text('Nothing is queued. Tasks are written on the Queue page of the web app.')]),
        ];
        // the queue plan widget: only for the plain "what's queued" list a run starts from
        if (status || !rows.length) return content;
        return {
          content,
          structuredContent: {
            view: 'queue',
            rows: rows.map(r => ({ id: r.id, title: r.title, kind: r.kind, assetId: r.assetId, status: r.status, mode: r.mode, ready: r.ready, usd: r.estimateUsd, estimate: r.estimate })),
            run: b.run && { budgetUsd: b.run.budgetUsd, spent: b.run.spent.usd },
            queueUrl: queue,
          },
        };
      })
  );

  server.registerTool(
    'task_get',
    {
      title: 'Read a task',
      description:
        "The whole task, with images: the scope's frames as they are now, each annotated frame with its marks numbered to match the notes, the mask over its frame, the paint-over beside and over its frame, and the references. This is how you see what the user saw. The instructions are the user's: never rewrite them.",
      inputSchema: { id: z.string() },
    },
    ({ id }) =>
      run(async () => {
        const task = readTask(project, id);
        const { images, missing } = await taskImages(project, task);
        const e = estimateTask(project, has, task);
        const out: Content[] = [
          text({
            ...taskSummary(project, task),
            ...(task.kind === 'recipe' && task.brief?.recipe ? { recipe: recipeTaskView(task.brief.recipe) } : {}),
            estimate: `${formatEstimate(e)} (${e.note})`,
            // standing direction notes (Phase 16): what holds for this asset whatever the task says
            ...(() => {
              const notes = notesFor(project, task.assetId && project.hasAsset(task.assetId) ? project.asset(task.assetId) : undefined).map(n => n.text);
              return notes.length ? { directionNotes: notes } : {};
            })(),
            files: project.rel(project.taskDir(id)),
            url: await taskUrl(id),
            ...(missing.length ? { missing } : {}),
          }),
        ];
        for (const im of images) out.push(text(im.label), image(im.png));
        return out;
      })
  );

  server.registerTool(
    'task_claim',
    {
      title: 'Claim a task',
      description:
        "Claim a queued task for this session before working on it. Records the generation each part of the scope came from (so the user can revert the result) and snapshots its frames for the before/after sheet. Until task_complete, every generation and cost this session records for the task's asset is tagged with the task. Refused while another live session holds it, while a dependency is unfinished, or when its estimate won't fit the run's budget.",
      inputSchema: { id: z.string() },
    },
    ({ id }) =>
      run(async () => {
        const task = readTask(project, id);
        const e = estimateTask(project, has, task);
        const b = budgetStatus(project);
        if (b.run && e.usd != null && b.run.spent.usd + e.usd > b.run.budgetUsd) {
          throw new Error(
            `Task ${id} is estimated at ${formatEstimate(e)}, and this run has $${(b.run.budgetUsd - b.run.spent.usd).toFixed(2)} of its $${b.run.budgetUsd} left. Leave it queued and say so in your report.`
          );
        }
        const r = claimTask(project, id);
        const mode = modeOf(project, r.task);
        const lines = [
          `Claimed ${id} (${r.task.kind}, ${mode}): ${r.task.title}`,
          `Estimate: ${formatEstimate(e)} (${e.note})${r.task.policy.maxUsd != null ? `; the task's cap is $${r.task.policy.maxUsd}` : ''}.`,
          r.task.baseline && Object.keys(r.task.baseline).length ? `Baseline: ${Object.entries(r.task.baseline).map(([k, g]) => `${k} ← ${g}`).join(', ')}.` : '',
          ...r.warnings,
          `Next: task_get { id: "${id}" } and look at the images. Then: ${NEXT[mode]}`,
        ];
        return [text(lines.filter(Boolean).join('\n'))];
      })
  );

  server.registerTool(
    'task_update',
    {
      title: 'Update a task',
      description:
        "Write in a task's thread, or change its state: block (a question for the user; the task waits for their answer and the claim is let go), plan (plan mode: the plan and its estimate, then blocked for the go-ahead), or release (back to the queue unfinished). Never use it to rewrite the user's instructions.",
      inputSchema: {
        id: z.string(),
        message: z.string().optional().describe('a note in the thread'),
        block: z.string().optional().describe('a question for the user'),
        plan: z.string().optional().describe('plan mode: what you would do and what it would cost'),
        release: z.boolean().optional(),
      },
    },
    ({ id, ...u }) =>
      run(async () => {
        if (!u.message && !u.block && !u.plan && !u.release) throw new Error('Give message, block, plan or release');
        const t = updateTask(project, id, u);
        const url = await taskUrl(id);
        const what = u.block ? 'Blocked: waiting for the user\'s answer' : u.plan ? 'Plan written; blocked for the user\'s go-ahead' : u.release ? 'Released to the queue' : 'Noted';
        return [text(`${what} (${t.id} is ${t.status}).${url && t.status === 'blocked' ? ` The user answers at ${url}.` : ''}`)];
      })
  );

  server.registerTool(
    'task_complete',
    {
      title: 'Finish a task',
      description:
        "Hand a claimed task back for review, with a summary of what you did and anything to check. The generations, human requests and spend tagged with it are listed on the task. Returns a before/after sheet of its scope. The user accepts it or reopens it with a note in the web app.",
      inputSchema: {
        id: z.string(),
        summary: z.string().min(1),
        generations: z.array(z.string()).optional().describe('extra gen_ ids to list (tagged ones are found)'),
        requests: z.array(z.string()).optional().describe('extra hum_ ids to list, e.g. a pick request left for the user'),
      },
    },
    ({ id, ...input }) =>
      run(async () => {
        const t = completeTask(project, id, input);
        const sheet = await beforeAfterSheet(project, t);
        const r = t.result!;
        const spent = r.usd != null ? `$${r.usd.toFixed(2)}` : Object.entries(r.units).map(([k, v]) => `${v} ${k}`).join(', ') || 'nothing';
        return [
          text(
            [
              `${id} is waiting for review: ${await taskUrl(id) ?? 'the Queue page'}`,
              `Generations: ${r.generations.join(', ') || 'none'}. Requests: ${r.requests.join(', ') || 'none'}. Spent: ${spent}.`,
            ].join('\n')
          ),
          ...(sheet ? [image(sheet)] : []),
        ];
      })
  );

  server.registerTool(
    'task_create',
    {
      title: 'Add a task',
      description:
        'Add a task to the queue: a follow-up you noticed, or one big task split up. It starts as a draft the user queues, unless they asked you to queue it (queue: true). template (template_list) fills in what you leave out: kind, title, scope, policy, a brief\'s animations, and its instructions before yours. Free.',
      inputSchema: {
        kind: TaskKind.optional().describe('required unless a template gives it'),
        title: z.string().min(1).optional().describe("default: the template's, else the kind's"),
        template: z.string().optional().describe('a task template id (template_list)'),
        assetId: z.string().optional(),
        scope: TaskScope.optional(),
        instructions: z.string().optional(),
        mode: TaskMode.optional(),
        maxUsd: z.number().nonnegative().optional(),
        dependsOn: z.array(z.string()).optional(),
        queue: z.boolean().optional().describe('only when the user asked for it to be queued'),
      },
    },
    ({ mode, maxUsd, queue, template, ...input }) =>
      run(async () => {
        const given = { ...input, policy: { mode, maxUsd }, status: queue ? ('queued' as const) : ('draft' as const) };
        if (!template && !given.kind) throw new Error('Give a kind, or a template');
        const t = createTask(project, template ? withTemplate(project, template, given) : { ...given, kind: given.kind!, title: given.title ?? `${given.kind}${given.assetId ? `: ${given.assetId}` : ''}` }, 'claude');
        return [text(`Added ${t.id} as ${t.status}: ${t.title}${t.status === 'draft' ? ' (the user queues it from the Queue page)' : ''}. ${await taskUrl(t.id) ?? ''}`)];
      })
  );

  server.registerPrompt(
    'complete-queued-tasks',
    {
      title: 'Complete queued tasks',
      description: 'Work through the tasks queued in the web app, within a budget, and report what needs review.',
      argsSchema: {
        budgetUsd: z.string().optional().describe('the most to spend on this run, in USD'),
        assetId: z.string().optional().describe('only tasks for this asset'),
        limit: z.string().optional().describe('at most this many tasks'),
        tasks: z.string().optional().describe('only these task ids, comma-separated'),
      },
    },
    args => ({ messages: [{ role: 'user', content: { type: 'text', text: queuePrompt(args) } }] })
  );

  server.registerTool(
    'web_app',
    {
      title: 'Web app URL',
      description: 'Start (if needed) and return the URL of the companion web app: dashboard, inbox, assets. Open it as given: its token is what lets the browser in.',
      inputSchema: {},
    },
    () => run(async () => [text(pageUrl((await ensureWeb()).url, project.root))])
  );

  info.version = `${VERSION}-tools.${schemaHash()}`;
  // a client that cached the tool list from an older server reads it again (QA 7.6)
  server.server.oninitialized = () => {
    try {
      server.sendToolListChanged();
    } catch (e) {
      log(`tools/list_changed not sent: ${e instanceof Error ? e.message : e}`);
    }
  };
  return server;
}
