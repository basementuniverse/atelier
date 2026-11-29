import fs from 'node:fs';
import path from 'node:path';
import Anthropic from '@anthropic-ai/sdk';
import type { Project, SpendCall } from './project.js';
import type { Providers } from '../providers/registry.js';
import { ATELIER_ROOT, getSetting, log } from './env.js';
import { assertBudget, dayStart, recordCost, type Usage } from './costs.js';
import { estimateWork, formatEstimate, type Estimate } from './estimate.js';
import { projectNextSteps } from './nextsteps.js';
import { assetStage } from './stage.js';
import { newId } from './project.js';
import type { JobKind } from './db.js';
import { RECIPES } from './recipes/index.js';
import { needsJudgement, parseArgs, startRecipe } from './recipes/runs.js';
import { notesFor, recipeArgs } from './direction.js';

/**
 * The web app's assistant (SPEC §12 Phase 15): Claude on the Anthropic
 * Messages API, with Atelier's own tools in this process. Free tools run at
 * once. A call that would spend (runOp's spend gate, or a recipe with a paid
 * step) stops the turn and waits for the user to approve it in the panel; a
 * declined one is told to Claude, which carries on without it. The API's own
 * cost goes in the ledger as provider "anthropic", priced by tokens, under
 * assistant.perDayUsd as well as the budgets.
 */

type Msg = Anthropic.Beta.BetaMessageParam;
type Tool = Anthropic.Beta.BetaTool;
type ResultBlock = Anthropic.Beta.BetaToolResultBlockParam;
type ResultContent = Anthropic.Beta.BetaTextBlockParam | Anthropic.Beta.BetaImageBlockParam;
type ToolUse = { id: string; name: string; input: Record<string, unknown> };

// -----------------------------------------------------------------------------
// Prices
// -----------------------------------------------------------------------------

