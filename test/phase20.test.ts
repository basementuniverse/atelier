// Phase 20: widgets, round two. Painting, posing and pointing as widgets (the
// mask painter, skeleton editor and markup answered in the conversation), the
// look widget on annotate_frames, full screen, and elicitation for small
// confirmations where the client can ask.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { ElicitRequestSchema, type ElicitResult } from '@modelcontextprotocol/sdk/types.js';
import { createServer, type ServerOptions } from '../src/mcp/server.js';
import { buildWidgetHtml } from '../src/mcp/apps.js';
import { Project } from '../src/core/project.js';
import { createSkeleton } from '../src/core/rig.js';
import { saveMotion } from '../src/core/motions.js';
import { createTask, queueTask } from '../src/core/tasks.js';
import { Providers } from '../src/providers/registry.js';
import { blank, encode } from '../src/image/raw.js';
import { fakeLudo } from './fakes.js';
import { figurePng, fillRect, tempDir, walkFrames } from './helpers.js';
import { character, walk } from './rigs.js';

type Answer = (params: { message: string; requestedSchema: any }) => ElicitResult;

/** A client that renders MCP Apps, or takes elicitation (answering with `answer`), or neither */
async function connect(root: string, opts: ServerOptions & { widgets?: boolean; answer?: Answer } = {}) {
  const server = createServer(root, opts);
  const capabilities: Record<string, unknown> = {};
  if (opts.widgets) capabilities.extensions = { 'io.modelcontextprotocol/ui': { mimeTypes: ['text/html;profile=mcp-app'] } };
  if (opts.answer) capabilities.elicitation = { form: {} };
  const client = new Client({ name: 'test', version: '0' }, { capabilities } as never);
  const asked: { message: string; requestedSchema: any }[] = [];
  if (opts.answer) {
    client.setRequestHandler(ElicitRequestSchema, async req => {
      const params = req.params as { message: string; requestedSchema: any };
      asked.push(params);
      return opts.answer!(params);
    });
  }
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  return { client, asked };
}

const textOf = (r: any) => r.content.filter((c: any) => c.type === 'text').map((c: any) => c.text).join('\n');
/** task_list's first text: the list as JSON */
const listed = (r: any) => JSON.parse(r.content[0].text);
const images = (r: any) => r.content.filter((c: any) => c.type === 'image');

async function walker(root: string, client: Client) {
  await client.callTool({ name: 'project_init', arguments: { name: 'p20', render: 'pixel' } });
  await client.callTool({ name: 'project_config_update', arguments: { patch: { web: { port: 0 } } } });
  await client.callTool({ name: 'asset_create', arguments: { id: 'hero', description: 'hero', canvas: { width: 32, height: 32 }, directions: '4' } });
  const project = new Project(root);
  for (const d of ['s', 'w', 'n']) project.writeFrames('hero', 'raw', 'walk', d, await walkFrames(4, 32));
  project.updateAsset('hero', { animations: { walk: { frames: 4, fps: 8, mode: 'repeat' } } });
  createSkeleton(project);
  project.close();
  await client.callTool({ name: 'normalise_frames', arguments: { assetId: 'hero' } });
}

