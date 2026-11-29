// Phase 12, the workflow spine: asset stages, next steps, recipes (runs and tasks), the prompts and
// the playbook resource, and the web API over them.
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Project } from '../src/core/project.js';
import { Providers } from '../src/providers/registry.js';
import { importFrames, normaliseAsset } from '../src/core/ops.js';
import { qaReport } from '../src/core/qa.js';
import { exportAsset } from '../src/export/export.js';
import { submitRequest } from '../src/core/human.js';
import { createTask, readTask } from '../src/core/tasks.js';
import { estimateTask } from '../src/core/estimate.js';
import { assetStage, STAGES_BY_KIND } from '../src/core/stage.js';
import { assetNextSteps, projectNextSteps } from '../src/core/nextsteps.js';
import { RECIPES } from '../src/core/recipes/index.js';
import { resumeRuns, startRecipe } from '../src/core/recipes/runs.js';
import { taskFromQaIssue } from '../src/core/annotate.js';
import { createServer } from '../src/mcp/server.js';
import { startWebServer, type WebServer } from '../src/web/server.js';
import { fakeLudo } from './fakes.js';
import { tempDir, walkFrames } from './helpers.js';

const servers: WebServer[] = [];
afterEach(async () => {
  while (servers.length) await servers.pop()!.close();
});

async function stills(project: Project, assetId: string, animation: string, directions: string[], n = 1) {
  const frames = await walkFrames(n, 32);
  const dir = path.join(project.root, 'in', `${assetId}-${animation}`);
  fs.mkdirSync(dir, { recursive: true });
  frames.forEach((png, i) => fs.writeFileSync(path.join(dir, `${i}.png`), png));
  for (const d of directions) await importFrames(project, { assetId, animation, direction: d, files: frames.map((_, i) => path.relative(project.root, path.join(dir, `${i}.png`))) });
}

function setup() {
  const project = new Project(tempDir());
  project.init({ name: 'workflow', render: 'painted' });
  return project;
}

const textOf = (r: any) => r.content.filter((c: any) => c.type === 'text').map((c: any) => c.text).join('\n');

