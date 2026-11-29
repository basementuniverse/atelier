import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createServer, type ServerOptions } from '../src/mcp/server.js';
import { buildWidgetHtml, widget } from '../src/mcp/apps.js';
import { linkModules, parseModule } from '../src/mcp/bundle.js';
import { Providers } from '../src/providers/registry.js';
import { Project } from '../src/core/project.js';
import { createTask, queueTask, readTask } from '../src/core/tasks.js';
import { blank, encode } from '../src/image/raw.js';
import { fakeLudo, fakeReplicate } from './fakes.js';
import { fillRect, tempDir, walkFrames } from './helpers.js';

/** A client that renders MCP Apps (it declares the extension), or one that doesn't */
async function connect(root: string, opts: ServerOptions & { widgets?: boolean } = {}) {
  const server = createServer(root, opts);
  const client = new Client(
    { name: 'test', version: '0' },
    opts.widgets ? { capabilities: { extensions: { 'io.modelcontextprotocol/ui': { mimeTypes: ['text/html;profile=mcp-app'] } } } as never } : {}
  );
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  return client;
}

const textOf = (r: any) => r.content.filter((c: any) => c.type === 'text').map((c: any) => c.text).join('\n');

async function walker(root: string, client: Client) {
  await client.callTool({ name: 'project_init', arguments: { name: 'apps', render: 'pixel' } });
  await client.callTool({ name: 'project_config_update', arguments: { patch: { web: { port: 0 } } } });
  await client.callTool({ name: 'asset_create', arguments: { id: 'hero', description: 'hero', canvas: { width: 32, height: 32 }, directions: '4' } });
  const project = new Project(root);
  for (const d of ['s', 'w', 'n']) project.writeFrames('hero', 'raw', 'walk', d, await walkFrames(4, 32));
  project.updateAsset('hero', { animations: { walk: { frames: 4, fps: 8, mode: 'repeat' } } });
  project.close();
  await client.callTool({ name: 'normalise_frames', arguments: { assetId: 'hero' } });
}

describe('module linker', () => {
  it('links named, default and namespace imports and every export shape', () => {
    const files: Record<string, string> = {
      '/a.js': `import { b, c as cc } from './b.js';\nimport d, { e } from 'lib';\nimport * as ns from './b.js';\nexport const out = b + cc + d() + e + ns.b;\nexport function f() { return 'f'; }\nglobalThis.result = out + f();`,
      '/b.js': `export const b = 1;\nexport let c = 2;`,
      lib: `var x=function(){return 4};var y=8;export default function(){return 16}export{y as e};`,
    };
    const code = linkModules('/a.js', id => files[id], (from, s) => (s === 'lib' ? s : path.posix.resolve(path.posix.dirname(from), s)));
    const ctx: any = {};
    vm.createContext(ctx);
    new vm.Script(code).runInContext(ctx);
    expect(ctx.result).toBe(`${1 + 2 + 16 + 8 + 1}f`);
  });

  it('refuses what it would have to guess at', () => {
    expect(() => parseModule(`import './side-effect.js';`)).toThrow(/side-effect/);
    expect(() => parseModule(`const a = 1;\nimport { b } from 'x';`)).toThrow(/before any other statement/);
    expect(() => parseModule(`export * from 'x';`)).toThrow(/does not handle/);
    // import-looking text inside a string is not an import
    expect(() => parseModule(`const s = "import { x } from 'y'";`)).not.toThrow();
  });

  it('builds the widget as one self-contained document that compiles', () => {
    const html = buildWidgetHtml();
    expect(html).toMatch(/^<!doctype html>/);
    const scripts = [...html.matchAll(/<script type="module">([\s\S]*?)<\/script>/g)];
    expect(scripts).toHaveLength(1);
    expect(html).not.toMatch(/<script[^>]+src=/);
    expect(html).not.toMatch(/<link /);
    // one script, no imports or exports left: it parses as a classic script
    expect(() => new vm.Script(scripts[0][1])).not.toThrow();
    expect(widget().uri).toMatch(/^ui:\/\/atelier\/widget-[0-9a-f]{12}\.html$/);
  });
});

