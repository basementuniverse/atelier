// vehicle-directions: the model route. With a model fitted well to the still, auditing the stills and
// rendering every direction is free and needs no judgement; without one, choosing generators (Phase 14's
// tournament) and judging the fit does, so it becomes a task.
import { z } from 'zod';
import { assetArg, defineRecipe, FREE } from './recipe.js';
import { estimateWork } from '../estimate.js';
import { defaultOutput, modelOf, rotateFromModel } from '../models.js';
import { normaliseAsset } from '../ops.js';
import { qaReport } from '../qa.js';
import { directionAudit } from '../audit.js';
import { FIT_IOU_WARN } from '../nextsteps.js';
import type { Project } from '../project.js';

const inputs = z.object({
  assetId: assetArg,
  directions: z.string().optional().describe("a preset (compass-8, compass-16, yaw-32) or the asset's own directions (default)"),
  output: z.enum(['direct', 'pixel', 'redraw']).optional().describe('renders as they are, pixelated, or redrawn by a provider (paid)'),
});

/** Rendering is free once the model fits its still well */
function fitted(project: Project, assetId: string): boolean {
  if (!project.hasAsset(assetId)) return false;
  const fit = modelOf(project, project.asset(assetId))?.fit;
  return !!fit && fit.iou >= FIT_IOU_WARN;
}

const outputOf = (project: Project, a: z.infer<typeof inputs>) => a.output ?? defaultOutput(project);

export const vehicleDirections = defineRecipe({
  id: 'vehicle-directions',
  title: 'Directions from a model',
  description: "Every direction rendered from the asset's 3D model at its camera, with one scale: a vehicle, a machine, a prop seen from all round.",
  kinds: ['object', 'prop', 'character'],
  inputs,
  judgement: (project, a) => !fitted(project, a.assetId) || outputOf(project, a) === 'redraw',
  estimate: (project, a, has) => {
    if (!fitted(project, a.assetId)) return estimateWork(project, has, { kind: 'model', count: 1, assetId: a.assetId });
    return outputOf(project, a) === 'redraw' ? estimateWork(project, has, { kind: 'redraw', count: 8, assetId: a.assetId }) : FREE;
  },
  instructions: (project, a) => {
    const has = project.hasAsset(a.assetId) ? modelOf(project, project.asset(a.assetId)) : undefined;
    return `Using Atelier, give "${a.assetId}" every direction from a 3D model (vehicle-directions recipe).
1. Read the playbook (resource atelier://playbook). ${has ? 'It has a model: ' : "generate_model { candidates: 'default' } (a tournament scored against every still; a model sheet from reference_generate { mode: 'model-sheet' } helps the multi-view entrants), or one generator (TRELLIS.2 for hard-surface things; read the playbook on which generator suits which body), then "}model_fit_view. The fit should reach ${FIT_IOU_WARN} IoU; if it doesn't, look at the still: it may be drawn turned from its name, or from another camera (style.views by kind). Ask in the task if the camera is in doubt.
   direction_audit: a still drawn as another direction is renamed or kept as a reference before rendering (ask in the task if it isn't clear which); model_score shows how well the model agrees with every still.
2. generate_rotation { assetId: "${a.assetId}", method: 'model', output: '${outputOf(project, a)}'${a.directions ? `, directions: "${a.directions}"` : ''} }.
3. normalise_frames and qa_report; check the ring of directions turns the right way (e faces right) on the contact sheet.`;
  },
  steps: (project, a) => [
    {
      id: 'audit',
      title: 'Audit the stills',
      run: async () => {
        const r = await directionAudit(project, { assetId: a.assetId });
        const off = r.entries.filter(e => e.really);
        return { note: off.length ? `drawn as other directions: ${off.map(e => `${e.key} at ${Math.round(e.yaw)}° (${e.really})`).join(', ')}` : `${r.entries.length} still(s) drawn where their names say` };
      },
    },
    {
      id: 'render',
      title: 'Render every direction',
      run: async ctx => {
        const r = await rotateFromModel(project, ctx.providers, { assetId: a.assetId, output: outputOf(project, a), directions: a.directions });
        return { note: `rendered ${r.done.length ? r.done.join(', ') : 'the directions'}${r.warnings.length ? `: ${r.warnings.join('; ')}` : ''}` };
      },
    },
    {
      id: 'normalise',
      title: 'Normalise',
      run: async () => ({ note: `normalised ${(await normaliseAsset(project, { assetId: a.assetId })).length} animation(s)` }),
    },
    {
      id: 'qa',
      title: 'QA',
      run: async () => {
        const r = await qaReport(project, a.assetId);
        return { note: `QA ${r.status}${r.issues.length ? `: ${r.issues.slice(0, 4).map(i => `${i.where}: ${i.message}`).join('; ')}` : ''}` };
      },
    },
  ],
});
