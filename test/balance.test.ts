import { describe, expect, it } from 'vitest';
import { Project } from '../src/core/project.js';
import { Providers } from '../src/providers/registry.js';
import { PixelLabClient, pixellabBalance } from '../src/providers/pixellab.js';
import { ludoBalance } from '../src/providers/ludo.js';
import { OpenAIClient } from '../src/providers/openai.js';
import { balances, formatBalances } from '../src/core/balance.js';
import { recordCost } from '../src/core/costs.js';
import { tempDir } from './helpers.js';

const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } });

// what the live APIs returned in the first QA round (28 Oct 2026)
const PIXELLAB = { credits: { type: 'usd', usd: 0 }, subscription: { type: 'generations', status: 'trial', plan: null, generations: 22, total: 40 } };
const LUDO = {
  credits: { available: 1022.01, plan_credits: 1000, used: 8, extra: 30.01, resets_at: 1795553852, team_pool: false, paused: false, grace_until: null },
  plan: { name: 'Pro', api_access: true },
  auto_topup: { enabled: false, threshold: 0, credits: 250 },
  billing_url: 'https://app.ludo.ai/account/billing',
};

describe('balances', () => {
  it('normalises PixelLab and Ludo to remaining / total meters', () => {
    expect(pixellabBalance(PIXELLAB)).toMatchObject({ provider: 'pixellab', plan: 'trial', meters: [{ unit: 'generations', remaining: 22, total: 40 }] });
    const ludo = ludoBalance(LUDO);
    expect(ludo).toMatchObject({ provider: 'ludo', plan: 'Pro', url: LUDO.billing_url });
    expect(ludo.meters).toHaveLength(1);
    expect(ludo.meters[0]).toMatchObject({ unit: 'credits', remaining: 1022.01 });
    expect(ludo.meters[0].total).toBeCloseTo(1030.01);
    expect(ludo.meters[0].resetsAt).toBe(new Date(1795553852 * 1000).toISOString());
  });

  it('draws bars for the CLI', () => {
    const text = formatBalances([pixellabBalance(PIXELLAB), ludoBalance(LUDO)], 10);
    expect(text).toContain('pixellab  ██████░░░░  22 of 40 generations left (55%)  · trial');
    expect(text).toMatch(/ludo {6}██████████ {2}1022\.01 of 1030\.01 credits left \(99%, renews 2026-11-\d\d\)  · Pro/);
  });

  it("estimates OpenAI's prepaid balance from the project's ledger", async () => {
    const project = new Project(tempDir());
    project.init({});
    recordCost(project, { provider: 'openai', op: 'generate_image', usage: { amount: 0.6, unit: 'usd', usd: 0.6 } });
    const providers = Providers.of({ openai: new OpenAIClient({ apiKey: 'k', fetch: (async () => json({})) as typeof fetch }) });
    const [b] = await balances(providers, ['openai'], { project, openai: { prepaidUsd: 10, since: '2026-01-01' } });
    expect(b).toMatchObject({ provider: 'openai', meters: [{ unit: 'usd', remaining: 9.4, total: 10 }] });
    if ('error' in b) throw new Error(b.error);
    expect(b.meters[0].estimate).toMatch(/this project's OpenAI spend since 2026-01-01/);
    expect(formatBalances([b], 10)).toMatch(/\$9\.40 of \$10\.00 left \(94%, estimate\)/);

    // without OPENAI_PREPAID_USD there is nothing to show but how to set it up
    const [none] = await balances(providers, ['openai'], { project, openai: {} });
    expect(none).toMatchObject({ meters: [] });
    expect(formatBalances([none])).toMatch(/set OPENAI_PREPAID_USD/);
  });

  it("uses the Costs API with an admin key, following pages", async () => {
    const seen: string[] = [];
    const fetchImpl = (async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      seen.push(`${(init?.headers as Record<string, string>).Authorization} ${url}`);
      const page2 = url.includes('page=p2');
      return json({
        object: 'page',
        data: [{ object: 'bucket', results: [{ object: 'organization.costs.result', amount: { value: page2 ? 0.5 : 1.25, currency: 'usd' } }] }],
        has_more: !page2,
        next_page: page2 ? null : 'p2',
      });
    }) as typeof fetch;
    const providers = Providers.of({ openai: new OpenAIClient({ apiKey: 'k', fetch: fetchImpl }) });
    const [b] = await balances(providers, ['openai'], { openai: { prepaidUsd: 10, since: '2026-10-01', adminKey: 'admin' } });
    expect(b).toMatchObject({ meters: [{ remaining: 8.25, total: 10 }] });
    expect(seen).toHaveLength(2);
    expect(seen[0]).toMatch(/^Bearer admin .*\/organization\/costs\?start_time=1790812800&bucket_width=1d&limit=180$/);
  });

  it('reports a failing provider without failing the rest', async () => {
    const failing = new PixelLabClient({ apiKey: 'k', fetch: (async () => json({ detail: 'nope' }, 401)) as typeof fetch, retryDelays: [] });
    const ok = new PixelLabClient({ apiKey: 'k', fetch: (async () => json(PIXELLAB)) as typeof fetch });
    const list = await balances(Providers.of({ pixellab: failing }), ['pixellab']);
    expect(list[0]).toMatchObject({ provider: 'pixellab', error: expect.stringMatching(/401/) });
    expect((await balances(Providers.of({ pixellab: ok }), ['pixellab']))[0]).toMatchObject({ meters: [{ remaining: 22 }] });
  });
});
