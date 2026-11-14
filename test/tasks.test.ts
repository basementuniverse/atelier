import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Project } from '../src/core/project.js';
import { Providers } from '../src/providers/registry.js';
import { generateImage } from '../src/core/generate.js';
import { importFrames, normaliseAsset } from '../src/core/ops.js';
import { assertBudget, BudgetError, budgetStatus, recordCost } from '../src/core/costs.js';
import { createReviewRequest, submitRequest, waitForRequest } from '../src/core/human.js';
import {
  acceptTask,
  addReference,
  answerTask,
  cancelTask,
  claimTask,
  completeTask,
  createTask,
  editTask,
  listTasks,
  mutate,
  queueTask,
  readTask,
  reopenTask,
  reorderTasks,
  TaskConflictError,
  updateTask,
} from '../src/core/tasks.js';
import { estimateTask, formatEstimate } from '../src/core/estimate.js';
import { beforeAfterSheet, taskImages } from '../src/core/taskview.js';
import { createServer } from '../src/mcp/server.js';
import { startWebServer, type WebServer } from '../src/web/server.js';
import { blank, encode, imageSize } from '../src/image/raw.js';
import { fillRect, tempDir, walkFrames } from './helpers.js';
import { fakeLudo } from './fakes.js';

const servers: WebServer[] = [];
afterEach(async () => {
  while (servers.length) await servers.pop()!.close();
});

/** A painted project with a 4-way hero walking (imported, normalised) and a fake Ludo at 2 credits a call, $0.05 a credit */
async function setup() {
  const project = new Project(tempDir());
  project.init({ name: 'tasks', render: 'painted' });
  project.updateConfig({ budgets: { usdPerUnit: { 'ludo:credits': 0.05 } }, web: { port: 0 } });
  project.createAsset({ id: 'hero', description: 'fox', canvas: { width: 32, height: 32 }, directions: '4', animations: { walk: { frames: 4 } } });
  const frames = await walkFrames(4, 32);
  fs.mkdirSync(path.join(project.root, 'in'));
  frames.forEach((b, i) => fs.writeFileSync(path.join(project.root, 'in', `${i}.png`), b));
  for (const direction of ['s', 'w', 'n']) {
    await importFrames(project, { assetId: 'hero', animation: 'walk', direction, files: frames.map((_, i) => `in/${i}.png`) });
  }
  await normaliseAsset(project, { assetId: 'hero' });
  const ludo = fakeLudo();
  const providers = Providers.of({ ludo: ludo.client });
  return { project, providers, ludo };
}

const has = (providers: Providers) => (p: Parameters<Providers['has']>[0]) => providers.has(p);