describe('asset stages', () => {
  it('walks a prop from concept to exported, and back when its frames change after QA', async () => {
    const project = setup();
    project.createAsset({ id: 'crate', kind: 'prop', description: 'a crate', canvas: { width: 32, height: 32 }, directions: '1' });
    const stage = () => assetStage(project, project.asset('crate'));
    expect(stage().stage).toBe('concept');
    expect(stage().next).toMatchObject({ id: 'stills' });
    // a prop with no model and no animations skips both
    expect(stage().stages.map(s => s.id)).toEqual(['concept', 'stills', 'directions', 'checked', 'approved', 'exported']);

    await stills(project, 'crate', 'stand', ['default']);
    expect(stage().stage).toBe('directions');
    expect(stage().next).toMatchObject({ id: 'checked', needs: 'a QA report' });

    await normaliseAsset(project, { assetId: 'crate' });
    const qa = await qaReport(project, 'crate');
    expect(project.asset('crate').qa).toMatchObject({ status: qa.status, stage: 'frames' });
    expect(stage().stage).toBe('checked');
    // QA leaves the export as it was
    expect(project.provenance('crate').at(-1)).toMatchObject({ op: 'qa_report', affectsExport: false });

    project.editAsset('crate', { status: 'approved' }, 'web_edit');
    expect(stage().stage).toBe('approved');
    await exportAsset(project, 'crate');
    expect(stage().stage).toBe('exported');
    expect(stage().next).toBeUndefined();

    // the frames change: QA is out of date, so the stages after it don't count
    project.editAsset('crate', { pivot: { x: 15, y: 30 } }, 'asset_update');
    const s = stage();
    expect(s.stage).toBe('directions');
    expect(s.next).toMatchObject({ id: 'checked' });
    expect(s.next!.needs).toMatch(/frames changed/);
    expect(s.facts.export).toMatchObject({ exported: true, stale: true });
  });

  it('needs an animation for a character, every drawn direction, and what its brief asks for', async () => {
    const project = setup();
    project.createAsset({ id: 'fox', kind: 'character', description: 'a fox', canvas: { width: 32, height: 32 }, directions: '4' });
    expect(project.asset('fox').mirror).toEqual({ e: 'w' });
    await stills(project, 'fox', 'stand', ['s', 'w']);
    let s = assetStage(project, project.asset('fox'));
    expect(s.stage).toBe('stills');
    expect(s.next).toMatchObject({ id: 'directions', needs: 'stills facing n' });
    await stills(project, 'fox', 'stand', ['n']);
    s = assetStage(project, project.asset('fox'));
    expect(s.stage).toBe('directions');
    expect(s.next).toMatchObject({ id: 'animated', needs: 'an animation' });

    // a brief's animation counts before the record has it
    createTask(project, { kind: 'brief', title: 'fox', assetId: 'fox', brief: { animations: [{ name: 'walk', frames: 4 }] } }, 'you');
    s = assetStage(project, project.asset('fox'));
    expect(s.next).toMatchObject({ id: 'animated', needs: 'walk in s, w, n' });
    const next = assetNextSteps(project, project.asset('fox'), s);
    expect(next.find(n => n.id === 'fox:brief:walk')).toMatchObject({ level: 'next', action: { kind: 'recipe', recipe: 'add-animation', args: { assetId: 'fox', animation: 'walk' } } });

    await stills(project, 'fox', 'walk', ['s', 'w'], 4);
    s = assetStage(project, project.asset('fox'));
    expect(s.next).toMatchObject({ id: 'animated', needs: 'walk in n' });
    // and "n is missing from walk, which stand has" is its own next step
    expect(assetNextSteps(project, project.asset('fox'), s).map(n => n.id)).toContain('fox:missing:walk');
    await stills(project, 'fox', 'walk', ['n'], 4);
    expect(assetStage(project, project.asset('fox')).stage).toBe('animated');
  });

  it('gives references and scenes their own short list', () => {
    expect(STAGES_BY_KIND.reference).toEqual(['concept', 'stills', 'approved']);
    expect(STAGES_BY_KIND.tileset).not.toContain('animated');
    expect(STAGES_BY_KIND.tile).not.toContain('model');
  });
});

describe('next steps', () => {
  it('lists requests and reviews first, then fixes, then the way forward', async () => {
    const project = setup();
    project.createAsset({ id: 'crate', kind: 'prop', description: 'a crate', canvas: { width: 32, height: 32 }, directions: '1' });
    project.createAsset({ id: 'barrel', kind: 'prop', description: 'a barrel', canvas: { width: 32, height: 32 }, directions: '1' });
    await stills(project, 'crate', 'stand', ['default']);
    await normaliseAsset(project, { assetId: 'crate' });
    await qaReport(project, 'crate');
    await exportAsset(project, 'crate');
    await normaliseAsset(project, { assetId: 'crate', tolerance: 3 });
    const t = createTask(project, { kind: 'note', title: 'look at the barrel', assetId: 'barrel', status: 'queued' }, 'you');
    const task = readTask(project, t.id);
    fs.writeFileSync(project.taskFile(t.id), JSON.stringify({ ...task, status: 'review' }));

    const list = projectNextSteps(project);
    expect(list[0]).toMatchObject({ level: 'you', text: 'Review "look at the barrel"' });
    const crate = list.filter(s => s.assetId === 'crate').map(s => s.id);
    expect(crate).toEqual(expect.arrayContaining(['crate:qa-stale', 'crate:export-stale']));
    expect(list.find(s => s.id === 'barrel:stage:stills')).toMatchObject({ level: 'next', action: { kind: 'recipe', recipe: 'new-prop', args: { assetId: 'barrel' } } });
    // fixes before the way forward
    const levels = list.map(s => s.level);
    expect(levels.lastIndexOf('fix')).toBeLessThan(levels.indexOf('next'));
  });

  it('names each QA error and turns one into a scoped task', async () => {
    const project = setup();
    project.createAsset({ id: 'fox', kind: 'character', description: 'a fox', canvas: { width: 32, height: 32 }, directions: '1' });
    project.updateAsset('fox', { animations: { walk: { frames: 4 } } });
    await stills(project, 'fox', 'stand', ['default']);
    await normaliseAsset(project, { assetId: 'fox' });
    const r = await qaReport(project, 'fox');
    expect(r.status).toBe('fail');
    const next = assetNextSteps(project, project.asset('fox'));
    const qa = next.filter(n => n.id.startsWith('fox:qa:'));
    expect(qa.length).toBeGreaterThan(0);
    expect(qa[0].issue).toMatchObject({ where: 'walk' });

    const task = await taskFromQaIssue(project, 'fox', { level: 'warn', where: 'stand/default', message: 'detached specks (3 px) in frame(s) 1' });
    expect(task).toMatchObject({ kind: 'edit', status: 'queued', scope: { stage: 'frames', animation: 'stand', directions: ['default'] } });
    expect(task.annotations).toHaveLength(1);
    expect(task.annotations[0]).toMatchObject({ type: 'box', at: 'stand/default/1' });
  });
});

