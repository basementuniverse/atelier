import type { Project } from './project.js';
import { getSetting } from './env.js';
import type { Providers } from '../providers/registry.js';
import { OpenAIClient } from '../providers/openai.js';
import { describeError, type Balance, type BalanceMeter } from '../providers/provider.js';
import type { ImageProviderName } from '../providers/registry.js';

/**
 * Every configured provider's balance in one shape (remaining / total /
 * resets-at meters), for `atelier balance`, usage_balance and the dashboard.
 *
 * OpenAI API keys can't read the prepaid balance, so it is worked out from
 * OPENAI_PREPAID_USD (what was topped up) and OPENAI_PREPAID_SINCE (when):
 * minus the organisation's spend from the Costs API when OPENAI_ADMIN_KEY is
 * set, else minus this project's own ledger (which misses spend elsewhere).
 */

export type BalanceResult = Balance | { provider: ImageProviderName; error: string };

export type OpenAIPrepaid = { prepaidUsd?: number; since?: string; adminKey?: string };

function openaiSettings(): OpenAIPrepaid {
  const prepaid = Number(getSetting('OPENAI_PREPAID_USD'));
  return {
    prepaidUsd: Number.isFinite(prepaid) && prepaid > 0 ? prepaid : undefined,
    since: getSetting('OPENAI_PREPAID_SINCE'),
    adminKey: getSetting('OPENAI_ADMIN_KEY'),
  };
}

async function openaiMeter(client: OpenAIClient, project: Project | undefined, s: OpenAIPrepaid): Promise<{ meter?: BalanceMeter; note: string }> {
  if (!s.prepaidUsd) {
    return { note: "OpenAI can't report a prepaid balance to API keys: set OPENAI_PREPAID_USD (and OPENAI_PREPAID_SINCE, the top-up date) in .env to track it." };
  }
  const sinceMs = s.since ? Date.parse(s.since) : NaN;
  if (s.since && Number.isNaN(sinceMs)) return { note: `OPENAI_PREPAID_SINCE "${s.since}" isn't a date (use YYYY-MM-DD).` };
  const sinceText = s.since ? ` since ${s.since}` : '';
  if (s.adminKey) {
    // the Costs API needs a start; without OPENAI_PREPAID_SINCE count the last 180 days
    const start = Number.isNaN(sinceMs) ? Date.now() / 1000 - 180 * 86400 : sinceMs / 1000;
    const spent = await client.organizationCostsUsd(s.adminKey, start);
    return {
      meter: { unit: 'usd', remaining: Math.max(0, s.prepaidUsd - spent), total: s.prepaidUsd, estimate: `prepaid $${s.prepaidUsd} minus the organisation's spend${sinceText || ' (last 180 days)'} from the Costs API` },
      note: `$${spent.toFixed(2)} spent${sinceText} (Costs API)`,
    };
  }
  if (!project?.isInitialised()) {
    return { note: 'Run inside a game project (or set OPENAI_ADMIN_KEY) to estimate the remaining prepaid balance.' };
  }
  const spent = project.db().usdSince('openai', Number.isNaN(sinceMs) ? undefined : new Date(sinceMs).toISOString());
  return {
    meter: {
      unit: 'usd',
      remaining: Math.max(0, s.prepaidUsd - spent),
      total: s.prepaidUsd,
      estimate: `prepaid $${s.prepaidUsd} minus this project's OpenAI spend${sinceText}; spend elsewhere isn't counted (set OPENAI_ADMIN_KEY for the real figure)`,
    },
    note: `$${spent.toFixed(2)} spent by this project${sinceText}`,
  };
}

/** Balances of the given providers (default: every one with a key); failures become { error } */
export async function balances(
  providers: Providers,
  names: readonly ImageProviderName[],
  opts: { project?: Project; openai?: OpenAIPrepaid } = {}
): Promise<BalanceResult[]> {
  return Promise.all(
    names.map(async (name): Promise<BalanceResult> => {
      try {
        const client = providers.get(name);
        const b = await client.balance();
        if (client instanceof OpenAIClient) {
          const { meter, note } = await openaiMeter(client, opts.project, opts.openai ?? openaiSettings());
          return { ...b, meters: meter ? [meter] : [], note };
        }
        return b;
      } catch (e) {
        return { provider: name, error: describeError(e) };
      }
    })
  );
}

// -----------------------------------------------------------------------------
// Text rendering (CLI, MCP)
// -----------------------------------------------------------------------------

const num = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(2));
/** "$9.40" or "22 generations" */
const fmt = (unit: BalanceMeter['unit'], n: number) => (unit === 'usd' ? `$${n.toFixed(2)}` : `${num(n)} ${unit}`);

export function bar(fraction: number, width = 24): string {
  const f = Math.max(0, Math.min(1, fraction));
  const full = Math.round(f * width);
  return '█'.repeat(full) + '░'.repeat(width - full);
}

export function formatMeter(m: BalanceMeter, width = 24): string {
  const left =
    m.total != null && m.total > 0
      ? `${bar(m.remaining / m.total, width)}  ${m.unit === 'usd' ? fmt('usd', m.remaining) : num(m.remaining)} of ${fmt(m.unit, m.total)} left`
      : `${fmt(m.unit, m.remaining)} left`;
  const extras = [
    m.total != null && m.total > 0 ? `${Math.round((m.remaining / m.total) * 100)}%` : undefined,
    m.resetsAt ? `renews ${m.resetsAt.slice(0, 10)}` : undefined,
    m.estimate ? 'estimate' : undefined,
  ].filter(Boolean);
  return `${left}${extras.length ? ` (${extras.join(', ')})` : ''}`;
}

/** Human-readable balances: one bar per meter */
export function formatBalances(list: BalanceResult[], width = 24): string {
  const pad = Math.max(...list.map(b => b.provider.length));
  const lines: string[] = [];
  for (const b of list) {
    const name = b.provider.padEnd(pad);
    if ('error' in b) {
      lines.push(`${name}  error: ${b.error}`);
      continue;
    }
    if (!b.meters.length) {
      lines.push(`${name}  ${b.note ?? 'no balance reported'}${b.plan ? `  · ${b.plan}` : ''}`);
      continue;
    }
    b.meters.forEach((m, i) => lines.push(`${i ? ' '.repeat(pad) : name}  ${formatMeter(m, width)}${i === 0 && b.plan ? `  · ${b.plan}` : ''}`));
    for (const m of b.meters) if (m.estimate) lines.push(`${' '.repeat(pad)}  ↳ ${m.estimate}`);
    if (b.note) lines.push(`${' '.repeat(pad)}  ↳ ${b.note}`);
  }
  return lines.join('\n');
}