/** USD per million tokens (list prices, 3 Nov 2026): input, output, cache reads, 5-minute cache writes (1.25 × input) */
export const ASSISTANT_PRICES: Record<string, { input: number; output: number; cacheRead: number; cacheWrite: number }> = {
  'claude-opus-5-5': { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
  'claude-sonnet-5-5': { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  'claude-haiku-5-5': { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
  'claude-fable-5-2': { input: 8, output: 40, cacheRead: 0.2, cacheWrite: 10 },
};

/** What a response cost, from its usage (a model not in the table is priced as Opus 5.5, and says so) */
export function usageCost(model: string, u: Pick<Anthropic.Beta.BetaUsage, 'input_tokens' | 'output_tokens'> & { cache_read_input_tokens?: number | null; cache_creation_input_tokens?: number | null }): Usage {
  const known = ASSISTANT_PRICES[model];
  const p = known ?? ASSISTANT_PRICES['claude-opus-5-5'];
  const read = u.cache_read_input_tokens ?? 0;
  const write = u.cache_creation_input_tokens ?? 0;
  const usd = (u.input_tokens * p.input + u.output_tokens * p.output + read * p.cacheRead + write * p.cacheWrite) / 1e6;
  return {
    amount: usd,
    unit: 'usd',
    usd,
    estimated: true,
    note: `${model}: ${u.input_tokens} in, ${u.output_tokens} out, ${read} cached, ${write} written${known ? '' : ' (priced as Opus 5.5)'}`,
  };
}

/** The assistant's own API spend today, USD */
export function assistantSpendToday(project: Project): number {
  return project.db().spend({ since: dayStart() }).units['anthropic:usd'] ?? 0;
}

export function assistantKey(): string | undefined {
  return getSetting('ANTHROPIC_API_KEY');
}

// -----------------------------------------------------------------------------
// Tools
// -----------------------------------------------------------------------------

/** A paid call stopped by the gate, for the user to approve */
export class SpendApprovalNeeded extends Error {
  constructor(readonly call: SpendCall) {
    super(`${call.op} on ${call.provider} spends money: waiting for the user to approve it in the panel`);
  }
}

/** Atelier's tools, as the assistant calls them (src/web/assistant.ts runs them in-process through MCP) */
export type ToolHost = {
  tools: Tool[];
  /** run one tool; `approved` lets its paid calls through. `gated` lists the paid calls it stopped at. */
  call(name: string, args: Record<string, unknown>, approved: boolean): Promise<{ content: ResultContent[]; isError: boolean; gated: SpendCall[] }>;
};

/** The assistant's own tools, beside Atelier's */
const OWN_TOOLS: Tool[] = [
  {
    name: 'open_page',
    description:
      "Take the user to a page of this web app: a route like #/asset/<id>, #/asset/<id>/animations, #/studio/model/<id>, #/request/<id>, #/task/<id>, #/work, #/production, #/direction, #/ship/<id>, #/settings. Use it to show what you made, a request waiting for them, or where to do something by hand.",
    input_schema: { type: 'object', properties: { route: { type: 'string', description: 'starts with #/' } }, required: ['route'] },
  },
  {
    name: 'run_recipe',
    description:
      "Run one of the web app's recipes, as its buttons do (the same steps, budgets and history). A recipe that needs judgement becomes a task in the queue; a paid one waits for the user to approve its estimate; a free one runs at once. Recipes: " +
      RECIPES.map(r => `${r.id} (${r.title})`).join(', ') +
      '.',
    input_schema: {
      type: 'object',
      properties: {
        recipe: { type: 'string', enum: RECIPES.map(r => r.id) },
        args: { type: 'object', description: "the recipe's inputs, e.g. { assetId: 'car' }" },
        note: { type: 'string', description: 'extra words for a recipe that becomes a task' },
        template: { type: 'string', description: 'a task template (template_list) whose recipe inputs fill in what args leaves out' },
      },
      required: ['recipe'],
    },
  },
];

// -----------------------------------------------------------------------------
// The conversation
// -----------------------------------------------------------------------------

/** What the panel knows when a message is sent */
export type PageContext = {
  route?: string;
  assetId?: string;
  /** the viewer's frame: stage, animation, direction, 1-based frame */
  frame?: { stage?: string; animation?: string; direction?: string; index?: number };
  /** marks drawn on the frames */
  marks?: { id: number; type: string; at: string; note?: string }[];
};

/** A call waiting for the user, and the rest of the turn it stopped */
export type Pending = {
  toolUses: ToolUse[];
  results: ResultBlock[];
  waiting: { id: string; name: string; input: Record<string, unknown>; kind: 'tool' | 'recipe'; calls: SpendCall[]; estimate: { usd: number | null; text: string } };
};

export type AssistantEvent =
  | { type: 'text'; text: string }
  | { type: 'thinking'; text: string }
  | { type: 'tool'; id: string; name: string; input: unknown }
  | { type: 'tool_result'; id: string; name: string; isError: boolean; text: string; images: string[] }
  | { type: 'approval'; waiting: Pending['waiting'] }
  | { type: 'navigate'; route: string }
  | { type: 'usage'; usd: number; total: number }
  | { type: 'error'; message: string }
  | { type: 'done'; stop: string };

export type AssistantOptions = {
  /** an Anthropic client (tests inject one with a fake fetch) */
  client?: Anthropic;
  host: ToolHost;
  /** the MCP server's instructions, given to the model with the playbook */
  instructions: string;
};

export class Assistant {
  private readonly client: Anthropic | undefined;

  constructor(
    private readonly project: Project,
    private readonly providers: Providers,
    private readonly opts: AssistantOptions
  ) {
    const key = assistantKey();
    this.client = opts.client ?? (key ? new Anthropic({ apiKey: key, maxRetries: 2 }) : undefined);
  }

  get available(): boolean {
    return !!this.client;
  }

  /** A new conversation */
  create(title = 'New conversation'): string {
    const id = newId('chat');
    this.project.db().addConversation(id, title);
    return id;
  }

  /** The user's message, then the model's turn (with tools) until it ends, needs an approval, or runs out of steps */
  async send(id: string, text: string, context: PageContext, emit: (e: AssistantEvent) => void, signal?: AbortSignal): Promise<void> {
    const conv = this.require(id);
    if (conv.pending) throw new Error('A paid call is waiting for your answer: approve or decline it first.');
    const messages = conv.messages as Msg[];
    messages.push({ role: 'user', content: [{ type: 'text', text: this.contextText(context) }, { type: 'text', text }] });
    if (conv.title === 'New conversation') this.project.db().updateConversation(id, { title: text.slice(0, 60) });
    this.project.db().updateConversation(id, { messages });
    await this.loop(id, messages, emit, signal);
  }

  /** The user's answer to a paid call: run it or tell Claude it was declined, then carry on */
  async answer(id: string, approve: boolean, emit: (e: AssistantEvent) => void, signal?: AbortSignal): Promise<void> {
    const conv = this.require(id);
    const pending = conv.pending as Pending | undefined;
    if (!pending) throw new Error('Nothing is waiting for an answer.');
    const messages = conv.messages as Msg[];
    this.project.db().updateConversation(id, { pending: null });
    const w = pending.waiting;
    const results = [...pending.results];
    if (approve) {
      const r = await this.runTool({ id: w.id, name: w.name, input: w.input }, true, emit);
      // approved, the gate lets its paid calls through, so it never waits again
      if (r.block) results.push(r.block);
    } else {
      results.push({ type: 'tool_result', tool_use_id: w.id, content: 'The user declined this: nothing was spent. Don\'t call it again unless they ask; say what else could be done.' });
      emit({ type: 'tool_result', id: w.id, name: w.name, isError: false, text: 'Declined.', images: [] });
    }
    const rest = pending.toolUses.slice(pending.toolUses.findIndex(t => t.id === w.id) + 1);
    if (!(await this.runTools(id, messages, rest, results, emit))) return;
    await this.loop(id, messages, emit, signal);
  }

  /** The model's turns: each response's tools run, their results go back, until it stops */
  private async loop(id: string, messages: Msg[], emit: (e: AssistantEvent) => void, signal?: AbortSignal): Promise<void> {
    const client = this.client;
    if (!client) throw new Error('The assistant needs ANTHROPIC_API_KEY in .env (https://github.com/basementuniverse/atelier/blob/main/docs/SETUP.md#anthropic).');
    const cfg = this.project.config().assistant;
    const tools = [...this.opts.host.tools, ...OWN_TOOLS].map(t => ({ ...t, eager_input_streaming: true }));
    const system = this.systemPrompt();
    let last = 0.05;
    for (let step = 0; step < cfg.maxSteps; step++) {
      const today = assistantSpendToday(this.project);
      if (today >= cfg.perDayUsd) {
        emit({ type: 'error', message: `The assistant has spent $${today.toFixed(2)} today, its cap (assistant.perDayUsd $${cfg.perDayUsd}): raise it on the Settings page, or carry on tomorrow.` });
        return emit({ type: 'done', stop: 'cap' });
      }
      assertBudget(this.project, 'anthropic', { amount: last, unit: 'usd', usd: last });
      const stream = client.beta.messages.stream(
        {
          model: cfg.model,
          max_tokens: 32000,
          betas: ['server-side-fallback-2026-07-01'],
          fallbacks: 'default',
          cache_control: { type: 'ephemeral' },
          thinking: { type: 'adaptive', display: 'summarized' },
          output_config: { effort: cfg.effort },
          system,
          tools,
          messages,
        },
        { signal }
      );
      stream.on('text', delta => emit({ type: 'text', text: delta }));
      stream.on('thinking', delta => emit({ type: 'thinking', text: delta }));
      let message: Anthropic.Beta.BetaMessage;
      try {
        message = await stream.finalMessage();
      } catch (e) {
        if (signal?.aborted) return emit({ type: 'done', stop: 'stopped' });
        throw e;
      }
      const cost = usageCost(message.model || cfg.model, message.usage);
      last = cost.usd ?? last;
      recordCost(this.project, { provider: 'anthropic', op: 'assistant', usage: cost });
      this.project.db().updateConversation(id, { addUsd: cost.usd ?? 0 });
      emit({ type: 'usage', usd: cost.usd ?? 0, total: this.project.db().conversation(id)!.usd });

      // the whole response goes back as it came (thinking blocks included)
      messages.push({ role: 'assistant', content: message.content as Anthropic.Beta.BetaContentBlockParam[] });
      this.project.db().updateConversation(id, { messages });
      if (message.stop_reason === 'refusal') {
        emit({ type: 'error', message: 'Claude declined to carry on with this. Try rewording it.' });
        return emit({ type: 'done', stop: 'refusal' });
      }
      if (message.stop_reason === 'pause_turn') continue;
      const uses = message.content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === 'tool_use').map(b => ({ id: b.id, name: b.name, input: (b.input ?? {}) as Record<string, unknown> }));
      if (!uses.length) return emit({ type: 'done', stop: message.stop_reason ?? 'end_turn' });
      if (message.stop_reason === 'max_tokens') {
        // a tool input cut off can still parse: never run it
        emit({ type: 'error', message: 'The reply ran out of room in the middle of a tool call, so it was not run. Ask again, more narrowly.' });
        const results: ResultBlock[] = uses.map(u => ({ type: 'tool_result', tool_use_id: u.id, is_error: true, content: 'Not run: the input was cut off (max_tokens).' }));
        messages.push({ role: 'user', content: results });
        this.project.db().updateConversation(id, { messages });
        return emit({ type: 'done', stop: 'max_tokens' });
      }
      if (!(await this.runTools(id, messages, uses, [], emit))) return;
    }
    emit({ type: 'error', message: `Stopped after ${cfg.maxSteps} steps (assistant.maxSteps). Say "carry on" to continue.` });
    emit({ type: 'done', stop: 'steps' });
  }

  /**
   * Run a response's tools in order. Returns false when one is waiting for the
   * user's approval (the turn is saved as pending), true once every result is
   * appended for the next request.
   */
  private async runTools(id: string, messages: Msg[], uses: ToolUse[], results: ResultBlock[], emit: (e: AssistantEvent) => void): Promise<boolean> {
    for (const use of uses) {
      const r = await this.runTool(use, false, emit);
      if (r.waiting) {
        // answer() runs this call, then the ones after it
        const pending: Pending = { toolUses: uses, results, waiting: r.waiting };
        this.project.db().updateConversation(id, { pending, messages });
        emit({ type: 'approval', waiting: r.waiting });
        emit({ type: 'done', stop: 'approval' });
        return false;
      }
      results.push(r.block);
    }
    messages.push({ role: 'user', content: results });
    this.project.db().updateConversation(id, { messages });
    return true;
  }

  /** One tool call: its result, or the paid call it stopped at */
  private async runTool(use: ToolUse, approved: boolean, emit: (e: AssistantEvent) => void): Promise<{ block: ResultBlock; waiting?: undefined } | { block?: undefined; waiting: Pending['waiting'] }> {
    if (!approved) emit({ type: 'tool', id: use.id, name: use.name, input: use.input });
    const done = (content: ResultContent[], isError: boolean) => {
      emit({ type: 'tool_result', id: use.id, name: use.name, isError, text: content.filter(c => c.type === 'text').map(c => (c as Anthropic.Beta.BetaTextBlockParam).text).join('\n'), images: imagesOf(content) });
      return { block: { type: 'tool_result' as const, tool_use_id: use.id, content, ...(isError ? { is_error: true } : {}) } };
    };
    try {
      if (use.name === 'open_page') {
        const route = String(use.input.route ?? '');
        if (!route.startsWith('#/')) return done([{ type: 'text', text: 'A route starts with #/' }], true);
        emit({ type: 'navigate', route });
        return done([{ type: 'text', text: `Opened ${route}.` }], false);
      }
      if (use.name === 'run_recipe') return await this.recipe(use, approved, done);
      const r = await this.opts.host.call(use.name, use.input, approved);
      if (r.gated.length && !approved) return { waiting: { id: use.id, name: use.name, input: use.input, kind: 'tool', calls: r.gated, estimate: this.estimateOf(r.gated) } };
      return done(r.content, r.isError);
    } catch (e) {
      return done([{ type: 'text', text: e instanceof Error ? e.message : String(e) }], true);
    }
  }

  private async recipe(use: ToolUse, approved: boolean, done: (c: ResultContent[], err: boolean) => { block: ResultBlock }) {
    const id = String(use.input.recipe ?? '');
    const r = RECIPES.find(x => x.id === id);
    if (!r) return done([{ type: 'text', text: `No recipe "${id}"` }], true);
    const template = typeof use.input.template === 'string' ? use.input.template : undefined;
    const { args } = parseArgs(r, template ? recipeArgs(this.project, id, template, (use.input.args ?? {}) as Record<string, unknown>) : (use.input.args ?? {}));
    const paid = !needsJudgement(this.project, r, args) && r.steps(this.project, args as never).some(s => s.paid);
    if (paid && !approved) {
      const e = r.estimate(this.project, args as never, p => this.providers.has(p));
      return { waiting: { id: use.id, name: use.name, input: use.input, kind: 'recipe' as const, calls: [], estimate: { usd: e.usd, text: `${r.title}: ${formatEstimate(e)}` } } };
    }
    const started = await startRecipe(this.project, this.providers, id, args, { note: typeof use.input.note === 'string' ? use.input.note : undefined });
    const text =
      started.kind === 'task'
        ? `Queued as task ${started.task.id} ("${started.task.title}", ${formatEstimate(started.estimate)}), since it needs judgement: open #/task/${started.task.id}, or a queue run does it.`
        : `Run ${started.run.id}: ${started.run.status}. ${started.run.log.map(l => `${l.step}: ${l.note ?? ''}`).join('; ')}`.trim();
    return done([{ type: 'text', text }], false);
  }

  /** What the paid calls a tool stopped at will cost: the provider's estimate, else the ledger's or list price for one job of that kind */
  private estimateOf(calls: SpendCall[]): { usd: number | null; text: string } {
    const parts: string[] = [];
    let usd: number | null = 0;
    for (const c of calls) {
      let e: Estimate;
      if (c.estimate?.usd != null) e = { provider: c.provider as never, amount: c.estimate.amount, unit: c.estimate.unit as never, usd: c.estimate.usd, basis: 'list', note: `${c.op} (${c.provider})` };
      else e = estimateWork(this.project, p => this.providers.has(p), { kind: c.kind as JobKind, count: 1, provider: c.provider as never, assetId: c.assetId });
      usd = usd == null || e.usd == null ? null : usd + e.usd;
      parts.push(`${c.op} on ${c.provider}${c.assetId ? ` for ${c.assetId}` : ''}: ${formatEstimate(e)}`);
    }
    return { usd, text: `${parts.join('; ')}. This is the first request it makes: one call can make more (a request per direction, say), each within your budgets.` };
  }

  // ---------------------------------------------------------------------------

  private require(id: string) {
    const conv = this.project.db().conversation(id);
    if (!conv) throw new Error(`No conversation ${id}`);
    return conv;
  }

  /** The page the user is on, as the start of their message */
  private contextText(c: PageContext): string {
    const lines: string[] = [];
    if (c.route) lines.push(`Page: ${c.route}`);
    if (c.assetId && this.project.hasAsset(c.assetId)) {
      const a = this.project.asset(c.assetId);
      lines.push(`Asset: ${a.id} (${a.kind}, ${a.canvas.width}×${a.canvas.height}, directions ${a.directions.join(' ')}, stage ${assetStage(this.project, a)})`);
      const notes = notesFor(this.project, a);
      if (notes.length) lines.push(`Standing notes: ${notes.map(n => n.text).join(' · ')}`);
      const steps = projectNextSteps(this.project, { assetId: a.id }).slice(0, 5);
      if (steps.length) lines.push(`Next steps: ${steps.map(s => `[${s.level}] ${s.text}`).join(' · ')}`);
    }
    if (c.frame?.animation) lines.push(`Viewer: ${c.frame.stage ?? 'frames'} ${c.frame.animation}/${c.frame.direction ?? ''}${c.frame.index ? ` frame ${c.frame.index}` : ''}`);
    if (c.marks?.length) lines.push(`Marks the user drew: ${c.marks.map(m => `#${m.id} ${m.type} at ${m.at}${m.note ? ` "${m.note}"` : ''}`).join('; ')}`);
    return `<page>\n${lines.join('\n') || 'No page context.'}\n</page>`;
  }

  /** Stable from call to call, so the tools and this stay cached */
  private systemPrompt(): Anthropic.Beta.BetaTextBlockParam[] {
    const playbook = readPlaybook();
    const name = this.project.config().name;
    return [
      {
        type: 'text',
        text: `You are the assistant inside Atelier's web app, for the game project "${name}". The user is looking at the app as they talk to you; each message starts with a <page> block saying where they are, which asset, the frame in the viewer and any marks they drew. Refer to what's on the page.

You can explain what's on screen, suggest what to do next (the next steps are rules Atelier keeps), fill in tasks and briefs (task_create), open pages (open_page), run recipes (run_recipe) and call Atelier's tools.

Spending: free tools run at once. When a call would spend money at a provider, the app stops it before anything is sent and shows the user the call with its estimate; you'll get the result once they approve, or word that they declined. So don't ask for permission in words before a paid call: make the call, and the app asks. Don't call a declined one again unless the user asks. Budgets apply as everywhere; if one refuses, say so.

Human steps (human_pick, human_review, human_mask …) make a request the user answers in this app: open its page with open_page and say what to do there, rather than waiting on job_wait. For an art review, qa_review gives you the sheets and the rubric; judge them, then record the findings with qa_review { findings, summary, by: 'assistant' }, which shows them on the asset's Overview tab with Fix this beside each.

Keep replies short and plain: the panel is narrow. Name pages by their routes (#/asset/<id>) so the user can follow them. Never show keys or secrets.

${this.opts.instructions}

The playbook (what testing taught):

${playbook}`,
      },
    ];
  }
}

function readPlaybook(): string {
  try {
    return fs.readFileSync(path.join(ATELIER_ROOT, 'docs', 'playbook.md'), 'utf8');
  } catch (e) {
    log(`assistant: no playbook (${e instanceof Error ? e.message : e})`);
    return '(missing)';
  }
}

function imagesOf(content: ResultContent[]): string[] {
  return content
    .filter((c): c is Anthropic.Beta.BetaImageBlockParam => c.type === 'image')
    .map(c => (c.source.type === 'base64' ? `data:${c.source.media_type};base64,${c.source.data}` : c.source.type === 'url' ? c.source.url : ''))
    .filter(Boolean);
}