describe('recipes', () => {
  it('runs a free recipe at once', async () => {
    const project = setup();
    project.createAsset({ id: 'crate', kind: 'prop', description: 'a crate', canvas: { width: 32, height: 32 }, directions: '1' });
    await stills(project, 'crate', 'stand', ['default']);
    await normaliseAsset(project, { assetId: 'crate' });
    const r = await startRecipe(project, Providers.of({}), 'audit-asset', { assetId: 'crate' });
    expect(r.kind).toBe('run');
    if (r.kind !== 'run') return;
    expect(r.run).toMatchObject({ status: 'done', recipe: 'audit-asset', assetId: 'crate' });
    expect(r.run.log.map(l => l.step)).toEqual(['qa', 'export', 'next']);
    expect(r.run.log[1].note).toBe('not exported yet');
    expect(r.run.steps.every(s => s.state === 'done')).toBe(true);
    expect(project.asset('crate').qa).toBeDefined();
  });

  it('turns a recipe that needs judgement into a queued task, priced by the recipe', async () => {
    const project = setup();
    project.createAsset({ id: 'fox', kind: 'character', description: 'a fox', canvas: { width: 32, height: 32 }, directions: '4' });
    const { client: ludo } = fakeLudo();
    const providers = Providers.of({ ludo });
    const r = await startRecipe(project, providers, 'add-animation', { assetId: 'fox', animation: 'carry', prompt: 'holding a box in both hands' }, { note: 'slowly' });
    expect(r.kind).toBe('task');
    if (r.kind !== 'task') return;
    expect(r.task).toMatchObject({ kind: 'recipe', status: 'queued', assetId: 'fox', instructions: 'slowly', brief: { recipe: { id: 'add-animation', args: { animation: 'carry' } } } });
    const e = estimateTask(project, p => providers.has(p), readTask(project, r.task.id));
    expect(e.note).toMatch(/animation/);
    // a recipe for another kind of asset is refused
    await expect(startRecipe(project, providers, 'new-prop', { assetId: 'fox' })).rejects.toThrow(/for prop/);
  });

  it('runs new-prop on the server: variations, your pick, QA, your review, the export', async () => {
    const project = setup();
    project.createAsset({ id: 'lamp', kind: 'prop', description: 'a lamp', canvas: { width: 32, height: 32 }, directions: '1' });
    const { client: ludo } = fakeLudo({ imageSize: 32 });
    const providers = Providers.of({ ludo });
    // paid: refused without a daily cap
    project.updateConfig({ budgets: { perDayUsd: null } });
    await expect(startRecipe(project, providers, 'new-prop', { assetId: 'lamp', count: 3 })).rejects.toThrow(/daily cap/);
    project.updateConfig({ budgets: { perDayUsd: 5, usdPerUnit: { 'ludo:credits': 0.01 } } });
    const r = await startRecipe(project, providers, 'new-prop', { assetId: 'lamp', count: 3 });
    expect(r.kind).toBe('run');
    if (r.kind !== 'run') return;
    const runOf = () => project.db().run(r.run.id)!;
    for (let i = 0; i < 100 && runOf().status === 'running'; i++) await new Promise(res => setTimeout(res, 20));
    expect(runOf()).toMatchObject({ status: 'waiting', step: 1 });
    const pick = runOf().waitingOn!.replace('request:', '');
    expect(project.db().request(pick)).toMatchObject({ kind: 'pick', status: 'pending' });

    // nothing happens until it's answered
    expect(await resumeRuns(project, providers)).toEqual([]);
    await submitRequest(project, pick, { index: 2 });
    expect(await resumeRuns(project, providers)).toEqual([r.run.id]);
    expect(runOf()).toMatchObject({ status: 'waiting', step: 4 });
    expect(runOf().log.map(l => l.step)).toEqual(['variations', 'pick', 'pick', 'normalise', 'qa', 'review']);
    const review = runOf().waitingOn!.replace('request:', '');
    await submitRequest(project, review, { decision: 'approved' });
    await resumeRuns(project, providers);
    expect(runOf().status).toBe('done');
    expect(runOf().log.at(-1)).toMatchObject({ step: 'export' });
    expect(assetStage(project, project.asset('lamp')).stage).toBe('exported');
  });

  it('stops when none is picked', async () => {
    const project = setup();
    project.createAsset({ id: 'lamp', kind: 'prop', description: 'a lamp', canvas: { width: 32, height: 32 }, directions: '1' });
    project.updateConfig({ budgets: { perDayUsd: 5 } });
    const { client: ludo } = fakeLudo({ imageSize: 32 });
    const providers = Providers.of({ ludo });
    const r = await startRecipe(project, providers, 'new-prop', { assetId: 'lamp' });
    if (r.kind !== 'run') throw new Error('not a run');
    for (let i = 0; i < 100 && project.db().run(r.run.id)!.status === 'running'; i++) await new Promise(res => setTimeout(res, 20));
    const { cancelRequest } = await import('../src/core/human.js');
    cancelRequest(project, project.db().run(r.run.id)!.waitingOn!.replace('request:', ''));
    await resumeRuns(project, providers);
    expect(project.db().run(r.run.id)).toMatchObject({ status: 'stopped' });
    expect(project.db().run(r.run.id)!.log.at(-1)!.note).toMatch(/None of the variations/);
  });

  it('gives every recipe instructions, inputs and a kind', () => {
    const project = setup();
    project.createAsset({ id: 'car', kind: 'object', description: 'a car', canvas: { width: 64, height: 64 }, directions: '8' });
    for (const r of RECIPES) {
      const args = r.inputs.parse(r.id === 'fix-loop' ? { motion: 'walk' } : r.id === 'what-next' ? {} : r.id === 'kit-add-part' ? { assetId: 'car', slot: 'hat', name: 'cap', description: 'a cap' } : { assetId: 'car' });
      expect(r.instructions(project, args as never), r.id).toMatch(/Atelier/);
    }
    // no model yet: the car's directions need judgement (a generator, the fit)
    const vd = RECIPES.find(r => r.id === 'vehicle-directions')!;
    expect(vd.judgement(project, vd.inputs.parse({ assetId: 'car' }) as never)).toBe(true);
  });
});

