// what-next: the project's next steps. Free.
import { z } from 'zod';
import { defineRecipe, FREE } from './recipe.js';
import { formatSuggestions, projectNextSteps } from '../nextsteps.js';

export const whatNext = defineRecipe({
  id: 'what-next',
  title: 'What next?',
  description: "The project's next steps: what waits for you, what's out of date or failing, and each asset's way forward. Free.",
  kinds: null,
  inputs: z.object({}),
  judgement: () => false,
  estimate: () => FREE,
  instructions: () =>
    'Using Atelier, call next_steps and tell me what needs me first, then what is broken or out of date, then the way forward for each asset, most useful first. Offer to run the recipes it names (they are also prompts: new-prop, new-character, add-animation, fix-loop, vehicle-directions, audit-asset).',
  steps: project => [
    {
      id: 'next',
      title: 'Next steps',
      run: async ctx => {
        const list = projectNextSteps(project);
        ctx.state.result = { next: list };
        return { note: formatSuggestions(list, 12) };
      },
    },
  ],
});
