import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Project } from '../src/core/project.js';
import { Providers } from '../src/providers/registry.js';
import { createServer } from '../src/mcp/server.js';
import { buildPrompt } from '../src/core/pipeline.js';
import {
  addDirectionNote,
  editDirectionNote,
  lessonDraft,
  listTemplates,
  notesFor,
  readTemplate,
  recipeArgs,
  removeDirectionNote,
  saveTemplate,
  withTemplate,
} from '../src/core/direction.js';
import { createTask, readTask } from '../src/core/tasks.js';
import { startRecipe } from '../src/core/recipes/runs.js';
import { fakeLudo } from './fakes.js';
import { tempDir } from './helpers.js';

function setup() {
  const root = tempDir();
  const project = new Project(root);
  project.init({ name: 'notes', render: 'painted' });
  project.createAsset({ id: 'wizard', description: 'an old wizard with a staff', kind: 'character', canvas: { width: 64, height: 64 }, directions: '4' });
  project.createAsset({ id: 'crate', description: 'a wooden crate', kind: 'prop', canvas: { width: 32, height: 32 }, directions: '1' });
  return { root, project };
}

const textOf = (r: any) => r.content.filter((c: any) => c.type === 'text').map((c: any) => c.text).join('\n');

describe('standing direction notes (Phase 16)', () => {
  it('go into every prompt for the asset: the style guide for every asset, for its kind, then its own', () => {
    const { project } = setup();
    addDirectionNote(project, {}, { text: 'outlines are dark brown, never black.' });
    addDirectionNote(project, {}, { text: 'characters look three-quarters to camera', kinds: ['character'] });
    const own = addDirectionNote(project, { assetId: 'wizard' }, { text: 'the staff is always in his right hand' });
    addDirectionNote(project, { assetId: 'wizard' }, { text: 'he is called Merrow', prompt: false });
    const wizard = project.asset('wizard');
    expect(notesFor(project, wizard).map(n => n.text)).toEqual(['outlines are dark brown, never black.', 'characters look three-quarters to camera', 'the staff is always in his right hand', 'he is called Merrow']);
    const prompt = buildPrompt(project, wizard, 'facing south');
    expect(prompt).toMatch(/^an old wizard with a staff, facing south\. Always: outlines are dark brown, never black; characters look three-quarters to camera; the staff is always in his right hand(\.|$)/);
    expect(prompt).not.toMatch(/Merrow/);
    // a prop gets only what's for every asset; a prompt with no asset (a reference sheet) too
    expect(buildPrompt(project, project.asset('crate'))).toMatch(/Always: outlines are dark brown, never black(\.|$)/);
    expect(buildPrompt(project, project.asset('crate'))).not.toMatch(/three-quarters/);
    expect(buildPrompt(project, { description: 'a sheet' })).toMatch(/Always: outlines are dark brown, never black/);
    // a note leaves the export as it was
    expect(project.provenance('wizard').at(-1)).toMatchObject({ op: 'direction_note', affectsExport: false });
    editDirectionNote(project, { assetId: 'wizard' }, own.id, { text: 'the staff is in his left hand' });
    expect(buildPrompt(project, project.asset('wizard'))).toMatch(/left hand/);
    removeDirectionNote(project, { assetId: 'wizard' }, own.id);
    expect(buildPrompt(project, project.asset('wizard'))).not.toMatch(/hand/);
    expect(() => addDirectionNote(project, { assetId: 'wizard' }, { text: 'x', kinds: ['prop'] })).toThrow(/kinds are for the style guide/);
    expect(() => removeDirectionNote(project, {}, 'note_nope')).toThrow(/No note/);
  });

  it('reach the provider, task_get and Claude through direction_note', async () => {
    const { root, project } = setup();
    const { client: ludo, calls } = fakeLudo();
    const server = createServer(root, { providers: Providers.of({ ludo }) });
    const client = new Client({ name: 'test', version: '0' });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    const pinned = await client.callTool({ name: 'direction_note', arguments: { assetId: 'wizard', add: { text: 'the staff is always in his right hand' } } });
    expect(textOf(pinned)).toMatch(/Pinned note_[a-z0-9]+: the staff is always in his right hand[\s\S]*Notes for wizard/);
    expect(project.asset('wizard').directionNotes[0]).toMatchObject({ by: 'claude', prompt: true });
    await client.callTool({ name: 'generate_image', arguments: { assetId: 'wizard', timeoutSec: 5 } });
    expect(JSON.stringify(calls.find(c => c.method === 'POST')!.body)).toMatch(/Always: the staff is always in his right hand/);
    const t = createTask(project, { kind: 'edit', title: 'Fix the hand', assetId: 'wizard', status: 'queued' }, 'you');
    const got = JSON.parse(((await client.callTool({ name: 'task_get', arguments: { id: t.id } })).content as any[])[0].text);
    expect(got.directionNotes).toEqual(['the staff is always in his right hand']);
    const listed = await client.callTool({ name: 'direction_note', arguments: {} });
    expect(textOf(listed)).toMatch(/No notes for every asset/);
    await client.close();
  });

  it('start a lesson from an accepted task: your words first, Claude\'s summary as the other', () => {
    expect(lessonDraft({ title: 'Fix', instructions: 'The staff should be in his right hand.\n\nAlso check n.', result: { summary: 'Moved the staff to the right hand in every direction.' } as any })).toEqual({
      fromInstructions: 'The staff should be in his right hand.',
      fromSummary: 'Moved the staff to the right hand in every direction.',
    });
  });
});

