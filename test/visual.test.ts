import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Project } from '../src/core/project.js';
import { Providers } from '../src/providers/registry.js';
import { editImage, generateImage } from '../src/core/generate.js';
import { importFrames, normaliseAsset } from '../src/core/ops.js';
import { createAnnotateRequest, submitRequest } from '../src/core/human.js';
import { claimTask, completeTask, createBrief, createTask, readTask, rejectTask, setMarkup, TaskConflictError } from '../src/core/tasks.js';
import { estimateTask } from '../src/core/estimate.js';
import { taskImages, taskSummary } from '../src/core/taskview.js';
import { createSkeleton } from '../src/core/rig.js';
import { paintoverEdit } from '../src/image/markup.js';
import { createServer } from '../src/mcp/server.js';
import { startWebServer, type WebServer } from '../src/web/server.js';
import { blank, decode, encode } from '../src/image/raw.js';
import { fillRect, figurePng, tempDir, walkFrames } from './helpers.js';
import { fakeLudo } from './fakes.js';

const servers: WebServer[] = [];
afterEach(async () => {
  while (servers.length) await servers.pop()!.close();
});

/** A painted project with a 4-way hero walking (imported, normalised) and a fake Ludo */
async function setup() {
  const project = new Project(tempDir());
  project.init({ name: 'visual', render: 'painted' });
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

const dataUrl = (png: Buffer) => `data:image/png;base64,${png.toString('base64')}`;
const has = (providers: Providers) => (p: Parameters<Providers['has']>[0]) => providers.has(p);

async function web(project: Project, providers: Providers) {
  const w = await startWebServer(project, providers, { port: 0 });
  servers.push(w);
  return async (p: string, method = 'GET', body?: unknown) => {
    const res = await fetch(`${w.url}/api/${p}`, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, body: await res.json() };
  };
}

async function connect(root: string, providers: Providers) {
  const server = createServer(root, { providers });
  const client = new Client({ name: 'test', version: '0' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  return client;
}
const textOf = (r: any) => r.content.filter((c: any) => c.type === 'text').map((c: any) => c.text).join('\n');
const imagesOf = (r: any) => r.content.filter((c: any) => c.type === 'image');

describe('markup on tasks', () => {
  it('saves annotations, a mask and a paint-over painted on raw frames, and removes them', async () => {
    const { project } = await setup();
    const t = createTask(project, { kind: 'edit', title: 'Staff', assetId: 'hero', scope: { stage: 'frames', animation: 'walk', directions: ['w'] }, status: 'queued' }, 'you');
    const raw = await decode(project.listFrameFiles('hero', 'raw', 'walk', 'w')[1]);
    const mask = blank(raw.width, raw.height);
    fillRect(mask, 4, 4, 6, 6, [255, 255, 255]);
    const paint = blank(raw.width, raw.height);
    fillRect(paint, 5, 5, 3, 3, [200, 120, 40]);
    const marks = [{ id: 1, type: 'pin' as const, at: 'walk/w/2', x: 6, y: 6, note: 'this hand' }];
    const done = await setMarkup(project, t.id, { annotations: marks, mask: dataUrl(await encode(mask)), maskAt: 'walk/w/2', paintover: dataUrl(await encode(paint)), paintoverAt: 'walk/w/2' }, t.rev);
    expect(done.annotations).toEqual(marks);
    expect(done.attachments).toMatchObject({ mask: 'mask.png', maskAt: 'walk/w/2', paintover: 'paintover.png', paintoverAt: 'walk/w/2' });
    // the mask is stored opaque black and white, like human_mask's
    const saved = await decode(path.join(project.taskDir(t.id), 'mask.png'));
    expect([saved.data[3], saved.data[(5 * saved.width + 5) * 4]]).toEqual([255, 255]);
    // task_get draws them over their raw frame
    const { images, missing } = await taskImages(project, done);
    expect(missing).toEqual([]);
    expect(images.map(i => i.label.split(':')[0])).toEqual(['The frames this task covers, as they are now', 'Annotations on walk/w/2', 'Mask on walk/w/2', 'Paint-over on walk/w/2']);
    // paths Claude can pass straight to edit_image
    expect(taskSummary(project, done).attachments.paintover).toBe(`art/tasks/${t.id}/paintover.png`);

    // a stale rev, the wrong size, an empty mask, and a claimed task are refused
    await expect(setMarkup(project, t.id, { annotations: [] }, t.rev)).rejects.toThrow(TaskConflictError);
    await expect(setMarkup(project, t.id, { mask: dataUrl(await encode(blank(8, 8))), maskAt: 'walk/w/2' })).rejects.toThrow(/the frame is/);
    await expect(setMarkup(project, t.id, { mask: dataUrl(await encode(blank(raw.width, raw.height))), maskAt: 'walk/w/2' })).rejects.toThrow(/empty/);
    await expect(setMarkup(project, t.id, { paintover: dataUrl(await encode(paint)), paintoverAt: 'walk/w/9' })).rejects.toThrow(/No raw frame walk\/w\/9/);

    const cleared = await setMarkup(project, t.id, { mask: null }, done.rev);
    expect(cleared.attachments.mask).toBeUndefined();
    expect(fs.existsSync(path.join(project.taskDir(t.id), 'mask.png'))).toBe(false);
    claimTask(project, t.id);
    await expect(setMarkup(project, t.id, { annotations: [] })).rejects.toThrow(/before Claude claims/);
  });

  it('takes markup and new tasks with annotations through the web app, and previews what Claude sees', async () => {
    const { project, providers } = await setup();
    const call = await web(project, providers);
    const created = await call('tasks', 'POST', {
      kind: 'edit',
      title: 'Ears',
      assetId: 'hero',
      status: 'queued',
      scope: { stage: 'frames', animation: 'walk', directions: ['s'], frames: [1, 2] },
      annotations: [{ id: 1, type: 'box', at: 'walk/s/1', rect: { x: 10, y: 2, width: 8, height: 6 }, note: 'bigger ears' }],
    });
    expect(created.status).toBe(200);
    expect(created.body.task.annotations).toHaveLength(1);
    const raw = await decode(project.listFrameFiles('hero', 'raw', 'walk', 's')[0]);
    const paint = blank(raw.width, raw.height);
    fillRect(paint, 2, 2, 4, 4, [10, 200, 10]);
    const marked = await call(`tasks/${created.body.id}/markup`, 'POST', { rev: created.body.rev, paintover: dataUrl(await encode(paint)), paintoverAt: 'walk/s/1' });
    expect(marked.body.files.paintover).toMatch(/^\/files\/tasks\/.+\/paintover\.png\?k=[\w-]+&v=\w+$/);
    expect((await call(`tasks/${created.body.id}/markup`, 'POST', { rev: created.body.rev, annotations: [] })).status).toBe(409);
    expect((await call(`tasks/${created.body.id}/markup`, 'POST', { mask: 'not a png' })).status).toBe(400);
    const seen = (await call(`tasks/${created.body.id}/preview`)).body;
    expect(seen.images.map((i: any) => i.label.split(':')[0])).toEqual(['The frames this task covers, as they are now', 'Annotations on walk/s/1', 'Paint-over on walk/s/1']);
    expect(seen.images[0].url).toMatch(/^data:image\/png;base64,/);
  });
});

describe('edit_image { paintover }', () => {
  it('lays the paint over the frame and masks the painted area, grown', async () => {
    const frame = blank(32, 32);
    fillRect(frame, 8, 8, 16, 16, [60, 120, 200]);
    const paint = blank(32, 32);
    fillRect(paint, 14, 14, 2, 2, [255, 0, 0]);
    const out = await paintoverEdit(await encode(frame), await encode(paint), { grow: 3 });
    const img = await decode(out.image);
    const mask = await decode(out.mask);
    const at = (x: number, y: number) => (y * 32 + x) * 4;
    expect([...img.data.subarray(at(14, 14), at(14, 14) + 4)]).toEqual([255, 0, 0, 255]);
    expect([...img.data.subarray(at(9, 9), at(9, 9) + 3)]).toEqual([60, 120, 200]);
    // painted pixels, and pixels within 3 px of them, may change; the rest is kept
    expect(mask.data[at(14, 14)]).toBe(255);
    expect(mask.data[at(18, 15)]).toBe(255);
    expect(mask.data[at(20, 15)]).toBe(0);
    expect(out.grow).toBe(3);
    // a mask given as well is joined to it
    const extra = blank(32, 32);
    fillRect(extra, 0, 0, 2, 2, [255, 255, 255]);
    const joined = await decode((await paintoverEdit(await encode(frame), await encode(paint), { grow: 0, mask: await encode(extra) })).mask);
    expect([joined.data[at(0, 0)], joined.data[at(14, 14)], joined.data[at(15, 17)]]).toEqual([255, 255, 0]);
    await expect(paintoverEdit(await encode(frame), await encode(blank(32, 32)))).rejects.toThrow(/empty/);
    await expect(paintoverEdit(await encode(frame), await encode(blank(16, 16)))).rejects.toThrow(/the frame is 32×32/);
  });

  it('sends the painted frame and its mask to the provider', async () => {
    const { project, providers, ludo } = await setup();
    const raw = await decode(project.listFrameFiles('hero', 'raw', 'walk', 'w')[0]);
    const paint = blank(raw.width, raw.height);
    fillRect(paint, 4, 4, 3, 3, [255, 0, 0]);
    fs.writeFileSync(path.join(project.root, 'paint.png'), await encode(paint));
    const r = await editImage(project, providers, { assetId: 'hero', animation: 'walk', direction: 'w', prompt: 'a red badge', paintover: 'paint.png', timeoutSec: 5 });
    expect(r.done.length).toBe(1);
    const sent = ludo.calls.find(c => c.url.endsWith('/assets/image/edit'))!.body;
    expect(sent.mask).toMatch(/^data:image\/png;base64,/);
    expect(sent.prompt).toMatch(/a red badge\nThe image has rough paint strokes/);
    const painted = await decode(Buffer.from(sent.image.split(',')[1], 'base64'));
    expect([...painted.data.subarray(((5 * raw.width + 5) * 4), (5 * raw.width + 5) * 4 + 3)]).toEqual([255, 0, 0]);
    expect(project.provenance('hero').at(-1)!.note).toMatch(/paint-over, mask \d+%, grown \d+px/);
    await expect(editImage(project, providers, { assetId: 'hero', animation: 'walk', direction: 'w', prompt: 'x', paintover: 'nope.png' })).rejects.toThrow(/No file nope.png/);
  });
});

describe('Reject', () => {
  it('puts the scope back to its baseline and closes the task', async () => {
    const { project, providers } = await setup();
    await generateImage(project, providers, { assetId: 'hero', timeoutSec: 5 });
    const t = createTask(project, { kind: 'regenerate', title: 'Front still', assetId: 'hero', scope: { stage: 'raw', animation: 'stand', directions: ['s'] }, status: 'queued' }, 'you');
    const { task } = claimTask(project, t.id);
    const baseline = Object.values(task.baseline!)[0];
    await generateImage(project, providers, { assetId: 'hero', timeoutSec: 5 });
    // the new result looks different
    const file = project.listFrameFiles('hero', 'raw', 'stand', 's')[0];
    const before = fs.readFileSync(path.join(project.snapshotDir(t.id), 'stand', 's', path.basename(file)));
    fs.writeFileSync(file, await figurePng({ size: 64, colour: [250, 10, 10] }));
    expect(fs.readFileSync(file).equals(before)).toBe(false);
    completeTask(project, t.id, { summary: 'Redrew it' });

    const r = await rejectTask(project, t.id, 'Not this way');
    expect(r.restored).toEqual(['stand/s']);
    expect(fs.readFileSync(file).equals(before)).toBe(true);
    expect(r.task.status).toBe('cancelled');
    expect(r.task.result?.reverted).toMatchObject({ restored: ['stand/s'] });
    expect(r.task.thread.at(-1)).toMatchObject({ from: 'you', kind: 'status' });
    expect(r.task.thread.at(-1)!.text).toMatch(/^Rejected: put back stand\/s\. Not this way/);
    expect(project.provenance('hero').filter(e => e.op === 'asset_revert').at(-1)!.note).toMatch(new RegExp(`^${baseline}`));
    await expect(rejectTask(project, t.id)).rejects.toThrow(/only a task in review/);
  });

  it('says what it could not put back', async () => {
    const { project, providers } = await setup();
    const call = await web(project, providers);
    // the walk was imported: there's no generation to go back to
    const t = createTask(project, { kind: 'edit', title: 'Walk', assetId: 'hero', scope: { stage: 'frames', animation: 'walk', directions: ['w'] }, status: 'queued' }, 'you');
    claimTask(project, t.id);
    completeTask(project, t.id, { summary: 'Touched up' });
    const r = await call(`tasks/${t.id}/reject`, 'POST', {});
    expect(r.status).toBe(200);
    expect(r.body.status).toBe('cancelled');
    expect(r.body.warnings.join(' ')).toMatch(/No generation to go back to for walk\/w/);
    expect((await call(`tasks/${t.id}/reject`, 'POST', {})).status).toBe(400);
  });
});

describe('new asset brief', () => {
  it('creates the record now and queues the drawing with its references and animations', async () => {
    const { project, providers } = await setup();
    createSkeleton(project);
    const png = dataUrl(await encode(blank(8, 8)));
    const t = createBrief(project, {
      asset: { id: 'goblin', description: 'a goblin archer', canvas: { width: 96, height: 96 }, directions: '4', mirror: 'generate' },
      instructions: 'Hood up',
      animations: [
        { name: 'walk', frames: 8, fps: 10, motion: 'walk' },
        { name: 'shoot', frames: 6, fps: 12, beats: 'draw on 1-3, release on 4' },
      ],
      status: 'queued',
      references: [
        { name: 'concept.png', data: png },
        { name: 'look.png', data: png, style: true },
      ],
    });
    expect(project.asset('goblin')).toMatchObject({ canvas: { width: 96, height: 96 }, directions: ['s', 'w', 'n', 'e'], mirror: {} });
    expect(t).toMatchObject({ kind: 'brief', status: 'queued', assetId: 'goblin', instructions: 'Hood up', title: 'New character: goblin' });
    expect(t.brief?.animations.map(a => a.name)).toEqual(['walk', 'shoot']);
    expect(t.attachments.references).toEqual(['refs/concept.png']);
    expect(t.attachments.styleReferences).toEqual(['refs/look.png']);
    expect(fs.existsSync(path.join(project.styleDir, 'refs', 'look.png'))).toBe(true);
    // the estimate counts the still, its rotations and each animation in every direction
    const e = estimateTask(project, has(providers), t);
    expect(e.note).toMatch(/1 × image.*3 × rotation.*4 × animation.*4 × animation/);
    const { images } = await taskImages(project, t);
    expect(images.map(i => i.label)).toEqual(['Reference refs/concept.png', 'Style reference art/style/refs/look.png: draw in this style']);

    expect(() => createBrief(project, { asset: { id: 'goblin', description: 'x', canvas: { width: 8, height: 8 } } })).toThrow(/already exists/);
    expect(() => createBrief(project, { asset: { id: 'imp', description: 'x', canvas: { width: 8, height: 8 } }, animations: [{ name: 'fly', motion: 'flap' }] })).toThrow(/no skeleton has a motion "flap"/i);
    expect(project.hasAsset('imp')).toBe(false);

    const call = await web(project, providers);
    const opts = (await call('briefs')).body;
    expect(opts.canvases.map((c: any) => `${c.width}×${c.height}`)).toEqual(['32×32', '96×96']);
    expect(opts.motions.some((m: any) => m.motion === 'walk')).toBe(true);
    const viaWeb = await call('briefs', 'POST', { asset: { id: 'chest', kind: 'prop', description: 'an iron-bound chest', canvas: { width: 48, height: 48 }, directions: '1' } });
    expect(viaWeb.body).toMatchObject({ status: 'draft', kind: 'brief', assetId: 'chest' });
    expect((await call('briefs', 'POST', { asset: { id: 'chest', description: 'x', canvas: { width: 4, height: 4 } } })).status).toBe(400);
  });
});

describe('pointing at things', () => {
  it('asks the user to point at something and draws their answer back for Claude', async () => {
    const { project, providers } = await setup();
    const client = await connect(project.root, providers);
    const asked = await client.callTool({ name: 'human_annotate', arguments: { assetId: 'hero', question: 'Which frame pops?', animation: 'walk', direction: 'w' } });
    expect(asked.isError).toBeFalsy();
    const id = /Request (hum_\w+)/.exec(textOf(asked))![1];
    const req = project.db().request(id)!;
    expect(req).toMatchObject({ kind: 'annotate', payload: { stage: 'frames', animation: 'walk', direction: 'w', frame: 1, focus: 'Which frame pops?' } });
    await expect(submitRequest(project, id, { annotations: [] })).rejects.toThrow(/Point at something/);
    await submitRequest(project, id, { annotations: [{ id: 1, type: 'box', at: 'walk/w/3', rect: { x: 4, y: 4, width: 10, height: 10 }, note: 'this one' }], note: 'the legs' });
    const got = await client.callTool({ name: 'job_wait', arguments: { id } });
    expect(JSON.parse(textOf(got).split('\n\n')[0].split('\nPositions')[0])).toMatchObject({ kind: 'annotate', status: 'done', result: { note: 'the legs', stage: 'frames' } });
    expect(imagesOf(got)).toHaveLength(1);
    expect(() => createAnnotateRequest(project, { assetId: 'hero', question: 'x', animation: 'run' })).toThrow(/no frames frames for "run"/);
  });

  it('draws Claude\'s marks and QA findings on frames, with a page for the user', async () => {
    const { project, providers } = await setup();
    // a stray speck on one frame, for QA to find
    const file = project.listFrameFiles('hero', 'frames', 'walk', 's')[1];
    const img = await decode(file);
    fillRect(img, 1, 1, 1, 1, [0, 0, 0]);
    fs.writeFileSync(file, await encode(img));
    const client = await connect(project.root, providers);
    const r = await client.callTool({
      name: 'annotate_frames',
      arguments: { assetId: 'hero', annotations: [{ type: 'pin', at: 'walk/w/2', x: 16, y: 16, note: 'the hand drifts' }], fromQa: true, message: 'Two things' },
    });
    expect(r.isError).toBeFalsy();
    const text = textOf(r);
    expect(text).toMatch(/1\. walk\/w\/2: the hand drifts/);
    expect(text).toMatch(/2\. walk\/s\/2: stray speck/);
    // the stray, plus the sway warning QA also has on walk/s
    expect(text).toMatch(/3\. walk\/s\/1: warn: content centre sways/);
    expect(imagesOf(r).length).toBe(3);
    const id = /request (hum_\w+)/.exec(text)![1];
    const req = project.db().request(id)!;
    expect(req.kind).toBe('look');
    expect((req.payload.annotations as unknown[]).length).toBe(3);
    const done = await submitRequest(project, id, { note: 'got it' });
    expect(done.result).toMatchObject({ seen: true, note: 'got it' });
    const empty = await client.callTool({ name: 'annotate_frames', arguments: { assetId: 'hero' } });
    expect(empty.isError).toBe(true);
  });
});

describe('joints and motions from the Asset page', () => {
  async function rigged() {
    const project = new Project(tempDir());
    project.init({ name: 'rig' });
    project.updateConfig({ web: { port: 0 } });
    project.createAsset({ id: 'hero', kind: 'character', description: 'd', canvas: { width: 64, height: 64 }, directions: ['s', 'w', 'n', 'e'], mirror: { e: 'w' } });
    for (const d of ['s', 'w', 'n']) project.writeFrames('hero', 'raw', 'stand', d, [await figurePng({ size: 64 })]);
    project.writeFrames('hero', 'raw', 'walk', 's', [await figurePng({ size: 64 }), await figurePng({ size: 64, phase: 1 })]);
    createSkeleton(project);
    project.updateAsset('hero', { defaultAnimation: 'stand', animations: { stand: { frames: 1 }, walk: { frames: 8, fps: 10, skeleton: { id: 'humanoid', animation: 'walk', pad: 0 } } } });
    return project;
  }

  it('applies joints at once, names the frames to redraw, and plays unsaved motions', async () => {
    const project = await rigged();
    const call = await web(project, new Providers());
    const rig = (await call('assets/hero/rig')).body;
    expect(Object.keys(rig.poses)).toEqual(['s', 'w', 'n']);
    expect(rig.stills.s).toMatch(/^\/files\/assets\/hero\/raw\/stand\/s\//);
    expect(rig.motions).toContain('walk');
    expect(rig.drawnFrom).toEqual({ walk: { skeleton: 'humanoid', motion: 'walk' } });
    const pose = (d: string) => Object.fromEntries(Object.entries(rig.poses[d].joints as Record<string, { x: number; y: number }>).map(([k, j]) => [k, { x: j.x, y: j.y }]));
    const s = pose('s');
    s.NECK = { x: s.NECK.x + 2, y: s.NECK.y };
    const saved = await call('assets/hero/rig', 'POST', { poses: { s, w: pose('w') }, note: 'neck was off' });
    expect(saved.body).toMatchObject({ changed: ['s'], redraw: ['walk/s'], note: 'neck was off' });
    expect(project.asset('hero').rig!.rest.s.source).toBe('human');
    // a person's edit, not tagged to anyone's task
    expect(project.provenance('hero').at(-1)).toMatchObject({ op: 'web_pose' });

    const motion = structuredClone(project.skeleton('humanoid').animations.walk);
    const played = (await call('assets/hero/rig/preview', 'POST', { direction: 's', joints: s, motion: 'walk' })).body;
    motion.frames = 4;
    motion.duration = 0.5;
    const draft = (await call('assets/hero/rig/preview', 'POST', { direction: 's', joints: s, motion: 'walk', draft: motion })).body;
    expect(played.frames).toHaveLength(8);
    expect(draft).toMatchObject({ fps: 8 });
    expect(draft.frames).toHaveLength(4);
    expect((await call('assets/hero/rig', 'POST', { poses: { x: s } })).status).toBe(400);
  });

  it('saves a motion from the keyframe strip and lists what was drawn from it', async () => {
    const project = await rigged();
    const call = await web(project, new Providers());
    const walk = structuredClone(project.skeleton('humanoid').animations.walk);
    const bone = Object.keys(walk.tracks).find(k => !k.startsWith('root'))!;
    walk.tracks[bone].stops[0].value += 10;
    const r = await call('skeletons/humanoid/motions/walk', 'POST', walk);
    expect(r.status).toBe(200);
    expect(r.body.redraw).toEqual([{ assetId: 'hero', animation: 'walk', directions: ['s'] }]);
    expect(project.skeleton('humanoid').animations.walk.tracks[bone].stops[0].value).toBe(walk.tracks[bone].stops[0].value);
    expect(project.provenance().at(-1)).toMatchObject({ op: 'web_motion', affectsExport: false });
    expect((await call('skeletons/humanoid/motions/walk', 'POST', { ...walk, tracks: { tail: { stops: [{ progress: 0, value: 1 }] } } })).body.error).toMatch(/no bone tail/);
    expect((await call('skeletons/humanoid/motions/walk', 'POST', { ...walk, contacts: [99] })).status).toBe(400);
    expect((await call('skeletons/humanoid/motions/Bad Name', 'POST', walk)).status).toBe(400);
    // a new motion, copied from walk
    expect((await call('skeletons/humanoid/motions/sneak', 'POST', walk)).body.redraw).toEqual([]);
    expect(project.skeleton('humanoid').animations.sneak).toBeDefined();
  });
});
