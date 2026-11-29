import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { getUiCapability, registerAppResource, registerAppTool, RESOURCE_MIME_TYPE } from '@modelcontextprotocol/ext-apps/server';
import { z } from 'zod';
import { ATELIER_ROOT } from '../core/env.js';
import type { Project } from '../core/project.js';
import { listCandidates } from '../core/generate.js';
import { cancelRequest, poseMotions, posePreview, submitRequest, type PoseStart } from '../core/human.js';
import { extractObjects, type ExtractOptions } from '../core/layers.js';
import { hasTask, listTasks, readTask, reorderTasks } from '../core/tasks.js';
import { previewBundle } from '../export/preview.js';
import { fileResolver, inlineScript, linkModules } from './bundle.js';

/**
 * MCP Apps (SPEC §12, Phase 10): one widget document, `ui://atelier/widget-<hash>.html`,
 * named by the tools that have a view, and the app-only `ui_*` tools it calls.
 * Every tool keeps its text and image results; the widget is an addition for
 * hosts that render it.
 */

const UI_DIR = path.join(ATELIER_ROOT, 'web', 'ui');

const LIBRARIES: Record<string, string> = {
  preact: fileURLToPath(import.meta.resolve('preact')),
  'preact/hooks': fileURLToPath(import.meta.resolve('preact/hooks')),
  htm: fileURLToPath(import.meta.resolve('htm')),
  '@modelcontextprotocol/ext-apps': fileURLToPath(import.meta.resolve('@modelcontextprotocol/ext-apps/app-with-deps')),
};

/** The widget as one self-contained document: the web/ui modules and their libraries linked into one script */
export const buildWidgetHtml = (): string => buildDocument('widget.js');

/** The web app's export preview, for a sandboxed frame: it has no origin, so it couldn't load modules itself */
export const buildExportFrame = (): string => buildDocument('export-frame.js');

function buildDocument(entry: string): string {
  const { load, resolve } = fileResolver(LIBRARIES);
  const script = linkModules(path.join(UI_DIR, entry), load, resolve);
  const css = ['widget.css', 'ui.css'].map(f => fs.readFileSync(path.join(UI_DIR, f), 'utf8')).join('\n');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Atelier</title>
<style>${css.replace(/<\/style/gi, '<\\/style')}</style>
</head>
<body>
<div id="app"></div>
<script type="module">${inlineScript(script)}</script>
</body>
</html>
`;
}

let cached: { html: string; uri: string; stamp: string } | undefined;

/** When the widget's own files last changed (the libraries only change with an install) */
const stamp = () =>
  fs
    .readdirSync(UI_DIR)
    .map(f => fs.statSync(path.join(UI_DIR, f)).mtimeMs)
    .join(',');

/**
 * The document and its URI. The URI carries a hash of the content, since hosts
 * may cache a ui:// resource until they restart. Tools name the URI when they
 * register, so it's fixed for the process; an edit to web/ui while it runs
 * (development) rebuilds the document under the same URI.
 */
export function widget(): { html: string; uri: string } {
  const now = stamp();
  if (!cached || cached.stamp !== now) {
    const html = buildWidgetHtml();
    const uri = cached?.uri ?? `ui://atelier/widget-${crypto.createHash('sha256').update(html).digest('hex').slice(0, 12)}.html`;
    cached = { html, uri, stamp: now };
  }
  return cached;
}

/** `_meta` for a tool with a view */
export function uiMeta(): Record<string, unknown> {
  const { uri } = widget();
  return { ui: { resourceUri: uri }, 'ui/resourceUri': uri };
}

/** Whether the connected client said it renders MCP Apps (it declares the extension on initialize) */
export function clientHasWidgets(server: McpServer): boolean {
  const caps = server.server.getClientCapabilities() as Parameters<typeof getUiCapability>[0];
  return !!getUiCapability(caps)?.mimeTypes?.includes(RESOURCE_MIME_TYPE);
}

const dataUrl = (file: string) => `data:image/png;base64,${fs.readFileSync(file).toString('base64')}`;

/** A widget payload's frames per ui_frames call: kept under this many bytes of PNG */
const CHUNK_BYTES = 2_500_000;

