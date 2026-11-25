// add-animation: the round-2 route for a character with a rig (QA, 22 Nov 2026): check the
// motion's seam, play it through animate_from_model { output: 'video' } with the pose words,
// redraw failures with qa retries, then normalise and QA. Reading seams and heads needs judgement.
import { z } from 'zod';
import { assetArg, defineRecipe } from './recipe.js';
import { estimateWork } from '../estimate.js';
import { directionsToGenerate } from '../directions.js';

const inputs = z.object({
  assetId: assetArg,
  animation: z.string().regex(/^[a-z0-9][a-z0-9-_]*$/).optional().describe('the animation\'s name, e.g. walk or carry-walk'),
  motion: z.string().optional().describe('the 3D motion to follow (motion_list), e.g. walk-chibi'),
  prompt: z.string().optional().describe('the pose in words, e.g. "carrying a box in both hands, held at chest height"'),
  frames: z.coerce.number().int().min(2).max(32).optional().describe('frames per direction (default: the motion\'s)'),
});

export const addAnimation = defineRecipe({
  id: 'add-animation',
  title: 'Add an animation',
  description: 'A new animation in every drawn direction, from a 3D motion played on the character (or a prompt), redrawn where QA fails.',
  kinds: ['character', 'prop', 'object', 'effect'],
  inputs,
  judgement: () => true,
  estimate: (project, a, has) => {
    const asset = project.hasAsset(a.assetId) ? project.asset(a.assetId) : undefined;
    const n = asset ? directionsToGenerate(asset).length : 5;
    return estimateWork(project, has, { kind: 'animation', count: n, frames: a.frames ?? 8, assetId: a.assetId });
  },
  instructions: (project, a) => {
    const asset = project.hasAsset(a.assetId) ? project.asset(a.assetId) : undefined;
    const rigged = !!asset?.model?.rig;
    const name = a.animation ?? 'the new animation';
    const motion = a.motion ? `"${a.motion}"` : 'a motion from motion_list that fits (ask in the task if none does)';
    return `Using Atelier, add ${name} to "${a.assetId}" (add-animation recipe)${a.prompt ? `: ${a.prompt}` : ''}.
1. Read the playbook (resource atelier://playbook). motion_get ${motion}: if its seam is over 1.5 typical steps, motion_edit { cycle: true, saveAs } first (or run fix-loop). For a chibi, consider neutralise { neck: 0, head: 0.5 }.
2. ${
      rigged
        ? `The character has a rig: animate_from_model { assetId: "${a.assetId}", motion, animation: "${a.animation ?? '<name>'}", output: 'video', fitDuration: true, qa: { minHeadRatio: 0.88, maxSeam: 1.75, retries: 1 }${a.prompt ? `, prompt: ${JSON.stringify(a.prompt)}` : ''}${a.frames ? `, frames: ${a.frames}` : ''} }. A carry or a held pose: name both hands in the prompt.`
        : `No rig: animate_transfer_motion { assetId: "${a.assetId}", motion, animation: "${a.animation ?? '<name>'}", fitDuration: true, qa: { minHeadRatio: 0.88, maxSeam: 1.75, retries: 1 }${a.prompt ? `, prompt: ${JSON.stringify(a.prompt)}` : ''} } (or animate_from_skeleton for pixel art). A chibi with no rest poses or rig: confirmTypicalBody is a warning sign; rig it first (generate_model, rig_model).`
    }
3. normalise_frames, then qa_walk_cycle (for a walk or carry) and qa_report. Redraw a direction that still fails with directions: [<it>]; say which ones needed it.
4. preview_gif for the user, and leave it for review.`;
  },
  steps: () => [],
});
