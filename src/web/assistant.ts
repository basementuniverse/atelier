import type http from 'node:http';
import { z } from 'zod';
import type Anthropic from '@anthropic-ai/sdk';
import type { Project, SpendCall } from '../core/project.js';
import type { Providers } from '../providers/registry.js';
import { Assistant, assistantKey, assistantSpendToday, SpendApprovalNeeded, type AssistantEvent, type Pending, type ToolHost } from '../core/assistant.js';
import { log } from '../core/env.js';

/**
 * The assistant's side of the web server (SPEC §12 Phase 15): Atelier's own
 * tools in this process, through an MCP client, with runOp's spend gate set
 * so a paid call waits for the panel; the conversation routes; and the
 * streamed turns, one JSON event per line.
 */

type ResultContent = Anthropic.Beta.BetaTextBlockParam | Anthropic.Beta.BetaImageBlockParam;

/** Tools the assistant doesn't get: the widgets' own, and the web app's URL (it is the web app) */
const HIDDEN = /^(ui_.*|web_app)$/;
/** A tool call may wait on providers for a long time (timeoutSec): the MCP client's own timeout is a minute */
const CALL_TIMEOUT_MS = 60 * 60 * 1000;
const MAX_IMAGES = 6;
const MAX_IMAGE_BASE64 = 4_500_000;