describe('task files', () => {
  it('creates tasks at the end of the queue and lists them in order', async () => {
    const { project } = await setup();
    const a = createTask(project, { kind: 'regenerate', title: 'Redo the walk', assetId: 'hero', scope: { stage: 'frames', animation: 'walk' }, status: 'queued' }, 'you');
    const b = createTask(project, { kind: 'note', title: 'Something else', status: 'queued' }, 'you');
    const c = createTask(project, { kind: 'animate', title: 'Add an idle', assetId: 'hero' }, 'claude');
    expect(c.status).toBe('draft');
    expect(listTasks(project).map(t => t.id)).toEqual([a.id, b.id, c.id]);
    reorderTasks(project, [b.id, a.id]);
    expect(listTasks(project, { status: ['queued'] }).map(t => t.id)).toEqual([b.id, a.id]);
    expect(fs.existsSync(path.join(project.art, 'tasks', a.id, 'task.json'))).toBe(true);
    // provenance knows a task was written, and leaves the export alone
    const e = project.provenance('hero').find(x => x.op === 'task_create')!;
    expect(e).toMatchObject({ task: a.id, affectsExport: false });
  });

  it('refuses a write based on an older rev, and bad scopes', async () => {
    const { project } = await setup();
    const t = createTask(project, { kind: 'edit', title: 'x', assetId: 'hero' }, 'you');
    const edited = editTask(project, t.id, { instructions: 'staff in the right hand' }, t.rev);
    expect(edited.rev).toBe(t.rev + 1);
    expect(() => editTask(project, t.id, { instructions: 'stale' }, t.rev)).toThrow(TaskConflictError);
    expect(() => createTask(project, { kind: 'edit', title: 'x', assetId: 'hero', scope: { stage: 'frames', directions: ['ne'] } }, 'you')).toThrow(/no direction ne/);
    expect(() => createTask(project, { kind: 'edit', title: 'x', assetId: 'nobody' }, 'you')).toThrow(/No asset/);
    expect(() => createTask(project, { kind: 'edit', title: 'x', dependsOn: ['tsk_missing'] }, 'you')).toThrow(/no task/);
    // no temp files left behind
    expect(fs.readdirSync(project.taskDir(t.id)).filter(f => f.endsWith('.tmp'))).toEqual([]);
  });

  it('saves references dropped onto a task', async () => {
    const { project } = await setup();
    const t = createTask(project, { kind: 'brief', title: 'A goblin' }, 'you');
    const png = await encode(blank(8, 8));
    const r = addReference(project, t.id, { name: 'Concept Art!.png', data: `data:image/png;base64,${png.toString('base64')}` });
    const again = addReference(project, t.id, { name: 'Concept Art!.png', data: `data:image/png;base64,${png.toString('base64')}` });
    expect(r.attachments.references).toEqual(['refs/Concept-Art.png']);
    expect(again.attachments.references).toEqual(['refs/Concept-Art.png', 'refs/Concept-Art-2.png']);
    expect(() => addReference(project, t.id, { name: 'x', data: 'data:text/plain;base64,aGk=' })).toThrow(/data URL/);
  });
});

