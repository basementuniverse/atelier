// @vitest-environment happy-dom
// Every route of the web app renders against a real server: the client split into pages/ and
// components/ (Phase 12) must not lose an import or a page, and old routes must still land.
import fs from 'node:fs';
import sharp from 'sharp';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Project } from '../src/core/project.js';
import { Providers } from '../src/providers/registry.js';
import { importFrames } from '../src/core/ops.js';
import { createAnnotateRequest, createMaskRequest, createPoseRequest, createReviewRequest } from '../src/core/human.js';
import { createSkeleton } from '../src/core/rig.js';
import { createTask } from '../src/core/tasks.js';
import { createKit } from '../src/core/kit.js';
import { addDirectionNote, saveTemplate } from '../src/core/direction.js';
import { importTileSheet } from '../src/core/tiles.js';
import { ensureSceneAsset, extractObjects } from '../src/core/layers.js';
import { startWebServer, type WebServer } from '../src/web/server.js';
import { pageUrl } from '../src/web/access.js';
import { deleteMotion, motionFrom2D, saveMotion } from '../src/core/motions.js';
import { MOTION_TEMPLATES, humanoid } from '../src/core/skeleton.js';
import { tempDir, walkFrames } from './helpers.js';

let web: WebServer;
let project: Project;
let requestId = '';
let taskId = '';
let doneId = '';
/** Phase 20: the painters moved into web/ui, shared with the widget */
let editorIds: string[] = [];
const errors: string[] = [];

/** a 2D context that draws nothing: happy-dom has no canvas */
function fakeContext(canvas: HTMLCanvasElement): unknown {
  const target: Record<string, unknown> = {
    canvas,
    getImageData: (_x: number, _y: number, w = 1, h = 1) => ({ width: w, height: h, data: new Uint8ClampedArray(Math.max(1, w * h * 4)) }),
    createImageData: (w = 1, h = 1) => ({ width: w, height: h, data: new Uint8ClampedArray(Math.max(1, w * h * 4)) }),
    measureText: () => ({ width: 10 }),
    createLinearGradient: () => ({ addColorStop() {} }),
    createRadialGradient: () => ({ addColorStop() {} }),
    createPattern: () => ({}),
    getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
  };
  return new Proxy(target, { get: (t, k) => (k in t ? t[k as string] : () => {}), set: (t, k, v) => ((t[k as string] = v), true) });
}

beforeAll(async () => {
  project = new Project(tempDir());
  project.init({ name: 'routes', render: 'painted' });
  project.createAsset({ id: 'hero', description: 'fox', canvas: { width: 32, height: 32 }, directions: '4' });
  const frames = await walkFrames(4, 32);
  const dir = path.join(project.root, 'in');
  fs.mkdirSync(dir, { recursive: true });
  frames.forEach((png, i) => fs.writeFileSync(path.join(dir, `${i}.png`), png));
  for (const d of ['s', 'w', 'n']) await importFrames(project, { assetId: 'hero', animation: 'walk', direction: d, files: frames.map((_, i) => `in/${i}.png`) });
  requestId = createReviewRequest(project, { assetId: 'hero' }).id;
  createSkeleton(project);
  editorIds = [
    (await createMaskRequest(project, { assetId: 'hero', animation: 'walk' })).id,
    (await createPoseRequest(project, { assetId: 'hero', animation: 'walk' })).id,
    createAnnotateRequest(project, { assetId: 'hero', question: 'which ear?' }).id,
  ];
  taskId = createTask(project, { kind: 'edit', title: 'Fix the ears', assetId: 'hero', instructions: 'bigger ears' }, 'you').id;
  // Phase 16: notes, templates, and an accepted task (its lesson card)
  addDirectionNote(project, {}, { text: 'dark brown outlines', kinds: ['character'] });
  addDirectionNote(project, { assetId: 'hero' }, { text: 'the tail is always up' });
  saveTemplate(project, { id: 'our-walk', title: 'Our walk', kind: 'animate', instructions: '8 frames', animations: [{ name: 'walk', frames: 8 }] });
  saveTemplate(project, { id: 'carry', title: 'Carry', recipe: { id: 'add-animation', args: { animation: 'carry' } } });
  // Phase 17: a tileset with fields, and a scene with a prop cut from it
  fs.writeFileSync(path.join(project.root, 'sheet.png'), Buffer.from(await sharp({ create: { width: 32, height: 16, channels: 4, background: { r: 90, g: 140, b: 60, alpha: 1 } } }).png().toBuffer()));
  await importTileSheet(project, { assetId: 'ground', file: 'sheet.png', tileSize: 16, names: ['grass', 'dirt'] });
  project.replaceAsset('ground', a => void (a.tileset!.tiles.grass.fields = { walkable: true }), 'test');
  fs.writeFileSync(path.join(project.root, 'mock.png'), frames[0]);
  await ensureSceneAsset(project, { assetId: 'room', image: 'mock.png' });
  await extractObjects(project, { assetId: 'room', names: ['room-fox'] });
  doneId = createTask(project, { kind: 'edit', title: 'Tail up', assetId: 'hero', instructions: 'The tail should point up.' }, 'you').id;
  const done = JSON.parse(fs.readFileSync(project.taskFile(doneId), 'utf8'));
  fs.writeFileSync(project.taskFile(doneId), JSON.stringify({ ...done, status: 'done', result: { summary: 'Raised the tail in every direction.', generations: [], requests: [], usd: 0, units: {}, at: new Date().toISOString() } }));
  // a kit with no parts: hero as its body, a bare head from hero's frames
  project.createAsset({ id: 'hero-head', description: 'bare head', canvas: { width: 64, height: 64 }, directions: '4' });
  project.writeFrames('hero-head', 'raw', 'stand', 's', [frames[0]]);
  await createKit(project, { id: 'herokit', bodies: ['hero'], head: { asset: 'hero-head', neck: { x: 32, y: 20 }, scale: 2 } });
  web = await startWebServer(project, Providers.of({}), { port: 0 });

  (window as unknown as { happyDOM: { setURL(u: string): void } }).happyDOM.setURL(pageUrl(web.url, project.root));
  HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement) {
    return fakeContext(this);
  } as unknown as HTMLCanvasElement['getContext'];
  window.addEventListener('error', e => errors.push(String((e as ErrorEvent).error?.stack ?? (e as ErrorEvent).message)));
  const consoleError = console.error;
  console.error = (...args: unknown[]) => {
    errors.push(args.map(a => (a instanceof Error ? a.stack : String(a))).join(' '));
    consoleError(...args);
  };
  document.body.innerHTML = '<div id="app"></div>';
  location.hash = '#/';
  await import('../web/app.js');
});

