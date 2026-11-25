// The model pipeline, version 2, in MCP (Phase 14): direction_audit and model_score.
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import type { Project } from '../core/project.js';
import { directionAudit, keepStillAsReference, recordDrawnAt, renameStill, type AuditEntry } from '../core/audit.js';
import { reportCard, scoreModels } from '../core/tournament.js';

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

const entryLine = (e: AuditEntry) =>
  `${e.key}: drawn at ${e.yaw}°, ${Math.round(e.pitch)}° down${e.iou !== undefined ? ` (${Math.round(e.iou * 100)}%)` : ''}, ${Math.abs(e.delta) < 1 ? 'as named' : `${e.delta > 0 ? '+' : ''}${e.delta}° from its name`}${e.really ? `: really ${e.really}` : ''} [${e.source}]`;

export function registerModelTools(server: McpServer, project: Project) {
  server.registerTool(
    'direction_audit',
    {
      title: 'Audit where each still was drawn',
      description:
        "Free. The yaw and pitch each drawn still was really drawn at (stand by default), kept as asset.drawnAt. With a model, each still is fitted over the whole turn and pitches 0–80°; without one, the stills come back with a rubric for your own eyes: judge them, then record: { '<animation>/<direction>': { yaw, pitch } }. A still drawn more than 22.5° from its name is named as the direction it really is: rename: { from, to } moves it there (swapping with what's there), keepAsReference: '<direction>' keeps it as a reference image at its real angle. Every still turned the same way says the model's front is off instead. The tournament's scorer and model_fit_view use the audit; the Model page marks each still's real angle on the ring.",
      inputSchema: {
        assetId: z.string(),
        animation: z.string().optional(),
        directions: z.array(z.string()).optional(),
        record: z.record(z.string(), z.object({ yaw: z.number(), pitch: z.number().min(0).max(90) })).optional().describe('angles judged by eye, "<animation>/<direction>" → { yaw, pitch }'),
        rename: z.object({ from: z.string(), to: z.string(), animation: z.string().optional() }).optional(),
        keepAsReference: z.string().optional().describe('a direction whose still to keep as a reference at its real angle'),
        referenceId: z.string().optional().describe('the reference to keep it in (default <asset>-drawn)'),
      },
    },
    args =>
      run(async () => {
        if (args.record) return [text(['Recorded:', ...recordDrawnAt(project, args.assetId, args.record, 'vision').map(entryLine)].join('\n'))];
        if (args.rename) return [text(renameStill(project, args.assetId, args.rename).join('\n'))];
        if (args.keepAsReference) {
          const ref = await keepStillAsReference(project, args.assetId, { direction: args.keepAsReference, animation: args.animation, id: args.referenceId });
          return [text(`Kept as ${ref}.`)];
        }
        const r = await directionAudit(project, args);
        const out: Content[] = [text([...r.entries.map(entryLine), ...r.notes, ...(r.rubric ? [r.rubric] : [])].join('\n') || 'Nothing audited.')];
        if (r.sheet) out.push(image(r.sheet));
        for (const s of r.stills ?? []) out.push(text(s.key), image(s.png));
        return out;
      })
  );

  server.registerTool(
    'model_score',
    {
      title: "Score an asset's models",
      description:
        "Free. How well a model matches every drawn still: its front found on the still drawn nearest the front, then each still fitted within ±20° and ±10° of where it was drawn (direction_audit's angles, else its name and the asset's camera). Total = mean IoU − 0.3 × colour distance − 0.1 per flat-model sign on a character; the back still's colour distance says what was invented behind. By default the current model; tournament: a generate_model { candidates } round (after job_wait collected it), or all: true for every model in its history. pick: true keeps the best as the model (fitted). Returns the standings and the report card: each still beside the model where it was found.",
      inputSchema: {
        assetId: z.string(),
        tournament: z.string().optional(),
        all: z.boolean().optional(),
        pick: z.boolean().optional().describe('keep the best as the model (default true for a tournament)'),
      },
    },
    args =>
      run(async () => {
        const s = await scoreModels(project, args.assetId, { tournament: args.tournament, all: args.all, pick: args.pick ?? !!args.tournament });
        const lines = [
          'Standings (total = mean IoU − 0.3 × colour distance − flat-model penalties):',
          ...s.models.map((m, i) => `${i + 1}. ${m.source} ${m.genId ?? m.file}: total ${m.score.total}, IoU ${m.score.iou}, colour ${m.score.colour}, flat ${m.score.flat.whole}/${m.score.flat.head}${m.score.back !== undefined ? `, back ${m.score.back}` : ''}${m.current ? ' (current)' : ''}\n   ${m.score.stills.map(st => `${st.key.split('/')[1]} ${Math.round(st.iou * 100)}%`).join(', ')}`),
          ...s.notes,
        ];
        const card = await reportCard(project, args.assetId);
        return [text(lines.join('\n')), ...(card ? [image(card.sheet)] : [])];
      })
  );
}
