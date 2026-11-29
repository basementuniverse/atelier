// The workflow spine in MCP (Phase 12): the next_steps tool, each recipe as a prompt (a slash
// command in Claude Desktop and Claude Code), and the playbook as a resource.
import fs from 'node:fs';
import path from 'node:path';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { ATELIER_ROOT } from '../core/env.js';
import type { Project } from '../core/project.js';
import { formatSuggestions, projectNextSteps } from '../core/nextsteps.js';
import { RECIPES } from '../core/recipes/index.js';
import type { Recipe } from '../core/recipes/recipe.js';

export const PLAYBOOK_URI = 'atelier://playbook';
export const PLAYBOOK_FILE = path.join(ATELIER_ROOT, 'docs', 'playbook.md');

export function playbook(): string {
  return fs.existsSync(PLAYBOOK_FILE) ? fs.readFileSync(PLAYBOOK_FILE, 'utf8') : '# Atelier playbook\n\n(docs/playbook.md is missing from this install.)\n';
}

/** A recipe's inputs as prompt arguments: prompts take strings, which its schema then coerces */
export function promptArgs(r: Recipe): Record<string, z.ZodType<string | undefined>> {
  const shape = r.inputs.shape as Record<string, z.ZodType>;
  return Object.fromEntries(
    Object.entries(shape).map(([key, field]) => {
      const required = !field.safeParse(undefined).success;
      const s = z.string().describe(field.description ?? key);
      return [key, required ? s : s.optional()];
    })
  );
}

/** The prompt's text: the recipe's protocol, with a pointer to the playbook */
export function recipePrompt(project: Project, r: Recipe, raw: Record<string, string | undefined>): string {
  const given = Object.fromEntries(Object.entries(raw).filter(([, v]) => v !== undefined && v !== ''));
  const parsed = r.inputs.safeParse(given);
  if (!parsed.success) throw new Error(`${r.id}: ${parsed.error.issues.map(i => `${i.path.join('.') || 'input'}: ${i.message}`).join('; ')}`);
  return r.instructions(project, parsed.data as never);
}

export function registerWorkflow(server: McpServer, project: Project) {
  server.registerTool(
    'next_steps',
    {
      title: 'Next steps',
      description:
        "Free. What to do next, for the project or one asset: what waits for the user (requests, reviews, blocked tasks), what's wrong or out of date (QA older than the frames or failing, a stale export, a model unfitted or fitted badly, a camera that doesn't match, a direction missing from one animation, a loop drawn from a motion whose seam jumps), and each asset's way to its next stage. Each line names the recipe (also a prompt) or the web app page that does it.",
      inputSchema: { assetId: z.string().optional().describe('one asset; default: the whole project'), limit: z.number().int().positive().optional() },
    },
    async ({ assetId, limit }) => {
      try {
        const list = projectNextSteps(project, { assetId });
        return { content: [{ type: 'text' as const, text: formatSuggestions(list, limit ?? 40) }] };
      } catch (e) {
        return { content: [{ type: 'text' as const, text: e instanceof Error ? e.message : String(e) }], isError: true };
      }
    }
  );

  for (const r of RECIPES) {
    server.registerPrompt(
      r.id,
      { title: r.title, description: `${r.description} (Atelier recipe)`, argsSchema: promptArgs(r) },
      args => ({ messages: [{ role: 'user', content: { type: 'text', text: recipePrompt(project, r, args as Record<string, string | undefined>) } }] })
    );
  }

  server.registerResource(
    'playbook',
    PLAYBOOK_URI,
    { title: 'Atelier playbook', description: 'What testing with real providers taught: which generator for which body, Ludo durations, the prompts that worked. Read it at the start of a session.', mimeType: 'text/markdown' },
    async uri => ({ contents: [{ uri: uri.href, mimeType: 'text/markdown', text: playbook() }] })
  );
}
