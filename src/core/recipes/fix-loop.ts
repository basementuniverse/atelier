// fix-loop: motion_get → motion_edit { cycle } → (optionally) redraw what was drawn from it.
// Keeping one whole cycle and spreading its seam is free and needs no judgement; the redraw does.
import { z } from 'zod';
import { defineRecipe, FREE } from './recipe.js';
import { estimateWork } from '../estimate.js';
import { directionsToGenerate } from '../directions.js';
import type { Project } from '../project.js';
import { editStoredMotion, getMotion, seamReport, describeSeam } from '../motions.js';

const inputs = z.object({
  motion: z.string().describe('the looping motion to fix'),
  saveAs: z.string().regex(/^[a-z0-9][a-z0-9-_]*$/).optional().describe('keep the original and save the fixed loop under this id'),
  redraw: z.preprocess(v => v === 'true' || v === true, z.boolean()).default(false).describe('also redraw the animations drawn from it (paid: a task)'),
  assetId: z.string().optional().describe('only this asset\'s animations, when redrawing'),
  animation: z.string().optional().describe('only this animation, when redrawing'),
});

/** The animations drawn from a motion: asset → animation names */
function drawnFrom(project: Project, motion: string, assetId?: string, animation?: string) {
  return project
    .listAssets()
    .filter(a => !assetId || a.id === assetId)
    .flatMap(a =>
      Object.entries(a.animations)
        .filter(([name, spec]) => (spec.motion?.id === motion || spec.rendered?.motion === motion) && (!animation || name === animation))
        .map(([name]) => ({ asset: a, animation: name }))
    );
}

export const fixLoop = defineRecipe({
  id: 'fix-loop',
  title: 'Fix a loop',
  description: "Keep one whole cycle of a looping motion and spread what's left of its seam across it; optionally redraw what was drawn from it.",
  kinds: null,
  inputs,
  judgement: (_project, a) => a.redraw,
  estimate: (project, a, has) => {
    if (!a.redraw) return FREE;
    const uses = drawnFrom(project, a.motion, a.assetId, a.animation);
    const count = uses.reduce((n, u) => n + directionsToGenerate(u.asset).length, 0);
    return count ? estimateWork(project, has, { kind: 'animation', count, assetId: uses[0].asset.id }) : FREE;
  },
  instructions: (project, a) => {
    const uses = drawnFrom(project, a.motion, a.assetId, a.animation);
    return `Using Atelier, fix the loop of motion "${a.motion}" (fix-loop recipe).
1. motion_get { id: "${a.motion}" }: note the seam and the cycles found.
2. motion_edit { id: "${a.motion}", cycle: true${a.saveAs ? `, saveAs: "${a.saveAs}"` : ''} }, and motion_get again: the seam should be about one typical step.
${
  a.redraw
    ? `3. Redraw ${uses.length ? uses.map(u => `${u.asset.id}/${u.animation}`).join(', ') : 'the animations drawn from it'} from the fixed motion the way each was drawn (its action says how: animate_from_model, animate_transfer_motion or animate_from_skeleton), with qa: { maxSeam: 1.75, retries: 1 }. Then normalise_frames and qa_walk_cycle.`
    : '3. Say which animations were drawn from it (asset_get shows each animation\'s motion), so they can be redrawn.'
}`;
  },
  steps: (project, a) => [
    {
      id: 'cycle',
      title: 'Keep one whole cycle',
      run: async ctx => {
        const before = seamReport(getMotion(project, a.motion).motion);
        const r = editStoredMotion(project, { id: a.motion, cycle: true, saveAs: a.saveAs });
        const after = seamReport(r.motion);
        ctx.state.result = { motion: r.motion.id, before: before.steps, after: after.steps };
        const uses = drawnFrom(project, a.motion, a.assetId, a.animation);
        return {
          note: `${r.motion.id}: ${describeSeam(after)} (was ${before.steps} steps). ${r.notes.join('; ')}${uses.length ? `. Drawn from it: ${uses.map(u => `${u.asset.id}/${u.animation}`).join(', ')} (redraw: true queues the redraw)` : ''}`,
        };
      },
    },
  ],
});
