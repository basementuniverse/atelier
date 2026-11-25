// kit-add-part: a new part for a kit's slot, painted through the slot's masks on the bare head in
// each direction, cut, then checked by a short sweep. Paid, but needs no judgement: it runs on the
// server (under the daily cap), waiting for edits still drawing.
import { z } from 'zod';
import { assetArg, defineRecipe } from './recipe.js';
import { estimateWork } from '../estimate.js';
import { addKitPart, cutKitParts, kitOf, sweepKit } from '../kit.js';

const inputs = z.object({
  assetId: assetArg.describe('the kit'),
  slot: z.string().describe('the slot it goes in, e.g. hat'),
  name: z.string().regex(/^[a-z0-9][a-z0-9-_]*$/).describe('the part, e.g. hat-cap-red'),
  description: z.string().describe('what to paint, e.g. "a red baseball cap worn backwards"'),
});

/** The directions a slot's parts are painted in, less flips */
function drawn(project: Parameters<typeof kitOf>[0], kitId: string, slot: string): number {
  try {
    const { kit } = kitOf(project, kitId);
    const head = project.asset(kit.head.asset);
    const all = kit.slots[slot]?.directions === 'all' || !kit.slots[slot] ? head.directions : kit.slots[slot].directions;
    return all.filter(d => !(d in head.mirror)).length;
  } catch {
    return 5;
  }
}

export const kitAddPart = defineRecipe({
  id: 'kit-add-part',
  title: 'Add a part',
  description: "A new part for a kit's slot: painted on the bare head through the slot's masks in each direction, cut, then swept.",
  kinds: ['kit'],
  inputs,
  judgement: () => false,
  estimate: (project, a, has) => estimateWork(project, has, { kind: 'edit', count: drawn(project, a.assetId, a.slot), assetId: kitOf(project, a.assetId).kit.head.asset }),
  instructions: (_project, a) =>
    `Using Atelier, add the part "${a.name}" to kit "${a.assetId}" (kit-add-part recipe): kit_part_add { kitId: "${a.assetId}", slot: "${a.slot}", name: "${a.name}", description: ${JSON.stringify(a.description)} }. If edits are still running, job_wait, then kit_update { id: "${a.assetId}", recut: true }. Look at the parts sheet: the part alone, no face or outline. Then kit_sweep { kitId: "${a.assetId}", count: 30 } and report what it found.`,
  steps: (project, a) => [
    {
      id: 'paint',
      title: 'Paint it in each direction',
      paid: true,
      run: async ctx => {
        const r = await addKitPart(project, ctx.providers, { kitId: a.assetId, slot: a.slot, name: a.name, description: a.description });
        if (r.result.pending.length) return { waitJobs: r.result.pending.map(p => p.id), note: `${r.directions.length} edit(s) sent; still drawing` };
        return { note: `painted ${r.directions.join(', ')}${r.notes.length ? `: ${r.notes.join('; ')}` : ''}` };
      },
    },
    {
      id: 'cut',
      title: 'Cut it',
      run: async () => {
        const r = await cutKitParts(project, a.assetId, [a.name]);
        return r.cut.length ? { note: `cut${r.notes.length ? `: ${r.notes.join('; ')}` : ''}` } : { stop: `Nothing was cut: ${r.notes.join('; ') || 'no paintings'}` };
      },
    },
    {
      id: 'sweep',
      title: 'Sweep',
      run: async ctx => {
        const r = await sweepKit(project, a.assetId, { count: 30, seed: 2 });
        const mine = r.issues.filter(i => i.parts.includes(a.name));
        ctx.state.result = { issues: mine.length };
        return { note: `${r.failed} of ${r.count} villagers have a problem; ${mine.length} issue(s) involve ${a.name}${mine.length ? `: ${mine.slice(0, 3).map(i => i.message).join('; ')}` : ''}` };
      },
    },
  ],
});