describe('claims, tagging and results', () => {
  it('claims, tags the generations and spend, and hands back a result', async () => {
    const { project, providers } = await setup();
    const t = createTask(project, { kind: 'regenerate', title: 'Front still', assetId: 'hero', scope: { stage: 'raw', animation: 'stand', directions: ['s'] }, status: 'queued' }, 'you');
    // something to have a baseline from
    await generateImage(project, providers, { assetId: 'hero', timeoutSec: 5 });
    const { task } = claimTask(project, t.id);
    expect(task.status).toBe('claimed');
    expect(task.claim?.pid).toBe(process.pid);
    expect(Object.keys(task.baseline ?? {})).toEqual(['stand/s']);
    // the claimed frames were snapshotted
    expect(fs.readdirSync(path.join(project.snapshotDir(t.id), 'stand', 's'))).toEqual(['0001.png']);
    // the brief can't change while Claude holds it
    expect(() => editTask(project, t.id, { instructions: 'x' })).toThrow(/can only be edited/);

    await generateImage(project, providers, { assetId: 'hero', timeoutSec: 5 });
    const gen = project.provenance('hero').filter(e => e.provider).at(-1)!;
    expect(gen.task).toBe(t.id);
    const rows = project.db().ledger({ task: t.id });
    expect(rows.length).toBe(1);
    // a person's edit in the web app isn't Claude's work
    project.editAsset('hero', { status: 'approved' }, 'web_edit');
    expect(project.provenance('hero').at(-1)!.task).toBeUndefined();

    const done = completeTask(project, t.id, { summary: 'Redrew the front still.' });
    expect(done.status).toBe('review');
    expect(done.claim).toBeUndefined();
    expect(done.result).toMatchObject({ summary: 'Redrew the front still.', generations: [gen.id] });
    expect(done.result!.usd).toBeCloseTo(0.1);
    expect(await beforeAfterSheet(project, done)).toBeInstanceOf(Buffer);
    // nothing after the claim is let go gets tagged
    await generateImage(project, providers, { assetId: 'hero', timeoutSec: 5 });
    expect(project.provenance('hero').filter(e => e.provider).at(-1)!.task).toBeUndefined();

    expect(acceptTask(project, t.id).status).toBe('done');
    const reopened = reopenTask(project, t.id, 'Bigger ears');
    expect(reopened.status).toBe('queued');
    expect(reopened.thread.at(-1)).toMatchObject({ from: 'you', kind: 'reopen', text: 'Bigger ears' });
    // claimed again in a second run
    const second = claimTask(new Project(project.root), t.id);
    expect(second.task.status).toBe('claimed');
  });

  it('refuses a claim held by a live session, takes over a dead one, and waits for dependencies', async () => {
    const { project } = await setup();
    const first = createTask(project, { kind: 'note', title: 'First', status: 'queued' }, 'you');
    const second = createTask(project, { kind: 'note', title: 'Second', status: 'queued', dependsOn: [first.id] }, 'you');
    expect(() => claimTask(project, second.id)).toThrow(/depends on/);
    claimTask(project, first.id);
    const other = new Project(project.root);
    expect(() => claimTask(other, first.id)).toThrow(/another running session/);
    // a session whose process has gone
    mutate(project, first.id, t => void (t.claim = { session: 'ses_gone', pid: 2 ** 22 + 12345, at: new Date().toISOString() }));
    const taken = claimTask(other, first.id);
    expect(taken.warnings.join()).toMatch(/taken over/);
    completeTask(other, first.id, { summary: 'done' });
    expect(claimTask(other, second.id).task.status).toBe('claimed');
    expect(() => claimTask(other, createTask(project, { kind: 'note', title: 'd' }, 'claude').id)).toThrow(/hasn't queued it/);
  });

  it('blocks with a question, and an answer queues it again', async () => {
    const { project } = await setup();
    const t = createTask(project, { kind: 'edit', title: 'Staff', assetId: 'hero', status: 'queued' }, 'you');
    claimTask(project, t.id);
    const blocked = updateTask(project, t.id, { block: 'Which hand holds the staff?' });
    expect(blocked.status).toBe('blocked');
    expect(blocked.claim).toBeUndefined();
    expect(project.taskFor('hero')).toBeUndefined();
    const answered = answerTask(project, t.id, 'The right one');
    expect(answered.status).toBe('queued');
    expect(answered.thread.map(m => m.kind)).toEqual(['question', 'answer']);
    claimTask(project, t.id);
    expect(updateTask(project, t.id, { release: true }).status).toBe('queued');
    expect(() => updateTask(project, t.id, { plan: 'x' })).toThrow(/claim it/);
    expect(cancelTask(project, t.id, 'you').status).toBe('cancelled');
    expect(() => queueTask(project, t.id)).toThrow(/only a draft or a blocked/);
  });
});

describe('budgets that outlast a process', () => {
  it('caps spend per day across sessions', async () => {
    const { project } = await setup();
    project.updateConfig({ budgets: { perDayUsd: 1, perDayUnits: { 'ludo:credits': 30 } } });
    recordCost(project, { provider: 'openai', op: 'generate_image', usage: { amount: 0.8, unit: 'usd', usd: 0.8 } });
    const next = new Project(project.root); // a restart
    expect(() => assertBudget(next, 'openai', { amount: 0.1, unit: 'usd', usd: 0.1 })).not.toThrow();
    expect(() => assertBudget(next, 'openai', { amount: 0.3, unit: 'usd', usd: 0.3 })).toThrow(/perDayUsd/);
    recordCost(next, { provider: 'ludo', op: 'animation', usage: { amount: 29, unit: 'credits' } });
    expect(() => assertBudget(new Project(project.root), 'ludo', { amount: 2, unit: 'credits' })).toThrow(/ludo:credits today/);
    expect(budgetStatus(next).today.usd).toBeCloseTo(0.8 + 29 * 0.05);
  });

  it("caps a run and a task's own spend", async () => {
    const { project } = await setup();
    project.run = { startedAt: new Date().toISOString(), budgetUsd: 0.5 };
    recordCost(project, { provider: 'openai', op: 'generate_image', usage: { amount: 0.4, unit: 'usd', usd: 0.4 } });
    expect(() => assertBudget(project, 'openai', { amount: 0.2, unit: 'usd', usd: 0.2 })).toThrow(/this run has spent/);
    project.run = undefined;
    const t = createTask(project, { kind: 'edit', title: 'x', assetId: 'hero', policy: { maxUsd: 0.1 }, status: 'queued' }, 'you');
    claimTask(project, t.id);
    recordCost(project, { provider: 'openai', op: 'edit_image', assetId: 'hero', usage: { amount: 0.08, unit: 'usd', usd: 0.08 } });
    expect(() => assertBudget(project, 'openai', { amount: 0.05, unit: 'usd', usd: 0.05 }, 'hero')).toThrow(/policy.maxUsd/);
    // a different asset isn't this task's work
    project.createAsset({ id: 'crate', description: 'crate', canvas: { width: 16, height: 16 } });
    expect(() => assertBudget(project, 'openai', { amount: 0.05, unit: 'usd', usd: 0.05 }, 'crate')).toThrow(/policy.maxUsd/); // the newest claim is the fallback
  });
});

describe('estimates', () => {
  it('uses the ledger per direction, list prices without history, and nothing for plans', async () => {
    const { project, providers } = await setup();
    const animate = createTask(project, { kind: 'animate', title: 'Idle', assetId: 'hero', scope: { stage: 'frames', animation: 'idle' } }, 'you');
    // hero is 4-way with e flipped: s, w, n are drawn. No history yet: Ludo's list price, 4.5 credits a direction
    let e = estimateTask(project, has(providers), animate);
    expect(e).toMatchObject({ provider: 'ludo', unit: 'credits', amount: 13.5, basis: 'list' });
    expect(e.usd).toBeCloseTo(0.675);
    expect(formatEstimate(e)).toBe('~13.5 credits (≈$0.68)');
    // two images at 2 credits each: the median per direction is 2
    await generateImage(project, providers, { assetId: 'hero', timeoutSec: 5 });
    await generateImage(project, providers, { assetId: 'hero', timeoutSec: 5 });
    const regen = createTask(project, { kind: 'regenerate', title: 'Front', assetId: 'hero', scope: { stage: 'raw', animation: 'stand', directions: ['s'] } }, 'you');
    e = estimateTask(project, has(providers), regen);
    expect(e).toMatchObject({ basis: 'ledger', amount: 2, unit: 'credits' });
    const plan = createTask(project, { kind: 'animate', title: 'Run', assetId: 'hero', policy: { mode: 'plan' } }, 'you');
    expect(estimateTask(project, has(providers), plan)).toMatchObject({ usd: 0, basis: 'free' });
    const note = createTask(project, { kind: 'note', title: 'Hmm' }, 'you');
    expect(estimateTask(project, has(providers), note).basis).toBe('unknown');
    expect(estimateTask(project, () => false, animate).note).toMatch(/no provider key/);
  });
});

describe('Request changes with nobody waiting', () => {
  it('queues the notes as an edit task, unless a conversation is still waiting', async () => {
    const { project } = await setup();
    const waited = createReviewRequest(project, { assetId: 'hero' });
    const waiting = waitForRequest(project, waited.id, 5, 20);
    await new Promise(r => setTimeout(r, 60));
    const r1 = await submitRequest(project, waited.id, { decision: 'changes', notes: 'Bigger ears' });
    await waiting;
    expect(r1.result?.task).toBeUndefined();

    const late = createReviewRequest(project, { assetId: 'hero' });
    const r2 = await submitRequest(project, late.id, { decision: 'changes', notes: 'The staff pops in on frame 3' });
    const id = r2.result?.task as string;
    expect(id).toMatch(/^tsk_/);
    expect(readTask(project, id)).toMatchObject({ kind: 'edit', status: 'queued', assetId: 'hero', instructions: 'The staff pops in on frame 3', fromRequest: late.id });
  });
});

describe('task_get images', () => {
  it('draws annotations, the mask and the paint-over on their frames', async () => {
    const { project } = await setup();
    const t = createTask(project, { kind: 'edit', title: 'Staff', assetId: 'hero', scope: { stage: 'frames', animation: 'walk', directions: ['w'], frames: [2, 3] } }, 'you');
    const mask = blank(32, 32);
    fillRect(mask, 10, 4, 8, 12, [255, 255, 255]);
    const paint = blank(32, 32);
    fillRect(paint, 12, 6, 3, 10, [200, 120, 40]);
    fs.writeFileSync(path.join(project.taskDir(t.id), 'mask.png'), await encode(mask));
    fs.writeFileSync(path.join(project.taskDir(t.id), 'paintover.png'), await encode(paint));
    mutate(project, t.id, x => {
      x.annotations = [
        { id: 1, type: 'box', at: 'walk/w/2', rect: { x: 10, y: 4, width: 8, height: 12 }, note: 'staff appears here' },
        { id: 2, type: 'pin', at: 'walk/w/2', x: 14, y: 10, note: 'this hand' },
        { id: 3, type: 'stroke', at: 'walk/w/3', points: [[10, 10], [14, 4]], arrow: true, note: 'tilt' },
        { id: 4, type: 'pin', at: 'walk/w/9', x: 1, y: 1, note: 'no such frame' },
      ];
      x.attachments.mask = 'mask.png';
      x.attachments.paintover = 'paintover.png';
      x.attachments.paintoverAt = 'walk/w/2';
    });
    const { images, missing } = await taskImages(project, readTask(project, t.id));
    expect(images.map(i => i.label.split(':')[0])).toEqual(['The frames this task covers, as they are now', 'Annotations on walk/w/2', 'Annotations on walk/w/3', 'Mask on walk/w/2', 'Paint-over on walk/w/2']);
    expect(images[1].label).toMatch(/1\. staff appears here · 2\. this hand/);
    expect(missing).toEqual(['annotations 4: no frame walk/w/9']);
    // a 32 px frame is enlarged so the marks are visible
    expect((await imageSize(images[3].png)).width).toBe(512);
  });
});

describe('MCP task tools', () => {
  async function connect(root: string, providers: Providers) {
    const server = createServer(root, { providers });
    const client = new Client({ name: 'test', version: '0' });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    return client;
  }
  const textOf = (r: any) => r.content.filter((c: any) => c.type === 'text').map((c: any) => c.text).join('\n');

  it('lists, claims, reads, completes and adds tasks; offers the prompt and instructions', async () => {
    const { project, providers } = await setup();
    const t = createTask(project, { kind: 'regenerate', title: 'Front still', assetId: 'hero', scope: { stage: 'raw', animation: 'stand', directions: ['s'] }, instructions: 'Ears up', status: 'queued' }, 'you');
    const p = createTask(project, { kind: 'animate', title: 'Plan a run', assetId: 'hero', policy: { mode: 'plan' }, status: 'queued' }, 'you');
    const client = await connect(project.root, providers);
    expect(client.getInstructions()).toMatch(/task_claim/);
    const prompts = await client.listPrompts();
    expect(prompts.prompts.map(x => x.name)).toContain('complete-queued-tasks');
    const prompt = await client.getPrompt({ name: 'complete-queued-tasks', arguments: { budgetUsd: '2' } });
    expect((prompt.messages[0].content as any).text).toMatch(/task_list with budgetUsd 2/);

    const list = JSON.parse(textOf(await client.callTool({ name: 'task_list', arguments: { budgetUsd: 2 } })));
    expect(list.tasks.map((x: any) => x.id)).toEqual([t.id, p.id]);
    expect(list.tasks[0]).toMatchObject({ ready: true, fitsBudget: true, mode: 'auto' });
    expect(list.tasks[1].estimate).toMatch(/^free/);
    expect(list.run.budgetUsd).toBe(2);

    const claim = await client.callTool({ name: 'task_claim', arguments: { id: t.id } });
    expect(textOf(claim)).toMatch(/Claimed/);
    const got = await client.callTool({ name: 'task_get', arguments: { id: t.id } });
    expect(JSON.parse((got.content as any[])[0].text)).toMatchObject({ instructions: 'Ears up', status: 'claimed' });
    await client.callTool({ name: 'generate_image', arguments: { assetId: 'hero', timeoutSec: 5 } });
    const done = await client.callTool({ name: 'task_complete', arguments: { id: t.id, summary: 'New front still with the ears up.' } });
    expect(done.isError).toBeFalsy();
    expect(textOf(done)).toMatch(/waiting for review/);
    expect(readTask(project, t.id).result?.generations).toHaveLength(1);

    await client.callTool({ name: 'task_claim', arguments: { id: p.id } });
    const planned = await client.callTool({ name: 'task_update', arguments: { id: p.id, plan: 'animate_transfer_motion walk_heavy: ~18 credits' } });
    expect(textOf(planned)).toMatch(/blocked/);
    const added = await client.callTool({ name: 'task_create', arguments: { kind: 'edit', title: 'Clean a stray pixel', assetId: 'hero' } });
    expect(textOf(added)).toMatch(/as draft/);
    const status = JSON.parse(textOf(await client.callTool({ name: 'project_status', arguments: {} })));
    expect(status.tasks).toMatchObject({ review: 1, blocked: 1, draft: 1 });
  });
});

describe('web app task API', () => {
  it('creates, edits with rev checks, orders, queues, estimates and closes tasks', async () => {
    const { project, providers } = await setup();
    const web = await startWebServer(project, providers, { port: 0 });
    servers.push(web);
    const call = async (p: string, method = 'GET', body?: unknown) => {
      const res = await fetch(`${web.url}/api/${p}`, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
      return { status: res.status, body: await res.json() };
    };
    const a = (await call('tasks', 'POST', { kind: 'edit', title: 'Staff', assetId: 'hero', scope: { stage: 'frames', animation: 'walk', directions: ['w'], frames: [3, 5] }, instructions: 'Right hand' })).body;
    expect(a).toMatchObject({ status: 'draft', task: { createdBy: 'you' } });
    expect(a.frames.map((f: any) => f.key)).toEqual(['walk/w']);
    const b = (await call('tasks', 'POST', { kind: 'animate', title: 'Idle', assetId: 'hero', status: 'queued' })).body;
    const edited = await call(`tasks/${a.id}`, 'PATCH', { rev: a.rev, instructions: 'Right hand, always' });
    expect(edited.status).toBe(200);
    expect((await call(`tasks/${a.id}`, 'PATCH', { rev: a.rev, instructions: 'stale' })).status).toBe(409);
    expect((await call(`tasks/${a.id}/queue`, 'POST', { rev: edited.body.rev })).body.status).toBe('queued');
    const order = await call('tasks/order', 'POST', { ids: [a.id, b.id] });
    expect(order.body.filter((t: any) => t.status === 'queued').map((t: any) => t.id)).toEqual([a.id, b.id]);
    const est = (await call(`tasks/estimate?ids=${a.id},${b.id}`)).body;
    expect(est.batch.units['ludo:credits']).toBeGreaterThan(0);
    const png = await encode(blank(4, 4));
    const withRef = await call(`tasks/${b.id}/refs`, 'POST', { name: 'idle.png', data: `data:image/png;base64,${png.toString('base64')}`, rev: (await call(`tasks/${b.id}`)).body.rev });
    expect(withRef.body.files.references[0].url).toMatch(/^\/files\/tasks\//);
    const status = (await call('status')).body;
    expect(status.tasks).toEqual({ waiting: 0, queued: 2 });

    claimTask(project, a.id);
    completeTask(project, a.id, { summary: 'Fixed' });
    expect((await call(`tasks/${a.id}/reopen`, 'POST', { text: '' })).status).toBe(400);
    expect((await call(`tasks/${a.id}/accept`, 'POST', {})).body.status).toBe('done');
    expect((await call(`tasks/${b.id}/cancel`, 'POST', {})).body.status).toBe('cancelled');
    expect((await call('tasks/tsk_nope')).status).toBe(404);
  });
});
