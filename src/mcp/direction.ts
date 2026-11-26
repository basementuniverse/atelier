// Direction memory in MCP (Phase 16): standing notes and task templates.
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import type { Project } from '../core/project.js';
import { AssetKind, BriefAnimation, TaskKind, TaskMode, type DirectionNote, type TaskTemplate } from '../core/schema.js';
import { addDirectionNote, deleteTemplate, editDirectionNote, listTemplates, notesFor, removeDirectionNote, saveTemplate } from '../core/direction.js';

type Content = CallToolResult['content'][number];
const text = (v: unknown): Content => ({ type: 'text', text: typeof v === 'string' ? v : JSON.stringify(v, null, 2) });

async function run(fn: () => Promise<Content[]> | Content[]): Promise<CallToolResult> {
  try {
    return { content: await fn() };
  } catch (e) {
    return { content: [text(e instanceof Error ? e.message : String(e))], isError: true };
  }
}

const noteLine = (n: DirectionNote) => `${n.id}: ${n.text}${n.kinds?.length ? ` (${n.kinds.join(', ')} only)` : ''}${n.prompt ? '' : ' [not in prompts]'}${n.task ? ` [from ${n.task}]` : ''}`;

const templateLine = (t: TaskTemplate) =>
  `${t.id}: ${t.title}${t.kind ? ` (${t.kind})` : ''}${t.recipe ? ` [recipe ${t.recipe.id}: ${JSON.stringify(t.recipe.args)}]` : ''}${t.animations.length ? ` [animations: ${t.animations.map(a => a.name).join(', ')}]` : ''}${t.description ? ` — ${t.description}` : ''}`;

export function registerDirectionTools(server: McpServer, project: Project) {
  server.registerTool(
    'direction_note',
    {
      title: 'Standing direction notes',
      description:
        "Free. Notes that hold for every prompt: on the style guide (every asset, or kinds: ['character']) or on one asset (\"the staff is always in his right hand\"). Every generation prompt for the asset gets them (\"Always: …\"), and task_get shows them. With no change, lists the notes that apply (style guide and asset). add pins one; edit changes its words or prompt (false keeps it for Claude only, out of providers' prompts); remove takes one off. Pin a note when the user says something should always hold, or when an accepted fix should be remembered; tell the user what you pinned.",
      inputSchema: {
        assetId: z.string().optional().describe("the asset's notes (default: the style guide's)"),
        add: z.object({ text: z.string().min(1).max(500), prompt: z.boolean().optional(), kinds: z.array(AssetKind).optional().describe('style guide notes only: these kinds of asset') }).optional(),
        edit: z.object({ id: z.string(), text: z.string().min(1).max(500).optional(), prompt: z.boolean().optional() }).optional(),
        remove: z.string().optional().describe('a note id'),
      },
    },
    args =>
      run(() => {
        const home = { assetId: args.assetId };
        const done: string[] = [];
        if (args.add) done.push(`Pinned ${noteLine(addDirectionNote(project, home, { ...args.add, by: 'claude' }))}`);
        if (args.edit) done.push(`Changed ${noteLine(editDirectionNote(project, home, args.edit.id, args.edit))}`);
        if (args.remove) {
          removeDirectionNote(project, home, args.remove);
          done.push(`Removed ${args.remove}.`);
        }
        const asset = args.assetId ? project.asset(args.assetId) : undefined;
        const notes = notesFor(project, asset);
        return [text([...done, notes.length ? `Notes for ${asset ? asset.id : 'every asset'}:\n${notes.map(noteLine).join('\n')}` : `No notes for ${asset ? asset.id : 'every asset'}.`].join('\n'))];
      })
  );

  server.registerTool(
    'template_list',
    {
      title: 'Task templates',
      description: "Free. The project's task templates (art/templates/): instructions the user reuses, a brief's animations, a recipe's inputs. task_create { template } and recipes take one.",
      inputSchema: {},
    },
    () => run(() => [text(listTemplates(project).map(templateLine).join('\n') || 'No templates yet.')])
  );

  server.registerTool(
    'template_save',
    {
      title: 'Save a task template',
      description:
        "Free. Save (or replace whole) a task template in art/templates/<id>.json: a title, a kind, instructions, an assetless scope, a brief's animations, a policy, and/or a recipe's inputs ({ id, args }, e.g. add-animation { animation: 'walk', frames: 8, motion: 'walk-chibi' }). The user picks them in New task, New asset and a recipe's form. remove: true deletes it. Save one when the user asks to reuse something.",
      inputSchema: {
        id: z.string().regex(/^[a-z0-9][a-z0-9-_]*$/),
        title: z.string().min(1).optional(),
        description: z.string().optional(),
        kind: TaskKind.optional(),
        instructions: z.string().optional(),
        scope: z.object({ stage: z.enum(['raw', 'frames']).optional(), animation: z.string().optional(), directions: z.array(z.string()).optional() }).optional(),
        animations: z.array(BriefAnimation).optional(),
        policy: z.object({ mode: TaskMode.optional(), maxUsd: z.number().nonnegative().optional() }).optional(),
        recipe: z.object({ id: z.string(), args: z.record(z.string(), z.unknown()).default({}) }).optional(),
        remove: z.boolean().optional(),
      },
    },
    ({ remove, ...args }) =>
      run(() => {
        if (remove) {
          deleteTemplate(project, args.id);
          return [text(`Deleted template ${args.id}.`)];
        }
        if (!args.title) throw new Error('A template needs a title');
        const t = saveTemplate(project, { ...args, title: args.title });
        return [text(`Saved ${templateLine(t)}`)];
      })
  );
}
