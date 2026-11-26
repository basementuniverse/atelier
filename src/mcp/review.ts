// Art review in MCP (Phase 15): qa_review, judged by the client's own vision or the web app's assistant.
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import type { Project } from '../core/project.js';
import { recordReview, reviewLines, reviewPack } from '../core/review.js';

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

const at = z.string().regex(/^[^/]+\/[^/]+\/\d+$/).describe('"<animation>/<direction>/<frame>", frame 1-based');
const note = z.string().describe("what's wrong, and what would fix it");
const mark = z.discriminatedUnion('type', [
  z.object({ type: z.literal('box'), at, rect: z.object({ x: z.number(), y: z.number(), width: z.number().positive(), height: z.number().positive() }), note }),
  z.object({ type: z.literal('pin'), at, x: z.number(), y: z.number(), note }),
]);

export function registerReviewTools(server: McpServer, project: Project) {
  server.registerTool(
    'qa_review',
    {
      title: 'Art review by eye',
      description:
        "Free. What qa_report's numbers can't check: light from the wrong side, a shape that reads as something else, a detail lost in one direction, a drawing from the wrong angle. Called with just assetId, it returns the contact sheets (up to three animations; animation picks one), the style and asset references, and a rubric built from the style guide (and the kit's rules for a kit or its bodies): judge them with your own eyes. Then call it again with findings, each a severity and a numbered mark (a box or a pin on a frame, positions in that frame's pixels, with the note), and a summary: they're kept on the asset (asset.review, replacing the last), drawn on their frames, and shown on the asset's Overview tab, each with a Fix this button that queues an edit task scoped to it. findings: [] records a clean review.",
      inputSchema: {
        assetId: z.string(),
        animation: z.string().optional().describe('review this animation only'),
        stage: z.enum(['raw', 'frames']).optional().describe('default: normalised frames when there are any'),
        findings: z.array(z.object({ severity: z.enum(['error', 'warn', 'note']), mark })).optional().describe('what you found, worst first: recorded on the asset'),
        summary: z.string().optional().describe('one or two sentences on the whole asset'),
        by: z.enum(['vision', 'assistant']).optional().describe("who judged it: 'vision' (an MCP client, the default) or 'assistant' (the web app's)"),
      },
    },
    args =>
      run(async () => {
        if (!args.findings) {
          const pack = await reviewPack(project, args.assetId, { animation: args.animation, stage: args.stage });
          return [text(pack.rubric), ...pack.images.flatMap(i => [text(i.label), image(i.png)])];
        }
        const r = await recordReview(project, args.assetId, { stage: args.stage, findings: args.findings, summary: args.summary, by: args.by });
        const lines = [
          ...reviewLines(r.review),
          r.review.findings.length ? `Kept on the asset: its Overview tab (#/asset/${args.assetId}) shows each finding with Fix this.` : 'A clean review, kept on the asset.',
          ...r.missing.map(m => `Not drawn: ${m}`),
        ];
        return [text(lines.join('\n')), ...r.images.slice(0, 6).map(i => image(i.png))];
      })
  );
}