describe('task templates (Phase 16)', () => {
  it('are saved in art/templates and fill in a task', () => {
    const { project } = setup();
    saveTemplate(project, { id: 'our-walk', title: 'Our walk', kind: 'animate', instructions: '8 frames, contacts 1 and 5, arms swing opposite.', scope: { stage: 'frames', animation: 'walk' }, policy: { maxUsd: 1 } });
    saveTemplate(project, { id: 'a-brief', title: 'A villager brief', animations: [{ name: 'walk', frames: 8, fps: 10 }] });
    expect(fs.existsSync(path.join(project.art, 'templates', 'our-walk.json'))).toBe(true);
    expect(listTemplates(project).map(t => t.id)).toEqual(['a-brief', 'our-walk']);
    const input = withTemplate(project, 'our-walk', { assetId: 'wizard', instructions: 'Hold the staff while walking.', scope: { stage: 'frames', directions: ['s'] } });
    expect(input).toMatchObject({
      kind: 'animate',
      title: 'Our walk: wizard',
      instructions: '8 frames, contacts 1 and 5, arms swing opposite.\n\nHold the staff while walking.',
      scope: { stage: 'frames', animation: 'walk', directions: ['s'] },
      policy: { maxUsd: 1 },
    });
    const task = createTask(project, input, 'you');
    expect(readTask(project, task.id).scope).toMatchObject({ animation: 'walk' });
    expect(withTemplate(project, 'a-brief', { assetId: 'wizard' })).toMatchObject({ kind: 'brief', brief: { animations: [{ name: 'walk', frames: 8 }] } });
    // saved again: replaced whole, keeping when it was made
    const first = readTemplate(project, 'our-walk');
    const again = saveTemplate(project, { id: 'our-walk', title: 'Our walk, v2' });
    expect(again).toMatchObject({ title: 'Our walk, v2', instructions: '', createdAt: first.createdAt });
    expect(() => readTemplate(project, 'nope')).toThrow(/No template "nope"/);
  });

  it("give a recipe its inputs, what's given now winning", async () => {
    const { project } = setup();
    saveTemplate(project, { id: 'carry', title: 'Carry walk', recipe: { id: 'add-animation', args: { animation: 'carry-walk', prompt: 'carrying a box in both hands', frames: 8 } } });
    expect(recipeArgs(project, 'add-animation', 'carry', { assetId: 'wizard', frames: 12, prompt: '' })).toEqual({ animation: 'carry-walk', prompt: 'carrying a box in both hands', frames: 12, assetId: 'wizard' });
    expect(() => recipeArgs(project, 'new-prop', 'carry', {})).toThrow(/for the add-animation recipe/);
    const r = await startRecipe(project, Providers.of({}), 'add-animation', { assetId: 'wizard' }, { template: 'carry' });
    expect(r.kind).toBe('task');
    if (r.kind === 'task') expect(r.task.brief?.recipe).toMatchObject({ id: 'add-animation', args: { assetId: 'wizard', animation: 'carry-walk', frames: 8 } });
  });

  it('through MCP: template_save, template_list and task_create { template }', async () => {
    const { root, project } = setup();
    const server = createServer(root);
    const client = new Client({ name: 'test', version: '0' });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    const saved = await client.callTool({ name: 'template_save', arguments: { id: 'our-walk', title: 'Our walk', kind: 'animate', instructions: '8 frames.' } });
    expect(textOf(saved)).toMatch(/Saved our-walk: Our walk \(animate\)/);
    expect(textOf(await client.callTool({ name: 'template_list', arguments: {} }))).toMatch(/our-walk: Our walk/);
    const made = await client.callTool({ name: 'task_create', arguments: { template: 'our-walk', assetId: 'wizard' } });
    expect(textOf(made)).toMatch(/as draft: Our walk: wizard/);
    expect((await client.callTool({ name: 'task_create', arguments: { title: 'x' } })).isError).toBe(true);
    await client.callTool({ name: 'template_save', arguments: { id: 'our-walk', remove: true } });
    expect(listTemplates(project)).toEqual([]);
    await client.close();
  });
});

