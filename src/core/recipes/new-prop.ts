// new-prop: variations → your pick → normalise → QA → your review → export. Paid but needs no
// judgement of Claude's (you pick and review), so it runs on the server, waiting at each request.
import { z } from 'zod';
import { assetArg, defineRecipe } from './recipe.js';
import { estimateWork } from '../estimate.js';
import { generateImage } from '../generate.js';
import { createPickRequest, createReviewRequest } from '../human.js';
import { normaliseAsset } from '../ops.js';
import { qaReport } from '../qa.js';
import { exportAsset } from '../../export/export.js';

const inputs = z.object({
  assetId: assetArg,
  count: z.coerce.number().int().min(2).max(8).default(4).describe('variations to pick from'),
  prompt: z.string().optional().describe("words beyond the asset's description"),
});

export const newProp = defineRecipe({
  id: 'new-prop',
  title: 'New prop',
  description: 'Draw variations of a prop, pick one, normalise and QA it, review it, and export it.',
  kinds: ['prop', 'object', 'effect', 'ui', 'tile'],
  inputs,
  judgement: () => false,
  estimate: (project, a, has) => estimateWork(project, has, { kind: 'image', count: a.count, assetId: a.assetId }),
  instructions: (_project, a) =>
    `Using Atelier, make the prop "${a.assetId}" (new-prop recipe):
1. generate_variations { assetId: "${a.assetId}", n: ${a.count}${a.prompt ? `, prompt: ${JSON.stringify(a.prompt)}` : ''} }, then human_pick for the set; give the user the URL and job_wait for the pick.
2. normalise_frames, then qa_report. Fix what QA flags (clean_strays, remove_background, quantise_palette) before going on.
3. human_review for the user's approval, and job_wait for it. Changes asked for: make them, then review again.
4. export_asset, and say where the content list and preview are.`,
  steps: (project, a) => [
    {
      id: 'variations',
      title: `Draw ${a.count} variations`,
      paid: true,
      run: async ctx => {
        const r = await generateImage(project, ctx.providers, { assetId: a.assetId, n: a.count, candidates: true, prompt: a.prompt, timeoutSec: 600 });
        const genId = r.done[0] ?? r.pending[0]?.id;
        ctx.state.genId = genId;
        if (r.pending.length) return { waitJobs: r.pending.map(p => p.id), note: `${a.count} variations sent (${genId}); still drawing` };
        return { note: `${a.count} variations drawn (${genId})${r.warnings.length ? `: ${r.warnings.join('; ')}` : ''}` };
      },
    },
    {
      id: 'pick',
      title: 'You pick one',
      run: async ctx => {
        const req = createPickRequest(project, { assetId: a.assetId, genId: ctx.state.genId as string | undefined, title: `Pick ${a.assetId} (new-prop)` });
        ctx.state.pick = req.id;
        return { waitRequest: req.id, note: 'waiting for your pick' };
      },
      after: (_ctx, req) => (req.status === 'done' ? { note: `picked ${req.result?.index ?? ''}`.trim() } : { stop: 'None of the variations was picked: run it again with other words.' }),
    },
    {
      id: 'normalise',
      title: 'Normalise',
      run: async () => {
        const r = await normaliseAsset(project, { assetId: a.assetId });
        return { note: `normalised ${r.length} animation(s)` };
      },
    },
    {
      id: 'qa',
      title: 'QA',
      run: async () => {
        const r = await qaReport(project, a.assetId);
        const errors = r.issues.filter(i => i.level === 'error');
        if (errors.length) return { stop: `QA failed: ${errors.map(i => `${i.where}: ${i.message}`).join('; ')}` };
        return { note: `QA ${r.status}${r.issues.length ? ` (${r.issues.length} note(s))` : ''}` };
      },
    },
    {
      id: 'review',
      title: 'You review it',
      run: async ctx => {
        const req = createReviewRequest(project, { assetId: a.assetId, title: `Review ${a.assetId} (new-prop)` });
        ctx.state.review = req.id;
        return { waitRequest: req.id, note: 'waiting for your review' };
      },
      after: (_ctx, req) => {
        const decision = req.result?.decision;
        if (req.status === 'done' && decision === 'approved') return { note: 'approved' };
        return { stop: decision === 'changes' ? 'Changes asked for: they are queued as a task.' : decision === 'rejected' ? 'Rejected.' : 'The review was cancelled.' };
      },
    },
    {
      id: 'export',
      title: 'Export',
      run: async () => {
        const r = await exportAsset(project, a.assetId);
        return { note: `exported ${project.rel(r.sheet)}${r.warnings.length ? ` (${r.warnings.join('; ')})` : ''}` };
      },
    },
  ],
});