/** Atelier's MCP server in this process, its tools listed once, calls one at a time */
export async function createToolHost(project: Project, providers: Providers): Promise<ToolHost & { instructions: string; close: () => Promise<void> }> {
  const [{ createServer, INSTRUCTIONS }, { Client }, { InMemoryTransport }] = await Promise.all([
    import('../mcp/server.js'),
    import('@modelcontextprotocol/sdk/client/index.js'),
    import('@modelcontextprotocol/sdk/inMemory.js'),
  ]);
  let approved = false;
  let gated: SpendCall[] = [];
  const server = createServer(project.root, {
    providers,
    spendGate: call => {
      if (approved) return;
      gated.push(call);
      throw new SpendApprovalNeeded(call);
    },
  });
  const client = new Client({ name: 'atelier-assistant', version: '1' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  const listed = await client.listTools();
  const tools = listed.tools
    .filter(t => !HIDDEN.test(t.name))
    .map(t => {
      const { $schema: _schema, ...schema } = t.inputSchema as Record<string, unknown>;
      return { name: t.name, description: t.description ?? t.title ?? t.name, input_schema: schema as Anthropic.Beta.BetaTool.InputSchema };
    });
  let chain: Promise<unknown> = Promise.resolve();
  return {
    tools,
    instructions: INSTRUCTIONS,
    call(name, args, ok) {
      const run = chain.then(async () => {
        approved = ok;
        gated = [];
        try {
          const r = await client.callTool({ name, arguments: args }, undefined, { timeout: CALL_TIMEOUT_MS, resetTimeoutOnProgress: true });
          return { content: resultContent(r.content as McpContent[]), isError: !!r.isError, gated: [...gated] };
        } finally {
          approved = false;
        }
      });
      chain = run.catch(() => undefined);
      return run;
    },
    close: () => client.close(),
  };
}

type McpContent =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mimeType: string }
  | { type: 'resource_link'; uri: string; name?: string }
  | { type: 'resource'; resource: { uri: string; text?: string } }
  | { type: string };

/** An MCP tool result as the API takes it: text, and the first few images */
function resultContent(content: McpContent[] = []): ResultContent[] {
  const out: ResultContent[] = [];
  let images = 0;
  for (const c of content) {
    if (c.type === 'text') out.push({ type: 'text', text: (c as { text: string }).text || '(empty)' });
    else if (c.type === 'image') {
      const img = c as { data: string; mimeType: string };
      const type = img.mimeType as 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp';
      if (images >= MAX_IMAGES || img.data.length > MAX_IMAGE_BASE64 || !['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(type)) {
        out.push({ type: 'text', text: `(an image left out: ${images >= MAX_IMAGES ? `only the first ${MAX_IMAGES} are shown` : 'too large or not a picture'})` });
        continue;
      }
      images++;
      out.push({ type: 'image', source: { type: 'base64', media_type: type, data: img.data } });
    } else if (c.type === 'resource_link') out.push({ type: 'text', text: `Link: ${(c as { uri: string }).uri}` });
    else if (c.type === 'resource') out.push({ type: 'text', text: (c as { resource: { text?: string; uri: string } }).resource.text ?? (c as { resource: { uri: string } }).resource.uri });
  }
  return out.length ? out : [{ type: 'text', text: '(no output)' }];
}

// -----------------------------------------------------------------------------
// Routes
// -----------------------------------------------------------------------------

/** What the panel shows of a conversation: the messages as items, tool results beside their calls */
export type ChatItem =
  | { kind: 'user'; text: string; page?: string }
  | { kind: 'text'; text: string }
  | { kind: 'thinking'; text: string }
  | { kind: 'tool'; id: string; name: string; input: unknown; result?: { isError: boolean; text: string; images: string[] } };

export function chatItems(messages: Anthropic.Beta.BetaMessageParam[]): ChatItem[] {
  const items: ChatItem[] = [];
  const tools = new Map<string, Extract<ChatItem, { kind: 'tool' }>>();
  for (const m of messages) {
    const blocks = typeof m.content === 'string' ? [{ type: 'text' as const, text: m.content }] : (m.content ?? []);
    if (m.role === 'user') {
      const texts = blocks.filter((b): b is Anthropic.Beta.BetaTextBlockParam => b.type === 'text').map(b => b.text);
      for (const b of blocks) {
        if (b.type !== 'tool_result') continue;
        const t = tools.get(b.tool_use_id);
        if (!t) continue;
        const content = typeof b.content === 'string' ? [{ type: 'text' as const, text: b.content }] : ((b.content ?? []) as ResultContent[]);
        t.result = {
          isError: !!b.is_error,
          text: content.filter(c => c.type === 'text').map(c => (c as Anthropic.Beta.BetaTextBlockParam).text).join('\n'),
          images: content.filter(c => c.type === 'image').map(c => {
            const s = (c as Anthropic.Beta.BetaImageBlockParam).source;
            return s.type === 'base64' ? `data:${s.media_type};base64,${s.data}` : s.type === 'url' ? s.url : '';
          }),
        };
      }
      if (texts.length) {
        const page = texts.find(t => t.startsWith('<page>'));
        items.push({ kind: 'user', text: texts.filter(t => !t.startsWith('<page>')).join('\n'), page: page?.replace(/^<page>\n?|\n?<\/page>$/g, '') });
      }
      continue;
    }
    for (const b of blocks) {
      if (b.type === 'text' && b.text.trim()) items.push({ kind: 'text', text: b.text });
      else if (b.type === 'thinking' && b.thinking.trim()) items.push({ kind: 'thinking', text: b.thinking });
      else if (b.type === 'tool_use') {
        const t = { kind: 'tool' as const, id: b.id, name: b.name, input: b.input };
        tools.set(b.id, t);
        items.push(t);
      }
    }
  }
  return items;
}

const PageContextBody = z.object({
  route: z.string().max(500).optional(),
  assetId: z.string().max(200).optional(),
  frame: z.object({ stage: z.string().optional(), animation: z.string().optional(), direction: z.string().optional(), index: z.number().int().optional() }).optional(),
  marks: z.array(z.object({ id: z.number(), type: z.string(), at: z.string(), note: z.string().optional() })).max(50).optional(),
});

export type AssistantRoutes = {
  /** the streamed routes: true when this request was one (and is answered) */
  stream(method: string, parts: string[], body: unknown, res: http.ServerResponse): Promise<boolean>;
  json(method: string, parts: string[], body: unknown): Promise<unknown>;
  close(): Promise<void>;
};

export function assistantRoutes(project: Project, providers: Providers, opts: { client?: Anthropic } = {}): AssistantRoutes {
  let host: ReturnType<typeof createToolHost> | undefined;
  let assistant: Promise<Assistant> | undefined;
  const get = () =>
    (assistant ??= (async () => {
      host ??= createToolHost(project, providers);
      const h = await host;
      return new Assistant(project, providers, { client: opts.client, host: h, instructions: h.instructions });
    })());
  /** turns under way, by conversation, so Stop can end one */
  const running = new Map<string, AbortController>();

  const view = (id: string) => {
    const conv = project.db().conversation(id);
    if (!conv) throw Object.assign(new Error(`No conversation ${id}`), { status: 404 });
    const pending = conv.pending as Pending | undefined;
    // a turn waiting for an answer holds the results of its calls so far aside: show them too
    const messages = conv.messages as Anthropic.Beta.BetaMessageParam[];
    const shown = pending?.results.length ? [...messages, { role: 'user' as const, content: pending.results }] : messages;
    return { id: conv.id, title: conv.title, usd: conv.usd, running: running.has(id), pending: pending?.waiting ?? null, items: chatItems(shown) };
  };

  return {
    async stream(method, parts, body, res) {
      const [resource, conversations, id, action] = parts;
      if (resource !== 'assistant' || conversations !== 'conversations' || !id || method !== 'POST' || !['messages', 'answer'].includes(action)) return false;
      if (running.has(id)) {
        res.writeHead(409, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: 'Claude is still answering in this conversation: wait, or press Stop.' }));
        return true;
      }
      const a = await get();
      if (!a.available) {
        res.writeHead(409, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: 'The assistant needs ANTHROPIC_API_KEY in .env (https://github.com/basementuniverse/atelier/blob/main/docs/SETUP.md#anthropic).' }));
        return true;
      }
      const message = action === 'messages' ? z.object({ text: z.string().min(1).max(20000), context: PageContextBody.default({}) }).parse(body) : undefined;
      const answer = action === 'answer' ? z.object({ approve: z.boolean() }).parse(body) : undefined;
      const abort = new AbortController();
      running.set(id, abort);
      res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
      res.on('close', () => {
        if (!res.writableFinished) abort.abort();
      });
      const emit = (e: AssistantEvent) => {
        if (!res.writableEnded) res.write(JSON.stringify(e) + '\n');
      };
      try {
        if (message) await a.send(id, message.text, message.context, emit, abort.signal);
        else await a.answer(id, answer!.approve, emit, abort.signal);
      } catch (e) {
        const text = e instanceof Error ? e.message : String(e);
        log('assistant:', text);
        emit({ type: 'error', message: text });
        emit({ type: 'done', stop: 'error' });
      } finally {
        running.delete(id);
        res.end();
      }
      return true;
    },

    async json(method, parts, body) {
      const [conversations, id, action] = parts;
      const cfg = project.config().assistant;
      if (!conversations && method === 'GET') {
        return {
          available: !!(opts.client ?? assistantKey()),
          model: cfg.model,
          effort: cfg.effort,
          perDayUsd: cfg.perDayUsd,
          spentToday: assistantSpendToday(project),
          conversations: project.db().conversations(),
        };
      }
      if (conversations !== 'conversations') return undefined;
      if (!id && method === 'POST') return view((await get()).create());
      if (id && !action && method === 'GET') return view(id);
      if (id && !action && method === 'DELETE') {
        running.get(id)?.abort();
        project.db().deleteConversation(id);
        return { deleted: id };
      }
      if (id && action === 'stop' && method === 'POST') {
        running.get(id)?.abort();
        return view(id);
      }
      void body;
      return undefined;
    },

    async close() {
      for (const a of running.values()) a.abort();
      await (await host?.catch(() => undefined))?.close();
    },
  };
}