describe('MCP Apps', () => {
  it('serves the widget and marks the tools that have a view', async () => {
    const client = await connect(tempDir());
    const { resources } = await client.listResources();
    const res = resources.find(r => r.uri === widget().uri)!;
    expect(res.mimeType).toBe('text/html;profile=mcp-app');
    const read = await client.readResource({ uri: res.uri });
    expect((read.contents[0] as any).text).toContain('<div id="app">');
    const { tools } = await client.listTools();
    const withView = tools.filter(t => (t._meta as any)?.ui?.resourceUri === widget().uri).map(t => t.name);
    for (const name of ['contact_sheet', 'normalise_frames', 'preview_gif', 'qa_report', 'generate_variations', 'human_pick', 'human_review', 'task_list', 'usage_report', 'usage_balance', 'export_asset', 'extract_objects']) {
      expect(withView).toContain(name);
    }
    const appOnly = tools.filter(t => (t._meta as any)?.ui?.visibility?.join() === 'app').map(t => t.name).sort();
    expect(appOnly).toEqual(['ui_candidates', 'ui_export_preview', 'ui_frames', 'ui_objects', 'ui_pose_preview', 'ui_request', 'ui_request_submit', 'ui_state', 'ui_tasks_select']);
    await client.close();
  });

  it('gives the frame viewer what it needs, in chunks', async () => {
    const root = tempDir();
    const client = await connect(root);
    await walker(root, client);
    const qa = await client.callTool({ name: 'qa_report', arguments: { assetId: 'hero' } });
    expect(qa.structuredContent).toMatchObject({ view: 'frames', assetId: 'hero', stage: 'frames', pixel: true, qa: { status: expect.any(String) } });
    expect(textOf(qa)).toMatch(/^hero: /); // the text result is as it was
    const sheet = await client.callTool({ name: 'contact_sheet', arguments: { assetId: 'hero' } });
    expect((sheet.content as any[])[0].type).toBe('image');
    expect(sheet.structuredContent).toMatchObject({ view: 'frames', assetId: 'hero' });

    const first = (await client.callTool({ name: 'ui_frames', arguments: { assetId: 'hero' } })).structuredContent as any;
    expect(first.meta).toMatchObject({ canvas: { width: 32, height: 32 }, stage: 'frames', animations: { walk: { fps: 8 } } });
    // s, w, n drawn and e flipped: 16 frames
    expect(first.total).toBe(16);
    expect(first.frames[0]).toMatchObject({ animation: 'walk', direction: 's', index: 0 });
    expect(first.frames[0].url).toMatch(/^data:image\/png;base64,/);
    const one = (await client.callTool({ name: 'ui_frames', arguments: { assetId: 'hero', direction: 'w', offset: 2 } })).structuredContent as any;
    expect(one.frames.map((f: any) => f.index)).toEqual([2, 3]);
    expect(one.next).toBeNull();
    await client.close();
  });

  it('picks in the widget: no browser, no job_wait, and old widgets know they are stale', async () => {
    const root = tempDir();
    const { client: ludo } = fakeLudo();
    const client = await connect(root, { providers: Providers.of({ ludo }), widgets: true });
    await client.callTool({ name: 'project_init', arguments: { name: 'pick', render: 'painted' } });
    await client.callTool({ name: 'project_config_update', arguments: { patch: { web: { port: 0 } } } });
    await client.callTool({ name: 'asset_create', arguments: { id: 'chest', description: 'chest', canvas: { width: 32, height: 32 }, directions: '1', kind: 'prop' } });
    const vars = await client.callTool({ name: 'generate_variations', arguments: { assetId: 'chest', n: 2, timeoutSec: 5 } });
    const genId = (vars.structuredContent as any).genId;
    expect(vars.structuredContent).toMatchObject({ view: 'picker', assetId: 'chest', genId: expect.stringMatching(/^gen_/) });

    const pick = await client.callTool({ name: 'human_pick', arguments: { assetId: 'chest' } });
    expect(textOf(pick)).toMatch(/can pick a candidate in the widget shown/);
    const s = pick.structuredContent as any;
    expect(s).toMatchObject({ view: 'picker', assetId: 'chest', genId, requestId: expect.stringMatching(/^hum_/), webUrl: expect.stringMatching(/#\/request\/hum_/) });

    const cands = (await client.callTool({ name: 'ui_candidates', arguments: { assetId: 'chest', genId } })).structuredContent as any;
    expect(cands.images).toHaveLength(2);
    expect((await client.callTool({ name: 'ui_state', arguments: { requestId: s.requestId } })).structuredContent).not.toHaveProperty('superseded');

    const done = await client.callTool({ name: 'ui_request_submit', arguments: { id: s.requestId, result: { index: 2 } } });
    expect(done.isError).toBeFalsy();
    expect(done.structuredContent).toMatchObject({ request: { status: 'done' }, result: { index: 2, direction: 'default' } });
    expect(fs.existsSync(path.join(root, 'art/assets/chest/raw/stand/default/0001.png'))).toBe(true);
    const later = (await client.callTool({ name: 'ui_state', arguments: { requestId: s.requestId } })).structuredContent as any;
    expect(later).toMatchObject({ superseded: 'Already answered.', picked: 2 });
    const again = await client.callTool({ name: 'ui_request_submit', arguments: { id: s.requestId, result: { index: 1 } } });
    expect(again.isError).toBe(true);
    await client.close();
  });

  it('keeps the URL and job_wait where widgets do not render', async () => {
    const root = tempDir();
    const client = await connect(root);
    await walker(root, client);
    const review = await client.callTool({ name: 'human_review', arguments: { assetId: 'hero' } });
    expect(textOf(review)).toMatch(/URL: http:\/\/127\.0\.0\.1:\d+\/\?token=[\w-]+#\/request\/hum_/);
    expect(textOf(review)).toMatch(/job_wait/);
    await client.close();
  });

  it('reviews in the widget: Request changes goes to the conversation, not the queue', async () => {
    const root = tempDir();
    const client = await connect(root, { widgets: true });
    await walker(root, client);
    const review = await client.callTool({ name: 'human_review', arguments: { assetId: 'hero', focus: 'the feet' } });
    const s = review.structuredContent as any;
    expect(s).toMatchObject({ view: 'review', assetId: 'hero', stage: 'frames', focus: 'the feet' });
    const r = (await client.callTool({ name: 'ui_request_submit', arguments: { id: s.requestId, result: { decision: 'changes', notes: 'bigger boots' } } })).structuredContent as any;
    expect(r.result).toMatchObject({ decision: 'changes', notes: 'bigger boots' });
    expect(r.result.task).toBeUndefined();
    await client.close();
  });

  it('plans a queue run: the chosen tasks go first and the widget gets the words to send', async () => {
    const root = tempDir();
    const client = await connect(root, { widgets: true });
    await walker(root, client);
    const project = new Project(root);
    const ids = [];
    for (const title of ['one', 'two', 'three']) {
      const t = createTask(project, { kind: 'note', title, instructions: title, assetId: 'hero' }, 'you');
      queueTask(project, t.id, t.rev);
      ids.push(t.id);
    }
    const list = await client.callTool({ name: 'task_list', arguments: {} });
    const s = list.structuredContent as any;
    expect(s.view).toBe('queue');
    expect(s.rows.map((r: any) => r.id)).toEqual(ids);
    expect(s.rows[0]).toMatchObject({ ready: true, status: 'queued' });
    const sel = (await client.callTool({ name: 'ui_tasks_select', arguments: { ids: [ids[2], ids[0]], budgetUsd: 2 } })).structuredContent as any;
    expect(sel.prompt).toBe(`Using Atelier, complete the queued tasks ${ids[2]}, ${ids[0]} within a budget of $2.`);
    expect([ids[2], ids[0], ids[1]].map(id => readTask(project, id).priority)).toEqual([0, 1, 2]);
    const state = (await client.callTool({ name: 'ui_state', arguments: { taskIds: ids } })).structuredContent as any;
    expect(Object.values(state.tasks)).toEqual(['queued', 'queued', 'queued']);
    project.close();
    await client.close();
  });

  it('picks objects to keep from a dry run', async () => {
    const root = tempDir();
    const { client: replicate } = fakeReplicate();
    const client = await connect(root, { providers: Providers.of({ replicate }) });
    await client.callTool({ name: 'project_init', arguments: { name: 'objects', render: 'painted' } });
    const img = blank(96, 64);
    fillRect(img, 0, 0, 96, 64, [90, 140, 90]);
    fs.writeFileSync(path.join(root, 'mockup.png'), await encode(img));
    await client.callTool({ name: 'decompose_layers', arguments: { assetId: 'tavern', image: 'mockup.png', timeoutSec: 5 } });
    const dry = await client.callTool({ name: 'extract_objects', arguments: { assetId: 'tavern', dryRun: true, padding: 3 } });
    expect(dry.structuredContent).toMatchObject({ view: 'objects', assetId: 'tavern', args: { assetId: 'tavern', padding: 3 } });
    const objects = (await client.callTool({ name: 'ui_objects', arguments: { args: (dry.structuredContent as any).args } })).structuredContent as any;
    expect(objects.objects).toHaveLength(3);
    expect(objects.objects[0].thumb).toMatch(/^data:image\/png;base64,/);
    const cut = await client.callTool({ name: 'extract_objects', arguments: { assetId: 'tavern', padding: 3, only: [1, 3], names: ['crate', 'lamp'] } });
    expect(textOf(cut)).toMatch(/2 object\(s\)/);
    expect(textOf(cut)).toMatch(/→ asset crate/);
    expect(textOf(cut)).toMatch(/→ asset lamp/);
    expect(textOf(cut)).toMatch(/skipped .*: not chosen/);
    const bad = await client.callTool({ name: 'extract_objects', arguments: { assetId: 'tavern', only: [9], dryRun: true } });
    expect(textOf(bad)).toMatch(/No object 9/);
    await client.close();
  });

  it('previews an export through the packages, with its images inline', async () => {
    const root = tempDir();
    const client = await connect(root);
    await walker(root, client);
    const before = await client.callTool({ name: 'ui_export_preview', arguments: { assetId: 'hero' } });
    expect(textOf(before)).toMatch(/hasn't been exported yet/);
    const exp = await client.callTool({ name: 'export_asset', arguments: { assetId: 'hero' } });
    expect(exp.structuredContent).toMatchObject({ view: 'export', assetId: 'hero' });
    const b = (await client.callTool({ name: 'ui_export_preview', arguments: { assetId: 'hero' } })).structuredContent as any;
    expect(b.content.find((i: any) => i.type === 'image').args[0]).toMatch(/^data:image\/png;base64,/);
    expect(b.content.map((i: any) => i.name)).toEqual(expect.arrayContaining(['hero-sheet', 'hero-atlas', 'hero-sprite']));
    expect(b.scripts.map((s: any) => s.name)).toEqual(['content-manager', 'texture-atlas', 'sprite']);
    for (const s of b.scripts) expect(s.code ?? s.url).toBeTruthy();
    expect(b).toMatchObject({ canvas: { width: 32, height: 32 }, pixel: true, processors: { sprite: 'sprite' } });
    await client.close();
  });

  it('shows spend and balances', async () => {
    const root = tempDir();
    const client = await connect(root);
    await client.callTool({ name: 'project_init', arguments: { name: 'spend' } });
    const usage = await client.callTool({ name: 'usage_report', arguments: {} });
    expect(usage.structuredContent).toMatchObject({ view: 'spend', budget: { session: { usd: 0 } } });
    const bal = await client.callTool({ name: 'usage_balance', arguments: {} });
    expect(bal.structuredContent).toMatchObject({ view: 'balance', list: [] });
    await client.close();
  });
});
