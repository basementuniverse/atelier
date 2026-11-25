// audit-asset: QA (with the mirror check), the export's state, and the next steps. Free.
import { assetArg, defineRecipe, FREE } from './recipe.js';
import { z } from 'zod';
import { qaReport } from '../qa.js';
import { assetNextSteps, formatSuggestions } from '../nextsteps.js';

const inputs = z.object({ assetId: assetArg });

export const auditAsset = defineRecipe({
  id: 'audit-asset',
  title: 'Audit',
  description: 'QA, the mirror check, whether the export is current, and what to do next. Free.',
  kinds: ['character', 'object', 'prop', 'tile', 'effect', 'ui', 'tileset'],
  inputs,
  judgement: () => false,
  estimate: () => FREE,
  instructions: (_project, a) =>
    `Using Atelier, audit "${a.assetId}" (audit-asset recipe): qa_report (it includes the mirror check), asset_get for the export's state, then next_steps { assetId: "${a.assetId}" }. Report what's wrong first, then what's next; fix nothing without asking.`,
  steps: (project, a) => [
    {
      id: 'qa',
      title: 'QA',
      run: async ctx => {
        const r = await qaReport(project, a.assetId);
        ctx.state.qa = { status: r.status, issues: r.issues.filter(i => i.level !== 'info').length };
        const mirror = r.issues.filter(i => i.where.startsWith('mirror/'));
        return { note: `QA ${r.status}: ${r.issues.filter(i => i.level === 'error').length} error(s), ${r.issues.filter(i => i.level === 'warn').length} warning(s)${mirror.length ? `; mirror: ${mirror.map(i => i.where.slice(7)).join(', ')}` : '; mirroring looks right'}` };
      },
    },
    {
      id: 'export',
      title: 'Export check',
      run: async () => {
        const e = project.exportState(a.assetId);
        return { note: !e.exported ? 'not exported yet' : e.stale ? `export is stale: ${e.changesSince.slice(0, 3).join('; ')}` : 'export is up to date' };
      },
    },
    {
      id: 'next',
      title: 'Next steps',
      run: async ctx => {
        const list = assetNextSteps(project, project.asset(a.assetId));
        ctx.state.result = { next: list };
        return { note: formatSuggestions(list, 8) };
      },
    },
  ],
});