/** How the widget tells whether an asset changed after the result it shows */
export const assetVersion = (project: Project, id: string) => `${project.asset(id).history.length}`;

/** The words that start a queue run (the same as web/ui/common.js runPrompt) */
function runPrompt(ids: string[], budget?: number): string {
  const which = ids.length ? `the queued tasks ${ids.join(', ')}` : 'the queued tasks';
  return `Using Atelier, complete ${which}${budget ? ` within a budget of $${budget}` : ''}.`;
}

type Structured = Record<string, unknown>;
const ok = (structured: Structured, summary: string): CallToolResult => ({ content: [{ type: 'text', text: summary }], structuredContent: structured });

async function guard(fn: () => Promise<CallToolResult> | CallToolResult): Promise<CallToolResult> {
  try {
    return await fn();
  } catch (e) {
    return { content: [{ type: 'text', text: `Error: ${e instanceof Error ? e.message : String(e)}` }], isError: true };
  }
}

/** The widget resource and the tools only the widget calls (hidden from the model) */
export function registerApps(server: McpServer, project: Project): void {
  const { uri } = widget();
  registerAppResource(server, 'Atelier', uri, { description: "Atelier's views: frames, candidates, reviews, masks, poses, marks on frames, the queue, spend and the export preview" }, async () => ({
    contents: [
      {
        uri,
        mimeType: RESOURCE_MIME_TYPE,
        text: widget().html,
        // the export preview falls back to unpkg for packages it can't find locally
        _meta: { ui: { csp: { resourceDomains: ['https://unpkg.com'] }, prefersBorder: true } },
      },
    ],
  }));

  const appOnly = { ui: { resourceUri: uri, visibility: ['app'] } };

  registerAppTool(
    server,
    'ui_frames',
    {
      title: 'Frames for a widget',
      description: "Widget only. An asset's frames as data URLs, in chunks: call again with `next` as offset until it's null.",
      inputSchema: {
        assetId: z.string(),
        stage: z.enum(['raw', 'frames']).optional(),
        animation: z.string().optional(),
        direction: z.string().optional(),
        offset: z.number().int().nonnegative().optional(),
      },
      _meta: appOnly,
    },
    args =>
      guard(() => {
        const asset = project.asset(args.assetId);
        let stage = args.stage ?? 'frames';
        let onDisk = project.framesOnDisk(asset.id, stage);
        if (!args.stage && !Object.keys(onDisk).length) {
          stage = 'raw';
          onDisk = project.framesOnDisk(asset.id, 'raw');
        }
        const all: { animation: string; direction: string; index: number; file: string }[] = [];
        const order = [...Object.keys(asset.animations), ...Object.keys(onDisk).filter(a => !(a in asset.animations))];
        for (const animation of order) {
          if (args.animation && animation !== args.animation) continue;
          const dirs = onDisk[animation] ?? {};
          const dirOrder = [...asset.directions, ...Object.keys(dirs).filter(d => !asset.directions.includes(d))];
          for (const direction of dirOrder) {
            if (args.direction && direction !== args.direction) continue;
            (dirs[direction] ?? []).forEach((file, index) => all.push({ animation, direction, index, file }));
          }
        }
        const start = args.offset ?? 0;
        const frames = [];
        let bytes = 0;
        let i = start;
        for (; i < all.length; i++) {
          const size = fs.statSync(all[i].file).size;
          if (frames.length && bytes + size > CHUNK_BYTES) break;
          bytes += size;
          frames.push({ animation: all[i].animation, direction: all[i].direction, index: all[i].index, url: dataUrl(all[i].file) });
        }
        const meta = {
          id: asset.id,
          stage,
          canvas: asset.canvas,
          pivot: asset.pivot,
          baselineY: asset.baselineY,
          directions: asset.directions,
          mirror: asset.mirror,
          animations: Object.fromEntries(Object.entries(asset.animations).map(([n, a]) => [n, { fps: a.fps, mode: a.mode, contacts: a.contacts, frames: a.frames }])),
          pixel: project.isPixelArt(asset),
          workingScale: project.styleGuide().resolution.workingScale,
        };
        return ok({ meta, frames, total: all.length, next: i < all.length ? i : null }, `${frames.length} of ${all.length} frame(s) from ${start}`);
      })
  );

  registerAppTool(
    server,
    'ui_candidates',
    {
      title: 'Candidates for a widget',
      description: 'Widget only. A candidate set as data URLs.',
      inputSchema: { assetId: z.string(), genId: z.string().optional() },
      _meta: appOnly,
    },
    ({ assetId, genId }) =>
      guard(() => {
        const sets = listCandidates(project, assetId);
        const set = genId ? sets.find(s => s.genId === genId) : sets.at(-1);
        if (!set) throw new Error(genId ? `No candidate set ${genId} on "${assetId}"` : `"${assetId}" has no candidates`);
        return ok({ genId: set.genId, target: set.target, images: set.files.map(dataUrl), pixel: project.isPixelArt(project.asset(assetId)) }, `${set.files.length} candidate(s)`);
      })
  );

  registerAppTool(
    server,
    'ui_state',
    {
      title: 'Is a widget current?',
      description: 'Widget only. Whether what a widget shows has been superseded: a request answered elsewhere, a candidate set gone, an asset changed, tasks no longer queued.',
      inputSchema: {
        requestId: z.string().optional(),
        assetId: z.string().optional(),
        genId: z.string().optional(),
        taskIds: z.array(z.string()).optional(),
      },
      _meta: appOnly,
    },
    args =>
      guard(() => {
        const out: Structured = {};
        let superseded: string | undefined;
        if (args.requestId) {
          const req = project.db().request(args.requestId);
          if (!req) superseded = `Request ${args.requestId} no longer exists.`;
          else {
            out.request = { id: req.id, kind: req.kind, status: req.status };
            if (req.status !== 'pending') superseded = req.status === 'done' ? 'Already answered.' : 'This request was cancelled.';
            if (req.kind === 'pick' && typeof req.result?.index === 'number') out.picked = req.result.index;
          }
        }
        if (args.assetId) {
          if (!project.hasAsset(args.assetId)) superseded ??= `The asset "${args.assetId}" no longer exists.`;
          else {
            const a = project.asset(args.assetId);
            out.asset = { id: a.id, status: a.status, version: assetVersion(project, a.id) };
            if (args.genId && !listCandidates(project, a.id).some(s => s.genId === args.genId)) superseded ??= `The candidate set ${args.genId} is gone.`;
          }
        }
        if (args.taskIds) out.tasks = Object.fromEntries(args.taskIds.map(id => [id, hasTask(project, id) ? readTask(project, id).status : 'missing']));
        if (superseded) out.superseded = superseded;
        return ok(out, superseded ?? 'current');
      })
  );

  registerAppTool(
    server,
    'ui_request_submit',
    {
      title: 'Answer a request from a widget',
      description: "Widget only. Answer a human request (pick, review) as the web app's submit does, or cancel it.",
      inputSchema: { id: z.string(), result: z.record(z.string(), z.unknown()).optional(), cancel: z.boolean().optional() },
      _meta: appOnly,
    },
    ({ id, result, cancel }) =>
      guard(async () => {
        if (cancel) {
          if (!cancelRequest(project, id)) throw new Error(`${id} was not pending`);
          return ok({ request: project.db().request(id) }, `Cancelled ${id}`);
        }
        // the conversation the widget sits in is the one waiting: Request changes goes to it, not to the queue
        project.db().watchRequest(id, new Date(Date.now() + 10_000).toISOString());
        const req = await submitRequest(project, id, result ?? {});
        return ok({ request: { id: req.id, kind: req.kind, status: req.status }, result: req.result }, `${id} ${req.status}`);
      })
  );

  registerAppTool(
    server,
    'ui_request',
    {
      title: 'A human request for a widget',
      description:
        "Widget only. A human request (mask, pose, annotate, look) with what its editor shows as data URLs: the frame to paint on and any saved mask, or each direction's still and the motions to try.",
      inputSchema: { id: z.string() },
      _meta: appOnly,
    },
    ({ id }) =>
      guard(() => {
        const req = project.db().request(id);
        if (!req) throw new Error(`No request ${id}`);
        const at = (rel: string) => dataUrl(path.join(project.root, rel));
        const out: Structured = { id: req.id, kind: req.kind, status: req.status, assetId: req.assetId, title: req.title, payload: req.payload, result: req.result };
        if (req.kind === 'mask') {
          out.image = at(String(req.payload.image));
          if (typeof req.result?.mask === 'string') out.mask = at(req.result.mask);
        } else if (req.kind === 'pose') {
          const poses = req.payload.poses as Record<string, PoseStart>;
          out.stills = Object.fromEntries(Object.entries(poses).map(([d, p]) => [d, at(p.image)]));
          out.motions = poseMotions(project, project.skeleton(String(req.payload.skeleton)));
        }
        return ok(out, `${req.kind} request ${req.id}: ${req.status}`);
      })
  );

  registerAppTool(
    server,
    'ui_pose_preview',
    {
      title: 'Play a motion on unsaved joints',
      description: "Widget only. A pose request's skeleton editor: a motion played on the joints as they are now, before they're saved.",
      inputSchema: { id: z.string(), direction: z.string(), joints: z.record(z.string(), z.object({ x: z.number(), y: z.number() })), motion: z.string(), draft: z.unknown().optional() },
      _meta: appOnly,
    },
    ({ id, ...body }) =>
      guard(() => {
        const req = project.db().request(id);
        if (!req || req.kind !== 'pose') throw new Error(`No pose request ${id}`);
        const r = posePreview(project, req, body);
        return ok(r as unknown as Structured, `${r.frames.length} frame(s) at ${Math.round(r.fps * 10) / 10} fps`);
      })
  );

  registerAppTool(
    server,
    'ui_tasks_select',
    {
      title: 'Choose tasks for a run',
      description: 'Widget only. Put the chosen queued tasks first, in this order, and return the words that start the run.',
      inputSchema: { ids: z.array(z.string()).min(1), budgetUsd: z.number().positive().optional() },
      _meta: appOnly,
    },
    ({ ids, budgetUsd }) =>
      guard(() => {
        for (const id of ids) {
          if (!hasTask(project, id)) throw new Error(`No task ${id}`);
          const t = readTask(project, id);
          if (t.status !== 'queued') throw new Error(`${id} is ${t.status}, not queued`);
        }
        const queued = listTasks(project, { status: ['queued'] }).map(t => t.id);
        reorderTasks(project, [...ids, ...queued.filter(id => !ids.includes(id))]);
        const prompt = runPrompt(ids, budgetUsd);
        return ok({ ids, budgetUsd, prompt }, prompt);
      })
  );

  registerAppTool(
    server,
    'ui_objects',
    {
      title: 'Objects for a widget',
      description: "Widget only. extract_objects' dry run with each object's picture.",
      inputSchema: { args: z.record(z.string(), z.unknown()) },
      _meta: appOnly,
    },
    ({ args }) =>
      guard(async () => {
        const r = await extractObjects(project, { ...(args as ExtractOptions), dryRun: true, only: undefined });
        const objects = r.objects.map((o, i) => ({
          label: o.label,
          size: `${o.bbox.right - o.bbox.left + 1}×${o.bbox.bottom - o.bbox.top + 1}`,
          area: o.area,
          thumb: r.thumbnails?.[i] ? `data:image/png;base64,${r.thumbnails[i].toString('base64')}` : '',
        }));
        return ok({ objects, skipped: r.skipped, pixel: project.styleGuide().render === 'pixel' }, `${objects.length} object(s)`);
      })
  );

  registerAppTool(
    server,
    'ui_export_preview',
    {
      title: 'Export preview for a widget',
      description: 'Widget only. The exported content list (images as data URLs) and the @basementuniverse packages to play it with.',
      inputSchema: { assetId: z.string() },
      _meta: appOnly,
    },
    ({ assetId }) =>
      guard(() => {
        const bundle = previewBundle(project, project.asset(assetId));
        return ok(bundle as unknown as Structured, `${bundle.content.length} content item(s); packages from ${bundle.scripts.map(s => s.from).join(', ')}`);
      })
  );
}