describe('painting and posing in the conversation', () => {
  it('lists the new views and the tools only they call', async () => {
    const { client } = await connect(tempDir());
    const { tools } = await client.listTools();
    const withView = tools.filter(t => (t._meta as any)?.ui?.resourceUri).map(t => t.name);
    for (const name of ['human_mask', 'human_pose', 'human_annotate', 'annotate_frames']) expect(withView).toContain(name);
    const appOnly = tools.filter(t => (t._meta as any)?.ui?.visibility?.join() === 'app').map(t => t.name);
    expect(appOnly).toEqual(expect.arrayContaining(['ui_request', 'ui_pose_preview']));
    // the widget links the shared painters (web/ui/mask.js, pose.js, marks.js) and offers full screen
    const html = buildWidgetHtml();
    for (const name of ['MaskEditor', 'PoseEditor', 'MarkupEditor', 'availableDisplayModes', 'requestDisplayMode']) expect(html).toContain(name);
    await client.close();
  });

  it('paints a mask in the widget, and the mask is where edit_image wants it', async () => {
    const root = tempDir();
    const { client } = await connect(root, { widgets: true });
    await walker(root, client);
    const r = await client.callTool({ name: 'human_mask', arguments: { assetId: 'hero', animation: 'walk', direction: 'w', frame: 2, focus: 'the hat' } });
    expect(textOf(r)).toMatch(/can paint a mask in the widget shown/);
    const s = r.structuredContent as any;
    expect(s).toMatchObject({ view: 'mask', assetId: 'hero', at: 'walk/w/2', focus: 'the hat', pixel: true, requestId: expect.stringMatching(/^hum_/) });

    const req = (await client.callTool({ name: 'ui_request', arguments: { id: s.requestId } })).structuredContent as any;
    expect(req).toMatchObject({ kind: 'mask', status: 'pending', payload: { width: 32, height: 32, animation: 'walk', direction: 'w', frame: 2 } });
    expect(req.image).toMatch(/^data:image\/png;base64,/);
    expect(req.mask).toBeUndefined();

    const img = blank(32, 32);
    fillRect(img, 0, 0, 32, 32, [0, 0, 0]);
    fillRect(img, 8, 8, 8, 8, [255, 255, 255]);
    const mask = `data:image/png;base64,${(await encode(img)).toString('base64')}`;
    const done = (await client.callTool({ name: 'ui_request_submit', arguments: { id: s.requestId, result: { mask, note: 'just the hat' } } })).structuredContent as any;
    expect(done.result).toMatchObject({ mask: `art/assets/hero/masks/${s.requestId}.png`, animation: 'walk', direction: 'w', frame: 2, note: 'just the hat' });
    expect(done.result.coverage).toBeCloseTo(64 / 1024, 2);
    expect(fs.existsSync(path.join(root, done.result.mask))).toBe(true);
    // an old widget shows the saved mask, and knows it's answered
    const after = (await client.callTool({ name: 'ui_request', arguments: { id: s.requestId } })).structuredContent as any;
    expect(after).toMatchObject({ status: 'done' });
    expect(after.mask).toMatch(/^data:image\/png;base64,/);
    await client.close();
  });

  it('places joints in the widget: the stills, a motion played on unsaved joints, the poses saved', async () => {
    const root = tempDir();
    const { client } = await connect(root, { widgets: true });
    await walker(root, client);
    const r = await client.callTool({ name: 'human_pose', arguments: { assetId: 'hero', animation: 'walk', directions: ['s', 'w'], motion: 'walk' } });
    const s = r.structuredContent as any;
    expect(s).toMatchObject({ view: 'pose', assetId: 'hero' });
    const req = (await client.callTool({ name: 'ui_request', arguments: { id: s.requestId } })).structuredContent as any;
    expect(Object.keys(req.stills)).toEqual(['s', 'w']);
    expect(req.stills.s).toMatch(/^data:image\/png;base64,/);
    expect(req.motions).toContain('walk');
    const joints = Object.fromEntries(Object.entries(req.payload.poses.s.joints as Record<string, { x: number; y: number }>).map(([k, j]) => [k, { x: j.x, y: j.y }]));

    const preview = (await client.callTool({ name: 'ui_pose_preview', arguments: { id: s.requestId, direction: 's', joints, motion: 'walk' } })).structuredContent as any;
    expect(preview.frames).toHaveLength(8);
    expect(preview.fps).toBeGreaterThan(0);
    const bad = await client.callTool({ name: 'ui_pose_preview', arguments: { id: s.requestId, direction: 's', joints, motion: 'moonwalk' } });
    expect(bad.isError).toBe(true);

    const moved = { ...joints, 'LEFT KNEE': { x: joints['LEFT KNEE'].x + 2, y: joints['LEFT KNEE'].y } };
    const w = Object.fromEntries(Object.entries(req.payload.poses.w.joints as Record<string, { x: number; y: number }>).map(([k, j]) => [k, { x: j.x, y: j.y }]));
    const done = (await client.callTool({ name: 'ui_request_submit', arguments: { id: s.requestId, result: { poses: { s: moved, w } } } })).structuredContent as any;
    expect(done.result).toMatchObject({ changed: ['s'], saved: ['s', 'w'] });
    const project = new Project(root);
    expect(project.asset('hero').rig!.rest.s.source).toBe('human');
    project.close();
    await client.close();
  });

  it('points at things in the widget, and job_wait draws them on their frames', async () => {
    const root = tempDir();
    const { client } = await connect(root, { widgets: true });
    await walker(root, client);
    const r = await client.callTool({ name: 'human_annotate', arguments: { assetId: 'hero', question: 'which foot slides?', direction: 'w', frame: 3 } });
    const s = r.structuredContent as any;
    expect(s).toMatchObject({ view: 'annotate', assetId: 'hero', question: 'which foot slides?', stage: 'frames', start: { animation: 'walk', direction: 'w', frame: 3 } });
    const annotations = [
      { id: 1, type: 'pin', at: 'walk/w/3', x: 12, y: 28, note: 'this one' },
      { id: 2, type: 'box', at: 'walk/s/1', rect: { x: 4, y: 4, width: 10, height: 6 }, note: '' },
      { id: 3, type: 'stroke', at: 'walk/w/3', points: [[2, 2], [10, 10]], arrow: true, note: 'moves this way' },
    ];
    const done = await client.callTool({ name: 'ui_request_submit', arguments: { id: s.requestId, result: { annotations, note: 'both feet really' } } });
    expect(done.isError).toBeFalsy();
    const waited = await client.callTool({ name: 'job_wait', arguments: { id: s.requestId } });
    expect(textOf(waited)).toMatch(/"kind": "annotate"/);
    expect(textOf(waited)).toMatch(/both feet really/);
    expect(images(waited)).toHaveLength(2); // two frames carry marks
    const twice = await client.callTool({ name: 'ui_request_submit', arguments: { id: 'hum_nope', result: { annotations: [] } } });
    expect(twice.isError).toBe(true);
    await client.close();
  });

  it("shows Claude's marks in the look widget, keeping annotate_frames' pictures and text", async () => {
    const root = tempDir();
    const plain = await connect(root);
    await walker(root, plain.client);
    const marks = [{ type: 'pin', at: 'walk/s/2', x: 10, y: 20, note: 'the hand drifts' }];
    const before = await plain.client.callTool({ name: 'annotate_frames', arguments: { assetId: 'hero', annotations: marks, message: 'look here' } });
    await plain.client.close();
    const { client } = await connect(root, { widgets: true });
    const r = await client.callTool({ name: 'annotate_frames', arguments: { assetId: 'hero', annotations: marks, message: 'look here' } });
    // the text and pictures are what a host without widgets gets, request id aside
    const same = (t: string) => t.replace(/hum_[\w-]+/g, 'hum_X').replace(/127\.0\.0\.1:\d+/g, 'web');
    expect(same(textOf(r))).toBe(same(textOf(before)));
    expect(images(r)).toHaveLength(1);
    const s = r.structuredContent as any;
    expect(s).toMatchObject({ view: 'look', assetId: 'hero', stage: 'frames', message: 'look here', annotations: [{ id: 1, type: 'pin', at: 'walk/s/2', note: 'the hand drifts' }] });
    const done = (await client.callTool({ name: 'ui_request_submit', arguments: { id: s.requestId, result: { note: 'fixed it myself' } } })).structuredContent as any;
    expect(done.result).toMatchObject({ seen: true, note: 'fixed it myself' });
    expect((await client.callTool({ name: 'ui_state', arguments: { requestId: s.requestId } })).structuredContent).toMatchObject({ superseded: 'Already answered.' });
    await client.close();
  });

  it('keeps the URL and job_wait for painting where widgets do not render', async () => {
    const root = tempDir();
    const { client } = await connect(root);
    await walker(root, client);
    for (const [name, args] of [
      ['human_mask', { assetId: 'hero', animation: 'walk' }],
      ['human_annotate', { assetId: 'hero', question: 'where?' }],
    ] as const) {
      const r = await client.callTool({ name, arguments: args });
      expect(textOf(r), name).toMatch(/URL: http:\/\/127\.0\.0\.1:\d+\/\?token=[\w-]+#\/request\/hum_/);
      expect(textOf(r), name).toMatch(/job_wait/);
    }
    await client.close();
  });
});

describe('elicitation', () => {
  it("asks for a run's budget once, at the start of a run, and starts the run with it", async () => {
    const root = tempDir();
    const { client: ludo } = fakeLudo();
    const { client, asked } = await connect(root, { providers: Providers.of({ ludo }), answer: () => ({ action: 'accept', content: { budgetUsd: 3 } }) });
    await walker(root, client);
    const project = new Project(root);
    const t = createTask(project, { kind: 'edit', title: 'Bigger hat', assetId: 'hero', instructions: 'a bigger hat' }, 'you');
    queueTask(project, t.id);
    project.close();
    const first = listed(await client.callTool({ name: 'task_list', arguments: {} }));
    expect(asked).toHaveLength(1);
    expect(asked[0].message).toMatch(/1 queued task\(s\) ready to run, estimated ~\$[\d.]+.*most this run may spend/);
    expect(asked[0].requestedSchema.properties.budgetUsd).toMatchObject({ type: 'number', default: 2 });
    expect(first.run).toMatchObject({ budgetUsd: 3 });
    expect(first.tasks[0]).toHaveProperty('fitsBudget');
    await client.callTool({ name: 'task_list', arguments: {} });
    expect(asked).toHaveLength(1); // once a session
    await client.close();
  });

  it('carries on as before when the user declines, or the client cannot ask', async () => {
    for (const answer of [() => ({ action: 'decline' }) as ElicitResult, undefined]) {
      const root = tempDir();
      const { client, asked } = await connect(root, { answer });
      await walker(root, client);
      const project = new Project(root);
      queueTask(project, createTask(project, { kind: 'edit', title: 'Hat', assetId: 'hero', instructions: 'a hat' }, 'you').id);
      project.close();
      const list = listed(await client.callTool({ name: 'task_list', arguments: {} }));
      expect(list.run).toBeUndefined();
      expect(asked).toHaveLength(answer ? 1 : 0);
      // a budget given by Claude is never asked about
      const given = listed(await client.callTool({ name: 'task_list', arguments: { budgetUsd: 1 } }));
      expect(given.run).toMatchObject({ budgetUsd: 1 });
      await client.close();
    }
  });

  /** A character whose walk jumps at its loop seam: animate_transfer_motion refuses it unless acceptSeam */
  async function jumpy(root: string) {
    const p = new Project(root);
    p.init({ name: 'seam', render: 'painted' });
    character(p);
    for (const d of ['s', 'w']) p.writeFrames('kid', 'raw', 'stand', d, [await figurePng({ size: 80, canvas: 96 })]);
    p.updateAsset('kid', { animations: { stand: { frames: 1, fps: 1 } } });
    saveMotion(p, walk({ cycles: 2, drift: 0.09 }), 'project');
    p.close();
  }
  const transfer = { assetId: 'kid', animation: 'walk', motion: 'clip', directions: ['s'], videoFormat: 'gif', fitDuration: true, timeoutSec: 5 };

  it("asks the user about a jumpy seam instead of refusing, and sends only on their yes", async () => {
    const root = tempDir();
    await jumpy(root);
    const { client: ludo, calls } = fakeLudo();
    const posts = () => calls.filter(c => c.url.endsWith('/transfer-motion')).length;

    const yes = await connect(root, { providers: Providers.of({ ludo }), answer: () => ({ action: 'accept', content: { go: true } }) });
    const r = await yes.client.callTool({ name: 'animate_transfer_motion', arguments: transfer });
    expect(r.isError, textOf(r)).toBeFalsy();
    expect(yes.asked).toHaveLength(1);
    expect(yes.asked[0].message).toMatch(/jumps at its loop seam[\s\S]*Send it to the provider as it is anyway\?/);
    expect(yes.asked[0].message).not.toMatch(/acceptSeam/);
    expect(textOf(r)).toMatch(/The user was asked and said go ahead \(acceptSeam: true\)/);
    expect(posts()).toBe(1);
    await yes.client.close();

    const no = await connect(root, { providers: Providers.of({ ludo }), answer: () => ({ action: 'accept', content: { go: false } }) });
    const refused = await no.client.callTool({ name: 'animate_transfer_motion', arguments: { ...transfer, animation: 'walk2' } });
    expect(refused.isError).toBe(true);
    expect(textOf(refused)).toMatch(/the user was asked whether to go ahead anyway and said no. Don't pass acceptSeam/);
    expect(posts()).toBe(1);
    await no.client.close();

    // a client that can't ask: the refusal as it always was
    const plain = await connect(root, { providers: Providers.of({ ludo }) });
    const old = await plain.client.callTool({ name: 'animate_transfer_motion', arguments: { ...transfer, animation: 'walk3' } });
    expect(textOf(old)).toMatch(/Nothing was sent; pass acceptSeam: true to use it as it is/);
    // and passing the flag still works without asking
    const flagged = await plain.client.callTool({ name: 'animate_transfer_motion', arguments: { ...transfer, animation: 'walk3', acceptSeam: true } });
    expect(flagged.isError, textOf(flagged)).toBeFalsy();
    expect(posts()).toBe(2);
    await plain.client.close();
  }, 30_000);
});