afterAll(async () => {
  await web?.close();
});

/** wait for the page's fetches to land and the page to settle */
async function settle(ms = 250) {
  for (let i = 0; i < 3; i++) {
    await new Promise(r => setTimeout(r, ms));
    await (window as unknown as { happyDOM: { waitUntilComplete(): Promise<void> } }).happyDOM.waitUntilComplete();
  }
}

type HappyConsole = { read(): { level: number; message: unknown[] }[]; clear(): void };
const printer = () => (window as unknown as { happyDOM: { virtualConsolePrinter: HappyConsole } }).happyDOM.virtualConsolePrinter;

async function visit(hash: string) {
  errors.length = 0;
  printer().clear();
  location.hash = hash;
  await settle();
  // uncaught errors in the page's handlers and effects reach happy-dom's console as errors (level ≥ 3)
  for (const e of printer().read()) {
    const text = e.message.map(m => (m instanceof Error ? m.stack : String(m))).join(' ');
    if (e.level >= 3 && !/ 4\d\d \(/.test(text)) errors.push(text);
  }
  const main = document.querySelector('main');
  const failed = main?.querySelector('[data-page-error]');
  if (failed) errors.push(failed.textContent ?? 'page error');
  return { text: main?.textContent ?? '', html: main?.innerHTML ?? '', errors: [...errors] };
}

describe('every route renders', () => {
  const routes = () => [
    '#/',
    '#/inbox',
    '#/queue',
    '#/assets',
    '#/asset/hero',
    '#/rig/hero',
    '#/model/hero',
    '#/motions',
    '#/new-asset',
    '#/new-reference',
    '#/history',
    '#/history/hero',
    '#/style',
    `#/request/${requestId}`,
    `#/task/${taskId}`,
    '#/task/new?asset=hero',
    '#/export/hero',
    // Phase 12's sections
    '#/direction',
    '#/production',
    '#/studio',
    '#/studio/model/hero',
    '#/studio/joints/hero',
    '#/studio/motions',
    '#/work',
    '#/work/queue',
    '#/work/runs',
    '#/ship',
    '#/ship/hero',
    '#/settings',
    '#/settings/history',
    '#/settings/history/hero',
    '#/asset/hero/overview',
    '#/asset/hero/directions',
    '#/asset/hero/animations',
    '#/asset/hero/model',
    '#/asset/hero/finishing',
    '#/asset/hero/export',
    '#/asset/hero/history',
    // Phase 13
    '#/studio/herokit',
    // Phase 16: the lesson card on an accepted task
    `#/task/${doneId}`,
    // Phase 17: the tile picker, and a scene's objects and layout
    '#/asset/ground/tiles',
    '#/asset/room',
    // Phase 20: the mask painter, skeleton editor and markup, now shared with the widget
    ...editorIds.map(id => `#/request/${id}`),
  ];

  it('renders each page without errors', async () => {
    for (const hash of routes()) {
      const r = await visit(hash);
      expect(r.errors, hash).toEqual([]);
      expect(r.text, hash).not.toMatch(/^Not found$/);
      expect(r.html.length, hash).toBeGreaterThan(20);
    }
  }, 60_000);

  it('shows standing notes, templates and the lesson from an accepted task (Phase 16)', async () => {
    expect((await visit('#/asset/hero/overview')).text).toMatch(/Standing notes[\s\S]*the tail is always up[\s\S]*dark brown outlines/);
    expect((await visit('#/direction')).text).toMatch(/dark brown outlines \(character only\)/);
    expect((await visit(`#/task/${doneId}`)).text).toMatch(/Keep this as a standing note\?[\s\S]*Raised the tail/);
    const form = await visit('#/task/new?asset=hero');
    expect(form.html).toMatch(/From a template/);
    expect(form.html).toMatch(/Save as template/);
    expect((await visit('#/new-asset')).text).toMatch(/From a template/);
  }, 60_000);

  it('shows the tile picker and a scene\'s layout (Phase 17)', async () => {
    const tiles = await visit('#/asset/ground/tiles');
    expect(tiles.text).toMatch(/Tiles \(2\)[\s\S]*grass[\s\S]*walkable/);
    const room = await visit('#/asset/room');
    expect(room.text).toMatch(/Objects in this scene[\s\S]*Find the objects[\s\S]*Layout[\s\S]*room-fox/);
  }, 60_000);

  it('blends, writes VRMA and lists Meshy\'s library on the Motions page (Phase 18)', async () => {
    // with no motion picked, so the mannequin's animation loop doesn't keep happy-dom from settling
    const page = await visit('#/studio/motions');
    expect(page.errors).toEqual([]);
    expect(page.text).toMatch(/Meshy's library[\s\S]*677 humanoid clips/);
    saveMotion(project, motionFrom2D(humanoid('h'), 'walk', MOTION_TEMPLATES['walk-8']()), 'project');
    saveMotion(project, motionFrom2D(humanoid('h'), 'run', MOTION_TEMPLATES['run-6']()), 'project');
    const get = async (p: string, init?: RequestInit) => {
      const res = await fetch(`${web.url}/api/${p}`, init);
      return { status: res.status, body: await res.json() };
    };
    const post = (p: string, body: unknown) => get(p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const meshy = await get('motions/meshy?search=walk%20carry');
    expect(meshy.status).toBe(200);
    expect(meshy.body.total).toBeGreaterThan(0);
    expect(meshy.body.clips[0]).toMatchObject({ category: expect.any(String), preview: expect.stringMatching(/^https:\/\/cdn\.meshy\.ai\//) });
    const blend = await post('motions/blend', { from: 'walk', to: 'run', frames: 6 });
    expect(blend.status).toBe(200);
    expect(blend.body.motion).toMatchObject({ id: 'walk-to-run', frames: 6 });
    const vrma = await post('motions/walk/export', {});
    expect(vrma.status).toBe(200);
    const file = await fetch(`${web.url}${vrma.body.url}`);
    expect(file.status).toBe(200);
    expect(new TextDecoder().decode((await file.arrayBuffer()).slice(0, 4))).toBe('glTF');
    for (const id of ['walk', 'run', 'walk-to-run']) deleteMotion(project, id, 'project');
  }, 60_000);

  it('opens the assistant panel beside any page (Phase 15)', async () => {
    await visit('#/');
    (document.querySelector('.chat-toggle') as HTMLButtonElement).click();
    for (const hash of ['#/', '#/asset/hero', '#/work/queue', '#/settings']) {
      const r = await visit(hash);
      expect(r.errors, hash).toEqual([]);
      expect(document.querySelector('.chat'), hash).not.toBeNull();
    }
    // no key in tests: the panel says what it needs
    expect(document.querySelector('.chat')!.textContent).toMatch(/ANTHROPIC_API_KEY/);
    expect(document.querySelector('main')!.textContent).toMatch(/Assistant and queue runs/);
    (document.querySelector('.chat-close') as HTMLButtonElement).click();
    await settle();
    expect(document.querySelector('.chat')).toBeNull();
  }, 60_000);

  it('sends the routes from before Phase 12 to their sections', async () => {
    const moved: [string, string][] = [
      ['#/inbox', '#/work'],
      ['#/queue', '#/work/queue'],
      ['#/assets', '#/production'],
      ['#/style', '#/direction'],
      ['#/history/hero', '#/settings/history/hero'],
      ['#/model/hero', '#/studio/model/hero'],
      ['#/rig/hero', '#/studio/joints/hero'],
      ['#/motions', '#/studio/motions'],
      ['#/export/hero', '#/ship/hero'],
    ];
    for (const [from, to] of moved) {
      const r = await visit(from);
      expect(location.hash, from).toBe(to);
      expect(r.errors, from).toEqual([]);
    }
  }, 60_000);
});