describe('the web app (Phase 16)', () => {
  it('edits notes and templates, and runs a recipe from a template', async () => {
    const { startWebServer } = await import('../src/web/server.js');
    const { project } = setup();
    const web = await startWebServer(project, Providers.of({}), { port: 0 });
    try {
      const call = async (p: string, method = 'GET', body?: unknown) => {
        const res = await fetch(`${web.url}/api/${p}`, { method, headers: body === undefined ? {} : { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
        return { status: res.status, body: await res.json() };
      };
      const style = await call('notes', 'POST', { text: 'never black outlines', kinds: ['character'] });
      expect(style.status).toBe(200);
      const own = await call('notes', 'POST', { assetId: 'wizard', text: 'staff in the right hand', task: 'tsk_abc' });
      expect(own.body).toMatchObject({ text: 'staff in the right hand', task: 'tsk_abc', by: 'you' });
      const listed = (await call('notes?assetId=wizard')).body;
      expect(listed.applying.map((n: any) => n.text)).toEqual(['never black outlines', 'staff in the right hand']);
      expect(listed.kind).toBe('character');
      expect((await call(`notes/${own.body.id}`, 'PATCH', { assetId: 'wizard', prompt: false })).body.prompt).toBe(false);
      expect((await call(`notes/${own.body.id}`, 'PATCH', { text: 'x' })).status).toBe(400); // not a style guide note
      expect((await call('notes', 'POST', { assetId: 'nope', text: 'x' })).status).toBe(404);
      expect((await call(`notes/${own.body.id}`, 'DELETE', { assetId: 'wizard' })).body).toEqual({ removed: own.body.id });

      const t = await call('templates', 'POST', { id: 'carry', title: 'Carry walk', recipe: { id: 'add-animation', args: { animation: 'carry-walk', frames: 8 } } });
      expect(t.body).toMatchObject({ id: 'carry', version: 1 });
      expect((await call('templates')).body.map((x: any) => x.id)).toEqual(['carry']);
      const run = await call('recipes/add-animation', 'POST', { args: { assetId: 'wizard' }, template: 'carry' });
      expect(run.body.kind).toBe('task');
      expect((await call('recipes/add-animation', 'POST', { args: { assetId: 'wizard' }, template: 'nope' })).status).toBe(400);
      expect((await call('templates/carry', 'DELETE', {})).body).toEqual({ deleted: 'carry' });
      expect((await call('templates/carry', 'DELETE', {})).status).toBe(404);
    } finally {
      await web.close();
    }
  });
});
