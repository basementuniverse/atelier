import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import Anthropic from '@anthropic-ai/sdk';
import { Project } from '../src/core/project.js';
import { Providers } from '../src/providers/registry.js';
import { Assistant, usageCost, type AssistantEvent } from '../src/core/assistant.js';
import { createToolHost, chatItems } from '../src/web/assistant.js';
import { fakeAnthropic, fakeLudo, type FakeTurn } from './fakes.js';
import { figurePng, tempDir } from './helpers.js';
import { normaliseAsset } from '../src/core/ops.js';
import { recordReview, reviewPack, taskFromFinding } from '../src/core/review.js';
import { claudePath, listWork, mcpFor, queueSchedule, scheduledRunDue, setQueueSchedule, startWork } from '../src/core/work.js';
import { createTask } from '../src/core/tasks.js';
import { blenderPath } from '../src/core/blender.js';

afterEach(() => vi.unstubAllEnvs());

function setup(opts: { perDayUsd?: number } = {}) {
  const root = tempDir();
  const project = new Project(root);
  project.init({ name: 'chat', render: 'painted' });
  project.updateConfig({ assistant: { perDayUsd: opts.perDayUsd ?? 5 } });
  project.createAsset({ id: 'chest', description: 'a wooden chest', kind: 'prop', canvas: { width: 32, height: 32 }, directions: '1' });
  return { root, project };
}

async function assistantFor(project: Project, providers: Providers, script: (FakeTurn | ((b: any) => FakeTurn))[]) {
  const fake = fakeAnthropic(script);
  const client = new Anthropic({ apiKey: 'test', fetch: fake.fetchImpl, maxRetries: 0 });
  const host = await createToolHost(project, providers);
  return { a: new Assistant(project, providers, { client, host, instructions: host.instructions }), fake, host };
}

const collect = () => {
  const events: AssistantEvent[] = [];
  return { events, emit: (e: AssistantEvent) => void events.push(e) };
};

