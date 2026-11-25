// new-character: concept or references → the stand still → the other directions → your review.
// Choosing how to draw a character (PixelLab or Ludo, a turnaround first, mirroring) needs
// judgement, so from the web app it becomes a task.
import { z } from 'zod';
import { assetArg, defineRecipe } from './recipe.js';
import { combine, estimateWork } from '../estimate.js';
import { directionsToGenerate } from '../directions.js';

const inputs = z.object({
  assetId: assetArg,
  references: z.string().optional().describe('ref: specs to draw from, comma-separated (default: the asset\'s own)'),
  notes: z.string().optional().describe('anything else about the design'),
});

export const newCharacter = defineRecipe({
  id: 'new-character',
  title: 'New character',
  description: 'Draw a character: its stand still from the concept or references, then every direction, then your review.',
  kinds: ['character'],
  inputs,
  judgement: () => true,
  estimate: (project, a, has) => {
    const asset = project.hasAsset(a.assetId) ? project.asset(a.assetId) : undefined;
    const n = asset ? directionsToGenerate(asset).length : 5;
    return combine([estimateWork(project, has, { kind: 'image', count: 1, assetId: a.assetId }), estimateWork(project, has, { kind: 'rotation', count: Math.max(1, n - 1), assetId: a.assetId })]);
  },
  instructions: (project, a) => {
    const asset = project.hasAsset(a.assetId) ? project.asset(a.assetId) : undefined;
    const refs = a.references?.split(/[\s,]+/).filter(Boolean);
    return `Using Atelier, draw the character "${a.assetId}" (new-character recipe)${asset ? `: ${asset.description}` : ''}.
1. Read the playbook (resource atelier://playbook) and asset_get. ${refs?.length ? `Draw from ${refs.join(', ')} (references).` : 'Use its standing references, if any (asset_get shows them); otherwise its description.'}${a.notes ? ` Notes: ${a.notes}` : ''}
2. The stand still in its default direction: generate_character for pixel art (PixelLab draws every direction at once), else generate_variations and a human_pick, so the user chooses the design before the directions are paid for.
3. The other directions: generate_rotation from the picked still (painted styles: Ludo), keeping east-facing ones as flips unless the design is one-sided (asset_set_mirror).
4. normalise_frames and qa_report; check the head size and the stand in every direction on the contact sheet.
5. human_review, and job_wait. Say what's next: add-animation for its animations.`;
  },
  steps: () => [],
});