describe('MCP', () => {
  async function connect(root: string) {
    const server = createServer(root);
    const client = new Client({ name: 'test', version: '0' });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    return client;
  }

  it('lists the recipes as prompts, serves the playbook and tells next steps', async () => {
    const project = setup();
    project.createAsset({ id: 'fox', kind: 'character', description: 'a fox', canvas: { width: 32, height: 32 }, directions: '4' });
    const client = await connect(project.root);
    const prompts = (await client.listPrompts()).prompts.map(p => p.name);
    expect(prompts).toEqual(expect.arrayContaining(['complete-queued-tasks', 'new-prop', 'new-character', 'add-animation', 'fix-loop', 'vehicle-directions', 'audit-asset', 'what-next']));
    const p = await client.getPrompt({ name: 'add-animation', arguments: { assetId: 'fox', animation: 'carry', prompt: 'holding a box' } });
    expect((p.messages[0].content as any).text).toMatch(/animate_transfer_motion.*fitDuration: true/s);

    const res = await client.readResource({ uri: 'atelier://playbook' });
    expect((res.contents[0] as any).text).toMatch(/# Atelier playbook/);
    expect(client.getInstructions()).toMatch(/atelier:\/\/playbook/);

    expect(textOf(await client.callTool({ name: 'next_steps', arguments: {} }))).toMatch(/Draw fox's still \[recipe new-character/);
    const got = JSON.parse(textOf(await client.callTool({ name: 'asset_get', arguments: { id: 'fox' } })));
    expect(got.stage).toMatchObject({ stage: 'concept', next: { id: 'stills' } });
    const list = JSON.parse(textOf(await client.callTool({ name: 'asset_list', arguments: {} })));
    expect(list[0].stage).toMatch(/^concept \(next: stills/);
  });

  it("shows a recipe task's steps in task_get", async () => {
    const project = setup();
    project.createAsset({ id: 'fox', kind: 'character', description: 'a fox', canvas: { width: 32, height: 32 }, directions: '4' });
    const r = await startRecipe(project, Providers.of({}), 'new-character', { assetId: 'fox' });
    if (r.kind !== 'task') throw new Error('not a task');
    const client = await connect(project.root);
    const res: any = await client.callTool({ name: 'task_get', arguments: { id: r.task.id } });
    const got = JSON.parse(res.content[0].text);
    expect(got.recipe).toMatchObject({ id: 'new-character', title: 'New character' });
    expect(got.recipe.steps).toMatch(/generate_rotation/);
  });
});

describe('web API', () => {
  it('serves stages, next steps, recipes and runs, and budgets from Settings', async () => {
    const project = setup();
    project.createAsset({ id: 'crate', kind: 'prop', description: 'a crate', canvas: { width: 32, height: 32 }, directions: '1' });
    await stills(project, 'crate', 'stand', ['default']);
    const web = await startWebServer(project, Providers.of({}), { port: 0 });
    servers.push(web);
    const call = async (p: string, init: RequestInit = {}) => {
      const res = await fetch(`${web.url}${p}`, { ...init, headers: init.body ? { 'Content-Type': 'application/json' } : undefined });
      return { status: res.status, body: await res.json() };
    };
    const assets = (await call('/api/assets')).body;
    expect(assets[0]).toMatchObject({ id: 'crate', stage: 'directions', nextStage: { id: 'checked' } });
    expect(assets[0].next[0]).toMatchObject({ action: { recipe: 'audit-asset' } });
    expect((await call('/api/next?assetId=crate')).body[0].id).toBe('crate:stage:checked');

    const recipes = (await call('/api/recipes?assetId=crate')).body;
    expect(recipes.recipes.map((r: any) => r.id)).toEqual(['new-prop', 'add-animation', 'vehicle-directions', 'audit-asset']);
    const audit = recipes.recipes.find((r: any) => r.id === 'audit-asset');
    expect(audit).toMatchObject({ judgement: false, paid: false, estimate: { basis: 'free' } });
    expect(audit.inputs.properties.assetId.type).toBe('string');

    const run = (await call('/api/recipes/audit-asset', { method: 'POST', body: JSON.stringify({ args: { assetId: 'crate' } }) })).body;
    expect(run).toMatchObject({ kind: 'run', run: { status: 'done' } });
    expect((await call('/api/runs')).body[0].id).toBe(run.run.id);
    expect((await call('/api/status')).body.runs.last).toMatchObject({ recipe: 'audit-asset', status: 'done' });

    // a new project has a daily cap; emptying it on the Settings page stops paid recipes
    await call('/api/config', { method: 'PATCH', body: JSON.stringify({ budgets: { perDayUsd: null } }) });
    expect((await call('/api/recipes/new-prop', { method: 'POST', body: JSON.stringify({ args: { assetId: 'crate' } }) })).status).toBe(400);
    const cfg = await call('/api/config', { method: 'PATCH', body: JSON.stringify({ budgets: { perDayUsd: 3 } }) });
    expect(cfg.body.budgets.perDayUsd).toBe(3);
    expect((await call('/api/config', { method: 'PATCH', body: JSON.stringify({ budgets: { usdPerUnit: {} } }) })).status).toBe(400);

    const fix = await call('/api/assets/crate/qa-task', { method: 'POST', body: JSON.stringify({ where: 'stand/default', message: '2 frame(s) touch the canvas edge' }) });
    expect(fix.body).toMatchObject({ kind: 'edit', status: 'queued' });
    expect((await call('/api/assets/crate/export', { method: 'POST', body: '{}' })).status).toBe(400);
    await normaliseAsset(project, { assetId: 'crate' });
    const exported = await call('/api/assets/crate/export', { method: 'POST', body: '{}' });
    expect(exported.body.export).toMatchObject({ exported: true, stale: false });
  });
});

describe('finishing', () => {
  it('turns an effect off and on without losing it, and previews it', async () => {
    const project = setup();
    project.createAsset({ id: 'gem', kind: 'prop', description: 'a gem', canvas: { width: 32, height: 32 }, directions: '1' });
    await stills(project, 'gem', 'stand', ['default']);
    const { setEffect } = await import('../src/core/effects.js');
    await setEffect(project, { assetId: 'gem', effect: { type: 'outline', colour: '#ff0000', width: 1, corners: false, inner: false }, as: 'bake' });
    await setEffect(project, { assetId: 'gem', effect: { type: 'hit_flash', colour: '#ffffff', strength: 1 }, as: 'variant' });
    await normaliseAsset(project, { assetId: 'gem' });
    expect(Object.keys(project.framesOnDisk('gem', 'frames'))).toEqual(expect.arrayContaining(['stand', 'stand-hit']));
    const web = await startWebServer(project, Providers.of({}), { port: 0 });
    servers.push(web);
    const post = async (p: string, body: unknown) => {
      const res = await fetch(`${web.url}${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      return { status: res.status, body: await res.json() };
    };
    const off = await post('/api/assets/gem/effects', { variant: 'hit', off: true });
    expect(off.body.variants.hit.off).toBe(true);
    // kept on the record, but its animation is gone until it's on again
    expect(project.framesOnDisk('gem', 'frames')['stand-hit']).toBeUndefined();
    expect(project.asset('gem').animations['stand-hit']).toBeUndefined();
    await post('/api/assets/gem/effects', { variant: 'hit', off: false });
    expect(project.framesOnDisk('gem', 'frames')['stand-hit']).toBeDefined();
    expect((await post('/api/assets/gem/effects', { index: 0, off: true })).body.effects[0]).toMatchObject({ type: 'outline', off: true });
    // no effect on: base/ is gone, and the preview takes the plain frames
    const preview = await post('/api/assets/gem/effects/preview', { index: 0 });
    expect(preview.body.image).toMatch(/^data:image\/png;base64,/);
    expect((await post('/api/assets/gem/effects/preview', { index: 5 })).status).toBe(400);
    expect((await post('/api/assets/gem/effects', { index: 5, off: true })).status).toBe(400);
  });
});
