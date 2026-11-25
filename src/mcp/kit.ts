// Character kits in MCP (Phase 13): kit_create, kit_update, kit_part_add, kit_sweep, and pose_still.
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import type { Project } from '../core/project.js';
import type { Providers } from '../providers/registry.js';
import { KitAnchor, KitPart, KitSlot, TintBand, Vec2 } from '../core/schema.js';
import { addKitPart, createKit, kitOf, kitPartsSheet, sweepKit, sweepSheet, trackAndLock, updateKit, villagerSheet, type SweepResult } from '../core/kit.js';
import { poseStill } from '../core/posed.js';
import { assetContactSheet } from '../core/ops.js';

type Content = CallToolResult['content'][number];
const text = (v: unknown): Content => ({ type: 'text', text: typeof v === 'string' ? v : JSON.stringify(v, null, 2) });
const image = (png: Buffer): Content => ({ type: 'image', data: png.toString('base64'), mimeType: 'image/png' });

async function run(fn: () => Promise<Content[]>): Promise<CallToolResult> {
  try {
    return { content: await fn() };
  } catch (e) {
    return { content: [text(e instanceof Error ? e.message : String(e))], isError: true };
  }
}

const KIT_HELP =
  "A character kit (kind 'kit'): bodies (assets that walk, carry… in every direction, each with a rigged model for the best anchors), a bare head (`head.asset`'s raw stand/<dir>, at `head.scale` times the bodies' size, with its neck point), slots (hair, hat, face…: directions, z per direction, mask folders under art/style/, tint keys, clips, or a joint for a held item) and parts (an asset's animation painted over the bare head, per direction).";

function sweepText(kitId: string, r: SweepResult): string {
  const byKind: Record<string, number> = {};
  for (const i of r.issues) byKind[i.kind] = (byKind[i.kind] ?? 0) + 1;
  const head = `${kitId}: ${r.count} villagers over ${r.frames} frames; ${r.failed} with a problem. ${r.checked} body frame × part pairs checked.`;
  const kinds = Object.entries(byKind).map(([k, n]) => `${k} ${n}`).join(', ');
  const list = r.issues.slice(0, 40).map((i, n) => `${n + 1}. [${i.kind}] ${i.where}${i.parts.length ? ` (${i.parts.join(', ')})` : ''}: ${i.message}`);
  return [head, kinds ? `Issues: ${kinds}` : 'No issues.', ...list, ...(r.issues.length > 40 ? [`… and ${r.issues.length - 40} more (the Studio page lists them)`] : [])].join('\n');
}