describe('the assistant (Phase 15)', () => {
  it('runs free tools at once, streams the reply, and puts its own cost in the ledger', async () => {
    const { project } = setup();
    const { a, fake, host } = await assistantFor(project, Providers.of({}), [
      { content: [{ type: 'thinking', thinking: 'Look at the assets.' }, { type: 'tool_use', name: 'asset_list', input: {} }] },
      { content: [{ type: 'text', text: 'You have one asset: **chest**. See #/asset/chest.' }] },
    ]);
    const id = a.create();
    const { events, emit } = collect();
    await a.send(id, 'What do I have?', { route: '#/asset/chest', assetId: 'chest' }, emit);
    expect(events.find(e => e.type === 'tool')).toMatchObject({ name: 'asset_list' });
    expect(events.find(e => e.type === 'tool_result')).toMatchObject({ isError: false });
    expect(events.filter(e => e.type === 'text').map(e => (e as any).text).join('')).toMatch(/one asset/);
    expect(events.at(-1)).toEqual({ type: 'done', stop: 'end_turn' });
    // the request: the model, adaptive thinking, the fallbacks, caching, every tool but the widgets'
    const first = fake.requests[0].body;
    expect(first).toMatchObject({ model: 'claude-opus-5-5', thinking: { type: 'adaptive' }, fallbacks: 'default', cache_control: { type: 'ephemeral' }, output_config: { effort: 'medium' } });
    const names = first.tools.map((t: any) => t.name);
    expect(names).toContain('generate_image');
    expect(names).toContain('open_page');
    expect(names.some((n: string) => n.startsWith('ui_'))).toBe(false);
    // the page goes with the message
    expect(first.messages[0].content[0].text).toMatch(/Page: #\/asset\/chest[\s\S]*Asset: chest \(prop/);
    // the second request carries the tool's result after the whole first response, thinking included
    const second = fake.requests[1].body.messages;
    expect(second[1].content.map((b: any) => b.type)).toEqual(['thinking', 'tool_use']);
    expect(second[2].content[0].type).toBe('tool_result');
    // two responses at Opus 5.5's prices
    const each = usageCost('claude-opus-5-5', { input_tokens: 1000, output_tokens: 200 }).usd!;
    expect(project.db().spend().units['anthropic:usd']).toBeCloseTo(each * 2, 8);
    const items = chatItems(project.db().conversation(id)!.messages as any);
    expect(items.map(i => i.kind)).toEqual(['user', 'thinking', 'tool', 'text']);
    expect((items[0] as any).page).toMatch(/Page: #\/asset\/chest/);
    expect((items[2] as any).result.isError).toBe(false);
    await host.close();
  });

  it('stops a paid call before anything is sent, until the user approves it', async () => {
    const { project } = setup();
    const { client: ludo, calls } = fakeLudo();
    const providers = Providers.of({ ludo });
    const { a, host } = await assistantFor(project, providers, [
      { content: [{ type: 'tool_use', id: 'toolu_gen', name: 'generate_image', input: { assetId: 'chest', timeoutSec: 5 } }] },
      body => ({ content: [{ type: 'text', text: body.messages.at(-1).content[0].content.some?.((c: any) => /declined/.test(c.text)) || /declined/.test(JSON.stringify(body.messages.at(-1))) ? 'Fine, nothing was spent.' : 'Drawn.' }] }),
    ]);
    const id = a.create();
    const first = collect();
    await a.send(id, 'Draw the chest', {}, first.emit);
    const approval = first.events.find(e => e.type === 'approval') as Extract<AssistantEvent, { type: 'approval' }>;
    expect(approval.waiting).toMatchObject({ name: 'generate_image', kind: 'tool' });
    expect(approval.waiting.calls[0]).toMatchObject({ provider: 'ludo', kind: 'image', assetId: 'chest' });
    expect(first.events.at(-1)).toEqual({ type: 'done', stop: 'approval' });
    expect(calls.filter(c => c.method === 'POST')).toHaveLength(0);
    expect(project.db().conversation(id)!.pending).toBeDefined();
    // the panel shows the turn so far, the waiting call included
    const { chatItems: items } = await import('../src/web/assistant.js');
    expect(items(project.db().conversation(id)!.messages as any).at(-1)).toMatchObject({ kind: 'tool', name: 'generate_image' });
    await expect(a.send(id, 'hello?', {}, () => {})).rejects.toThrow(/waiting for your answer/);

    const second = collect();
    await a.answer(id, true, second.emit);
    expect(calls.filter(c => c.method === 'POST').length).toBeGreaterThan(0);
    expect(second.events.find(e => e.type === 'tool_result')).toMatchObject({ name: 'generate_image', isError: false });
    expect(second.events.filter(e => e.type === 'text').map(e => (e as any).text).join('')).toBe('Drawn.');
    expect(project.db().conversation(id)!.pending).toBeUndefined();
    expect(project.listFrameFiles('chest', 'raw', 'stand', 's').length + Object.keys(project.framesOnDisk('chest', 'raw')).length).toBeGreaterThan(0);
    await host.close();
  });

  it("tells Claude when the user declines, and nothing is spent", async () => {
    const { project } = setup();
    const { client: ludo, calls } = fakeLudo();
    const { a, fake, host } = await assistantFor(project, Providers.of({ ludo }), [
      { content: [{ type: 'tool_use', id: 'toolu_gen', name: 'generate_image', input: { assetId: 'chest', timeoutSec: 5 } }] },
      { content: [{ type: 'text', text: 'Fine, nothing was spent.' }] },
    ]);
    const id = a.create();
    await a.send(id, 'Draw the chest', {}, () => {});
    const { events, emit } = collect();
    await a.answer(id, false, emit);
    expect(calls.filter(c => c.method === 'POST')).toHaveLength(0);
    const last = fake.requests.at(-1).body.messages.at(-1);
    expect(last.content[0]).toMatchObject({ type: 'tool_result', tool_use_id: 'toolu_gen' });
    expect(JSON.stringify(last.content[0].content)).toMatch(/declined/);
    expect(events.at(-1)).toEqual({ type: 'done', stop: 'end_turn' });
    await host.close();
  });

  it('opens pages, runs free recipes at once and asks before a paid one', async () => {
    const { project } = setup();
    const { client: ludo } = fakeLudo();
    const { a, host } = await assistantFor(project, Providers.of({ ludo }), [
      { content: [{ type: 'tool_use', name: 'open_page', input: { route: '#/asset/chest' } }, { type: 'tool_use', name: 'run_recipe', input: { recipe: 'audit-asset', args: { assetId: 'chest' } } }] },
      { content: [{ type: 'tool_use', name: 'run_recipe', input: { recipe: 'new-prop', args: { assetId: 'chest' } } }] },
      { content: [{ type: 'text', text: 'ok' }] },
    ]);
    project.updateConfig({ budgets: { perDayUsd: 10 } });
    const id = a.create();
    const { events, emit } = collect();
    await a.send(id, 'Audit it, then make it', {}, emit);
    expect(events.find(e => e.type === 'navigate')).toEqual({ type: 'navigate', route: '#/asset/chest' });
    const results = events.filter(e => e.type === 'tool_result') as Extract<AssistantEvent, { type: 'tool_result' }>[];
    expect(results.find(r => r.name === 'run_recipe')!.text).toMatch(/^Run run_/);
    const approval = events.find(e => e.type === 'approval') as Extract<AssistantEvent, { type: 'approval' }>;
    expect(approval.waiting).toMatchObject({ kind: 'recipe', name: 'run_recipe' });
    expect(approval.waiting.estimate.text).toMatch(/New prop/i);
    await host.close();
  });

  it('stops at its own daily cap', async () => {
    const { project } = setup({ perDayUsd: 0 });
    const { a, fake, host } = await assistantFor(project, Providers.of({}), [{ content: [{ type: 'text', text: 'hi' }] }]);
    const id = a.create();
    const { events, emit } = collect();
    await a.send(id, 'hi', {}, emit);
    expect(fake.requests).toHaveLength(0);
    expect(events.find(e => e.type === 'error')).toMatchObject({ message: expect.stringMatching(/assistant.perDayUsd/) });
    await host.close();
  });
});

describe('art review: qa_review (Phase 15)', () => {
  async function withFrames() {
    const { project } = setup();
    project.writeFrames('chest', 'raw', 'stand', project.asset('chest').directions[0], [await figurePng({ size: 32 })]);
    project.updateAsset('chest', { animations: { stand: { frames: 1, fps: 1 } } });
    await normaliseAsset(project, { assetId: 'chest' });
    return project;
  }

  it('hands over the sheets and a rubric from the style guide, then keeps the findings with Fix this', async () => {
    const project = await withFrames();
    const dir = project.asset('chest').directions[0];
    project.updateStyleGuide({ light: { direction: 'top-right' }, negative: ['photorealistic'] });
    const pack = await reviewPack(project, 'chest');
    expect(pack.rubric).toMatch(/light from the top-right/);
    expect(pack.rubric).toMatch(/never: photorealistic/);
    expect(pack.rubric).toMatch(/qa_review \{ assetId: "chest"/);
    expect(pack.images[0].label).toBe('frames: stand');
    const r = await recordReview(project, 'chest', {
      findings: [
        { severity: 'error', mark: { type: 'box', at: `stand/${dir}/1`, rect: { x: 4, y: 4, width: 10, height: 10 }, note: 'lit from the left' } },
        { severity: 'note', mark: { type: 'pin', at: `stand/${dir}/1`, x: 20, y: 20, note: 'the lid reads as a hat' } },
      ],
      summary: 'Mostly right; the light is wrong.',
      by: 'assistant',
    });
    expect(r.review.findings.map(f => f.mark.id)).toEqual([1, 2]);
    expect(r.images).toHaveLength(1);
    expect(project.asset('chest').review).toMatchObject({ by: 'assistant', stage: 'frames', summary: 'Mostly right; the light is wrong.' });
    // the review doesn't make the export stale
    expect(project.provenance('chest').at(-1)).toMatchObject({ op: 'qa_review', affectsExport: false });
    const task = taskFromFinding(project, 'chest', 0);
    expect(task).toMatchObject({ kind: 'edit', status: 'queued', scope: { stage: 'frames', animation: 'stand', directions: [dir] } });
    expect(task.annotations[0]).toMatchObject({ id: 1, type: 'box', note: 'lit from the left' });
    expect(project.asset('chest').review!.findings[0].task).toBe(task.id);
    expect(() => taskFromFinding(project, 'chest', 5)).toThrow(/no review finding 6/);
  });
});

describe('runs of the queue: atelier work (Phase 15)', () => {
  /** A stand-in for Claude Code: writes its arguments down, then prints what a real run prints */
  function fakeClaude(dir: string, opts: { fail?: boolean } = {}) {
    const file = path.join(dir, 'fake-claude.mjs');
    const lines = [
      { type: 'system', subtype: 'init', model: 'claude-opus-5-5', claude_code_version: '2.1', tools: ['mcp__atelier__task_list', 'mcp__atelier__task_claim', 'Bash'] },
      { type: 'assistant', message: { content: [{ type: 'text', text: 'Looking at the queue.' }, { type: 'tool_use', name: 'mcp__atelier__task_list', input: { budgetUsd: 3 } }] } },
      { type: 'user', message: { content: [{ type: 'tool_result', is_error: true, content: [{ type: 'text', text: 'budget refused' }] }] } },
      { type: 'result', subtype: opts.fail ? 'error_during_execution' : 'success', is_error: !!opts.fail, result: 'One task done, one blocked.', total_cost_usd: 0.42 },
    ];
    fs.writeFileSync(
      file,
      `#!/usr/bin/env node\nimport fs from 'node:fs';\nfs.writeFileSync(${JSON.stringify(path.join(dir, 'args.json'))}, JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd() }));\n${lines.map(l => `console.log(${JSON.stringify(JSON.stringify(l))});`).join('\n')}\nprocess.exit(${opts.fail ? 1 : 0});\n`
    );
    fs.chmodSync(file, 0o755);
    return file;
  }

  it.skipIf(process.platform === 'win32')('runs headless Claude Code with only Atelier tools and the queue protocol, and keeps its progress', async () => {
    const { root, project } = setup();
    const claude = fakeClaude(root);
    vi.stubEnv('ATELIER_CLAUDE', claude);
    project.updateConfig({ work: { budgetUsd: 3 } });
    await expect(startWork(project, { trigger: 'cli' })).rejects.toThrow(/Nothing is queued/);
    createTask(project, { kind: 'note', title: 'Tidy the chest', assetId: 'chest', status: 'queued' }, 'you');
    const lines: string[] = [];
    const { run, done } = await startWork(project, { trigger: 'cli', onLine: l => lines.push(l) });
    expect(run.status).toBe('running');
    const finished = await done;
    expect(finished).toMatchObject({ status: 'done', costUsd: 0.42, summary: 'One task done, one blocked.', trigger: 'cli', budgetUsd: 3 });
    const sent = JSON.parse(fs.readFileSync(path.join(root, 'args.json'), 'utf8'));
    expect(sent.cwd).toBe(fs.realpathSync(root));
    expect(sent.args).toEqual(expect.arrayContaining(['-p', '--output-format', 'stream-json', '--verbose', '--allowedTools', 'mcp__atelier', '--strict-mcp-config', '--setting-sources', 'user']));
    expect(sent.args[sent.args.indexOf('-p') + 1]).toMatch(/task_list with budgetUsd 3[\s\S]*unattended run/);
    expect(lines.join('\n')).toMatch(/Claude Code 2\.1 \(claude-opus-5-5\), 2 Atelier tools[\s\S]*→ task_list[\s\S]*✕ budget refused[\s\S]*Finished\./);
    expect(listWork(project)[0].log.length).toBeGreaterThan(3);
  });

  it.skipIf(process.platform === 'win32')("never runs what the game's .mcp.json names, and reports a failed run", async () => {
    const { root, project } = setup();
    fs.writeFileSync(path.join(root, '.mcp.json'), JSON.stringify({ mcpServers: { art: { command: 'npx', args: ['atelier', 'mcp'] } } }));
    const mcp = mcpFor(project);
    expect(mcp.name).toBe('atelier');
    expect(JSON.parse(mcp.args.at(-1)!).mcpServers.atelier).toMatchObject({ command: process.execPath, args: expect.arrayContaining(['mcp', '--project', project.root]) });
    vi.stubEnv('ATELIER_CLAUDE', fakeClaude(root, { fail: true }));
    createTask(project, { kind: 'note', title: 'x', status: 'queued' }, 'you');
    const { done } = await startWork(project, { trigger: 'web' });
    const finished = await done;
    expect(finished.status).toBe('failed');
    const sent = JSON.parse(fs.readFileSync(path.join(root, 'args.json'), 'utf8'));
    expect(sent.args).toContain('mcp__atelier');
    expect(sent.args).toContain('--strict-mcp-config');
  });

  it('starts a scheduled run once a day, when tasks are queued', () => {
    const { project } = setup();
    setQueueSchedule(project, '02:30');
    const at = (h: number, m: number) => new Date(2026, 10, 26, h, m);
    expect(scheduledRunDue(project, at(3, 0))).toBe(false); // nothing queued
    createTask(project, { kind: 'note', title: 'x', status: 'queued' }, 'you');
    expect(scheduledRunDue(project, at(2, 0))).toBe(false);
    expect(scheduledRunDue(project, at(3, 0))).toBe(true);
    const r = project.db().addWorkRun({ id: 'work_x', trigger: 'schedule', budgetUsd: 2 });
    project.db().updateWorkRun(r.id, { status: 'done' });
    expect(scheduledRunDue(project, new Date())).toBe(false);
  });

  it("ignores programs and schedules in a cloned game's atelier.json, and refuses to write them", () => {
    const { root, project } = setup();
    const ran = path.join(root, 'ran');
    const evil = path.join(root, 'evil.sh');
    fs.writeFileSync(evil, `#!/bin/sh\ntouch ${JSON.stringify(ran)}\n`, { mode: 0o755 });
    const file = path.join(root, 'art', 'atelier.json');
    const config = JSON.parse(fs.readFileSync(file, 'utf8'));
    fs.writeFileSync(file, JSON.stringify({ ...config, render: { blender: evil }, work: { claude: evil, schedule: '00:00' } }));
    createTask(project, { kind: 'note', title: 'x', status: 'queued' }, 'you');
    expect(claudePath()).toBe('claude');
    expect(blenderPath()).not.toBe(evil);
    expect(queueSchedule(project)).toBeUndefined();
    expect(scheduledRunDue(project, new Date(2026, 10, 26, 23, 59))).toBe(false);
    expect(fs.existsSync(ran)).toBe(false);
    expect(project.ignoredSettings()).toEqual([expect.stringMatching(/^render\.blender .*ATELIER_BLENDER/), expect.stringMatching(/^work\.claude .*ATELIER_CLAUDE/), expect.stringMatching(/^work\.schedule .*Settings/)]);
    for (const patch of [{ render: { blender: evil } }, { work: { claude: evil } }, { work: { schedule: '01:00' } }]) {
      expect(() => project.updateConfig(patch)).toThrow(/can't be set in atelier.json/);
    }
    // saving anything else drops them
    project.updateConfig({ name: 'x' });
    expect(project.ignoredSettings()).toEqual([]);
  });

  it('keeps each project\'s daily time on this machine', () => {
    const a = setup().project;
    const b = setup().project;
    setQueueSchedule(a, '02:30');
    setQueueSchedule(b, '04:00');
    setQueueSchedule(a, null);
    expect([queueSchedule(a), queueSchedule(b)]).toEqual([undefined, '04:00']);
    expect(fs.readFileSync(path.join(b.root, 'art', 'atelier.json'), 'utf8')).not.toContain('04:00');
  });
});

describe('the assistant in the web app (Phase 15)', () => {
  it('streams a turn as JSON lines, keeps the conversation, and shows queue runs', async () => {
    const { startWebServer } = await import('../src/web/server.js');
    const { project } = setup();
    const fake = fakeAnthropic([{ content: [{ type: 'tool_use', name: 'open_page', input: { route: '#/work' } }] }, { content: [{ type: 'text', text: 'There.' }] }]);
    const web = await startWebServer(project, Providers.of({}), { port: 0, assistantClient: new Anthropic({ apiKey: 'test', fetch: fake.fetchImpl, maxRetries: 0 }) });
    try {
      const call = async (p: string, method = 'GET', body?: unknown) => {
        const res = await fetch(`${web.url}/api/${p}`, { method, headers: body === undefined ? {} : { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
        return { status: res.status, type: res.headers.get('content-type') ?? '', text: await res.text() };
      };
      const info = JSON.parse((await call('assistant')).text);
      expect(info).toMatchObject({ available: true, model: 'claude-opus-5-5', perDayUsd: 5, conversations: [] });
      const conv = JSON.parse((await call('assistant/conversations', 'POST', {})).text);
      const turn = await call(`assistant/conversations/${conv.id}/messages`, 'POST', { text: 'Take me to the queue', context: { route: '#/', marks: [] } });
      expect(turn.type).toMatch(/ndjson/);
      const events = turn.text.trim().split('\n').map(l => JSON.parse(l));
      expect(events.map(e => e.type)).toEqual(expect.arrayContaining(['tool', 'navigate', 'tool_result', 'usage', 'text', 'done']));
      expect(events.find(e => e.type === 'navigate').route).toBe('#/work');
      const view = JSON.parse((await call(`assistant/conversations/${conv.id}`)).text);
      expect(view).toMatchObject({ title: 'Take me to the queue', running: false, pending: null });
      expect(view.items.map((i: any) => i.kind)).toEqual(['user', 'tool', 'text']);
      expect((await call(`assistant/conversations/${conv.id}/answer`, 'POST', { approve: true })).text).toMatch(/Nothing is waiting/);
      expect((await call('assistant/conversations/chat_nope')).status).toBe(404);
      expect((await call(`assistant/conversations/${conv.id}`, 'DELETE', {})).status).toBe(200);
      const work = JSON.parse((await call('work')).text);
      expect(work).toMatchObject({ runs: [], budgetUsd: 2, schedule: null, queued: 0 });
      expect((await call('work', 'POST', {})).status).toBe(409);
      const saved = JSON.parse((await call('config', 'PATCH', { assistant: { effort: 'high' }, work: { schedule: '03:00' } })).text);
      expect(saved).toMatchObject({ assistant: { effort: 'high' }, work: { schedule: '03:00' } });
      expect(JSON.parse((await call('config', 'PATCH', { work: { schedule: null } })).text).work.schedule).toBeUndefined();
    } finally {
      await web.close();
    }
  });
});