export function registerKitTools(server: McpServer, project: Project, providers: Providers) {
  server.registerTool(
    'kit_create',
    {
      title: 'Create a character kit',
      description: `${KIT_HELP} Free. Makes the kit asset (the head's canvas and directions; its frames are the parts, cut against the bare head), then tracks each body's head anchors (from the rig, refined by matching the stand's head) and normalises the bodies so the bare head is locked onto every frame (lock { <body>: false } keeps a body's own head). Returns the parts sheet and some random villagers.`,
      inputSchema: {
        id: z.string(),
        description: z.string().optional(),
        bodies: z.array(z.string()).min(1),
        head: z.object({ asset: z.string(), neck: Vec2, scale: z.number().positive().optional(), overlap: z.number().int().nonnegative().optional() }),
        slots: z.record(z.string(), KitSlot).optional(),
        parts: z.record(z.string(), KitPart).optional(),
        rules: z.object({ excludes: z.array(z.array(z.string())).optional(), underHat: z.record(z.string(), z.string()).optional() }).optional(),
        tints: z.record(z.string(), TintBand).optional().describe('HSV bands, e.g. { tint: { hue: [48, 170], saturation: [0.25, 1] }, skin: { hue: [8, 45], saturation: [0.12, 0.72], value: [0.62, 1] } }; `skin` is what the sweep looks for'),
        bodyTints: z.record(z.string(), z.array(z.string())).optional(),
        cut: z.object({ threshold: z.number().optional(), minArea: z.number().int().optional(), exclude: z.array(TintBand).optional() }).optional().describe('exclude: colours the bare head was painted wearing, never part of a part'),
        lock: z.record(z.string(), z.boolean()).optional(),
        skirt: z.number().int().nonnegative().optional(),
        track: z.boolean().optional().describe('track anchors and lock heads now (default true)'),
      },
    },
    ({ id, description, track, ...input }) =>
      run(async () => {
        const r = await createKit(project, { ...(input as Parameters<typeof createKit>[1]), id, description });
        const out: Content[] = [];
        const lines = [`Made kit ${id}: ${Object.keys(r.asset.kit!.parts).length} parts in ${Object.keys(r.asset.kit!.slots).length} slots, bodies ${r.asset.kit!.bodies.join(', ')}.`, ...r.warnings.map(w => `! ${w}`)];
        if (track !== false) {
          const t = await trackAndLock(project, id);
          lines.push(...t.lines, t.locked.length ? `Heads locked on ${t.locked.join(', ')}.` : 'No heads locked.', ...t.warnings.map(w => `! ${w}`));
        }
        lines.push('Next: kit_sweep checks random villagers in every frame.');
        out.push(text(lines.join('\n')));
        if (Object.keys(r.asset.kit!.parts).length) out.push(image(await kitPartsSheet(project, id)));
        if (track !== false) out.push(image(await villagerSheet(project, id, { count: 3, frames: [0, 4] })));
        return out;
      })
  );

  server.registerTool(
    'kit_update',
    {
      title: 'Change a character kit',
      description: `Free. A patch deep-merged into the kit record (null deletes a key): bodies, head, slots, parts, rules, tints, bodyTints, cut, lock, skirt. Parts that changed are cut again (recut: true cuts every part). track: true (or a list of bodies) tracks the head anchors again and re-normalises the bodies, which re-locks their heads: after a body's frames change. A body's lock off keeps its own head (re-normalise it). anchors { <body>: { <animation>: { <dir>: [...] } } } sets anchors by hand.`,
      inputSchema: {
        id: z.string(),
        patch: z.record(z.string(), z.unknown()).optional(),
        recut: z.boolean().optional(),
        track: z.union([z.boolean(), z.array(z.string())]).optional(),
      },
    },
    ({ id, patch, recut, track }) =>
      run(async () => {
        if (patch?.anchors) {
          const anchors = z.record(z.string(), z.record(z.string(), z.record(z.string(), z.array(KitAnchor)))).parse(patch.anchors);
          patch = { ...patch, anchors };
        }
        const r = patch || recut ? await updateKit(project, id, patch ?? {}, { recut }) : { changed: [], warnings: [] };
        const lines = [r.changed.length ? `Changed: ${r.changed.join(', ')}` : patch ? 'Nothing changed.' : '', ...r.warnings.map(w => `! ${w}`)].filter(Boolean);
        const out: Content[] = [];
        if (track) {
          const t = await trackAndLock(project, id, Array.isArray(track) ? track : undefined);
          lines.push(...t.lines, t.locked.length ? `Heads locked on ${t.locked.join(', ')}.` : 'No heads locked.', ...t.warnings.map(w => `! ${w}`));
        }
        out.push(text(lines.join('\n') || 'Nothing to do.'));
        const partsChanged = r.changed.some(c => /^kit\.(parts|slots|cut|skirt)/.test(c)) || recut;
        if (partsChanged) out.push(image(await kitPartsSheet(project, id)));
        return out;
      })
  );

  server.registerTool(
    'kit_part_add',
    {
      title: 'Add a part to a kit',
      description:
        "Paid (one masked edit per drawn direction). A new part for a slot: the bare head copied into the parts asset in each direction, painted through the slot's masks (only there, so the face and outline stay), then cut against the bare head. Edits still running when the wait ends are collected by job_wait; then kit_update { recut: true } cuts the part. Returns the part's sheet. The kit-add-part recipe does the same from the web app.",
      inputSchema: {
        kitId: z.string(),
        slot: z.string(),
        name: z.string().regex(/^[a-z0-9][a-z0-9-_]*$/),
        description: z.string().describe('what to paint, e.g. "a red baseball cap worn backwards"'),
        asset: z.string().optional().describe("the asset the paintings go in (default: the slot's other parts')"),
        directions: z.array(z.string()).optional(),
        provider: z.enum(['ludo', 'openai', 'pixellab', 'replicate', 'fal']).optional(),
        timeoutSec: z.number().int().nonnegative().max(900).optional(),
      },
    },
    args =>
      run(async () => {
        const r = await addKitPart(project, providers, args);
        const done = !r.result.pending.length;
        const lines = [
          `${args.name} (${args.slot}): ${r.directions.length} edit(s) in ${r.asset}${done ? ', cut' : ''}.`,
          ...r.result.warnings.map(w => `! ${w}`),
          ...r.notes.map(n => `! ${n}`),
          done ? `Next: kit_sweep { kitId: "${args.kitId}" } with it in the mix.` : '',
        ].filter(Boolean);
        return [text(lines.join('\n')), ...(done ? [image(await kitPartsSheet(project, args.kitId, [args.name]))] : [])];
      })
  );

  server.registerTool(
    'kit_sweep',
    {
      title: 'Sweep a kit',
      description:
        "Free. count random villagers (seeded, so it repeats) drawn on every frame of every animation and direction, checking: scalp showing round a part where the bare head with that part shows none (the drawn head and the part disagree); a part outside its slot's masks, or painted over a redrawn head; a part that clips another drawn under it; a head anchor that jumps between frames; frames with no anchor. Each pair of a body frame and a part is checked once. Kept on the kit for the Studio page. About a minute or two for 100 villagers on 2 bodies × 3 animations × 8 directions.",
      inputSchema: {
        kitId: z.string(),
        count: z.number().int().positive().max(1000).optional().describe('villagers (default 100)'),
        seed: z.number().int().optional(),
        animations: z.array(z.string()).optional(),
        directions: z.array(z.string()).optional(),
        bodies: z.array(z.string()).optional(),
      },
    },
    args =>
      run(async () => {
        const r = await sweepKit(project, args.kitId, args);
        const sheet = await sweepSheet(project, args.kitId, r.issues);
        return [text(sweepText(args.kitId, r)), ...(sheet ? [image(sheet)] : [])];
      })
  );

  server.registerTool(
    'pose_still',
    {
      title: 'Pose a still from the rig',
      description:
        "Free. The stand still in each direction, cut into parts on the rig's bones and moved into a motion's pose (at 0–1 through it; default its first frame): a better start for animate_transfer_motion { fromAnimation } than a redrawn still when the motion starts away from the stand pose (a carry). Needs a humanoid rig. Written as raw frames of `<motion>-pose` (or `animation`); normalise_frames to see them. Check limbs that cross the body by eye.",
      inputSchema: {
        assetId: z.string(),
        motion: z.string(),
        at: z.number().min(0).max(1).optional(),
        directions: z.array(z.string()).optional(),
        animation: z.string().regex(/^[a-z0-9][a-z0-9-_]*$/).optional(),
      },
    },
    args =>
      run(async () => {
        const r = await poseStill(project, args);
        let sheet: Buffer[] = [];
        try {
          sheet = [await assetContactSheet(project, { assetId: args.assetId, stage: 'raw', animation: r.animation, maxWidth: 1200 })];
        } catch {
          sheet = [];
        }
        return [text([`Posed ${r.animation}: ${r.directions.join(', ')}. Use it as animate_transfer_motion { fromAnimation: "${r.animation}" }.`, ...r.notes.map(n => `! ${n}`)].join('\n')), ...sheet.map(image)];
      })
  );
}
