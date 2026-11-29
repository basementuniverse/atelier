import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Project } from '../src/core/project.js';
import { Providers } from '../src/providers/registry.js';
import { generateImage } from '../src/core/generate.js';
import { importFrames, normaliseAsset } from '../src/core/ops.js';
import { createMaskRequest, createPickRequest, createReviewRequest, submitRequest, waitForRequest } from '../src/core/human.js';
import { blank, decode, encode } from '../src/image/raw.js';
import { assertBudget, BudgetError, recordCost } from '../src/core/costs.js';
import { startWebServer, type WebServer } from '../src/web/server.js';
import { fileKey, projectToken, TOKEN_HEADER } from '../src/web/access.js';
import { fillRect, tempDir, walkFrames } from './helpers.js';
import { fakeLudo } from './fakes.js';

const servers: WebServer[] = [];
afterEach(async () => {
  while (servers.length) await servers.pop()!.close();
});

async function setup() {
  const project = new Project(tempDir());
  project.init({ name: 'webtest', render: 'painted' });
  project.createAsset({ id: 'hero', description: 'fox', canvas: { width: 32, height: 32 }, directions: '4' });
  const ludo = fakeLudo();
  const providers = Providers.of({ ludo: ludo.client });
  const web = await startWebServer(project, providers, { port: 0 });
  servers.push(web);
  const call = async (p: string, init: RequestInit = {}) => {
    const res = await fetch(`${web.url}${p}`, {
      ...init,
      headers: init.body ? { 'Content-Type': 'application/json', ...(init.headers ?? {}) } : init.headers,
    });
    const type = res.headers.get('content-type') ?? '';
    return { status: res.status, body: type.includes('json') ? await res.json() : await res.text() };
  };
  return { project, providers, web, call };
}

/** Raw request with a custom Host header (fetch won't let us set it) */
function rawGet(port: number, p: string, host: string, headers: Record<string, string> = {}): Promise<number> {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: p, headers: { Host: host, ...headers } }, res => {
      res.resume();
      resolve(res.statusCode ?? 0);
    }).on('error', reject);
  });
}

describe('database', () => {
  it('migrates Phase 0 pending.json files into the jobs table', () => {
    const project = new Project(tempDir());
    project.init({});
    project.createAsset({ id: 'old', description: 'x', canvas: { width: 16, height: 16 } });
    const op = { id: 'gen_1', kind: 'animation', provider: 'pixellab', createdAt: new Date().toISOString(), jobs: [{ jobId: 'j' }], request: {} };
    fs.writeFileSync(path.join(project.assetDir('old'), 'pending.json'), JSON.stringify([op]));
    expect(project.pending('old').map(p => p.id)).toEqual(['gen_1']);
    expect(fs.existsSync(path.join(project.assetDir('old'), 'pending.json'))).toBe(false);
    expect(fs.readFileSync(path.join(project.art, '.gitignore'), 'utf8')).toMatch(/\.atelier\/\*\.db\*/);
  });

  it('starts a new project with caps that hold for units with no USD rate, and leaves an old one alone', () => {
    const project = new Project(tempDir());
    project.init({});
    expect(project.config().budgets).toMatchObject({ perSessionUsd: 5, perDayUsd: 10, perSessionUnits: { 'ludo:credits': 100 }, perDayUnits: { 'pixellab:generations': 200 } });
    expect(() => assertBudget(project, 'openai', { amount: 6, unit: 'usd', usd: 6 })).toThrow(/perSessionUsd/);
    expect(() => assertBudget(project, 'ludo', { amount: 101, unit: 'credits' })).toThrow(/ludo:credits/);
    expect(() => assertBudget(project, 'pixellab', { amount: 101, unit: 'generations' })).toThrow(/pixellab:generations/);
    project.updateConfig({ budgets: { perSessionUsd: null, perDayUsd: null } });
    project.init({});
    expect(project.config().budgets.perDayUsd).toBeUndefined();
  });

  it('keeps spend per session and enforces caps', () => {
    const project = new Project(tempDir());
    project.init({});
    project.updateConfig({ budgets: { perSessionUsd: 1 } });
    recordCost(project, { provider: 'openai', op: 'generate_image', usage: { amount: 0.6, unit: 'usd', usd: 0.6 } });
    expect(() => assertBudget(project, 'openai', { amount: 0.3, unit: 'usd', usd: 0.3 })).not.toThrow();
    expect(() => assertBudget(project, 'openai', { amount: 0.5, unit: 'usd', usd: 0.5 })).toThrow(BudgetError);
    // a new Project instance is a new session
    const next = new Project(project.root);
    expect(() => assertBudget(next, 'openai', { amount: 0.5, unit: 'usd', usd: 0.5 })).not.toThrow();
    expect(next.db().spend().usd).toBeCloseTo(0.6);
  });
});

describe('human requests', () => {
  it('picks a candidate and closes the request', async () => {
    const { project, providers } = await setup();
    await generateImage(project, providers, { assetId: 'hero', n: 3, timeoutSec: 5 });
    const req = createPickRequest(project, { assetId: 'hero' });
    expect(req.payload.candidates).toHaveLength(3);
    const waiting = waitForRequest(project, req.id, 5, 10);
    await submitRequest(project, req.id, { index: 3, note: 'best silhouette' });
    const done = await waiting;
    expect(done.status).toBe('done');
    expect(done.result).toMatchObject({ index: 3, animation: 'stand', direction: 's' });
    expect(project.listFrameFiles('hero', 'raw', 'stand', 's')).toHaveLength(1);
    await expect(submitRequest(project, req.id, { index: 1 })).rejects.toThrow(/already done/);
  });

  it('applies a review: status, notes, and pivot changes re-normalise', async () => {
    const { project } = await setup();
    const frames = await walkFrames(4, 32);
    fs.mkdirSync(path.join(project.root, 'in'));
    frames.forEach((b, i) => fs.writeFileSync(path.join(project.root, 'in', `${i}.png`), b));
    await importFrames(project, { assetId: 'hero', animation: 'walk', direction: 's', files: frames.map((_, i) => `in/${i}.png`) });
    await normaliseAsset(project, { assetId: 'hero' });
    const before = fs.readFileSync(project.listFrameFiles('hero', 'frames', 'walk', 's')[0]);
    const req = createReviewRequest(project, { assetId: 'hero' });
    const done = await submitRequest(project, req.id, { decision: 'approved', notes: 'lovely', pivot: { x: 12, y: 28 }, baselineY: 28 });
    expect(done.result).toMatchObject({ decision: 'approved', renormalised: true });
    const asset = project.asset('hero');
    expect(asset).toMatchObject({ status: 'approved', reviewNotes: 'lovely', pivot: { x: 12, y: 28 }, baselineY: 28 });
    expect(fs.readFileSync(project.listFrameFiles('hero', 'frames', 'walk', 's')[0])).not.toEqual(before);
  });
});

describe('mask requests', () => {
  it('saves a painted mask as white = change and records it without staling the export', async () => {
    const { project, providers, call } = await setup();
    await generateImage(project, providers, { assetId: 'hero', timeoutSec: 5 });
    const req = await createMaskRequest(project, { assetId: 'hero', focus: 'the shield' });
    expect(req.payload).toMatchObject({ animation: 'stand', direction: 's', frame: 1, width: 32, height: 32 });
    const got = await call(`/api/requests/${req.id}`);
    expect(got.body.image).toMatch(/^\/files\/assets\/hero\/raw\/stand\/s\/0001\.png\?k=[\w-]+&v=\w+$/);

    // what the painter sends: painted pixels opaque, the rest transparent
    const painted = blank(32, 32);
    fillRect(painted, 4, 4, 8, 8, [255, 45, 111]);
    const empty = await call(`/api/requests/${req.id}`, { method: 'POST', body: JSON.stringify({ mask: `data:image/png;base64,${(await encode(blank(32, 32))).toString('base64')}` }) });
    expect(empty.body.error).toMatch(/empty/);
    const wrong = await call(`/api/requests/${req.id}`, { method: 'POST', body: JSON.stringify({ mask: `data:image/png;base64,${(await encode(blank(16, 16))).toString('base64')}` }) });
    expect(wrong.body.error).toMatch(/16×16; the frame is 32×32/);
    const posted = await call(`/api/requests/${req.id}`, {
      method: 'POST',
      body: JSON.stringify({ mask: `data:image/png;base64,${(await encode(painted)).toString('base64')}`, note: 'shield only' }),
    });
    expect(posted.body.status).toBe('done');
    expect(posted.body.result).toMatchObject({ mask: `art/assets/hero/masks/${req.id}.png`, coverage: 0.063 });

    const mask = await decode(path.join(project.root, posted.body.result.mask));
    const at = (x: number, y: number) => [...mask.data.subarray((y * 32 + x) * 4, (y * 32 + x) * 4 + 4)];
    expect(at(5, 5)).toEqual([255, 255, 255, 255]);
    expect(at(20, 20)).toEqual([0, 0, 0, 255]);
    expect(project.provenance('hero').at(-1)).toMatchObject({ op: 'human_mask', affectsExport: false });
    expect((await call(`/api/requests/${req.id}`)).body.mask).toMatch(/masks/);
  });

  it('needs a raw frame to paint on', async () => {
    const { project } = await setup();
    await expect(createMaskRequest(project, { assetId: 'hero' })).rejects.toThrow(/No raw frame 1 at stand\/s/);
  });
});

describe('web app', () => {
  it('serves the client, vendor modules and status', async () => {
    const { call, web } = await setup();
    const index = await call('/');
    expect(index.status).toBe(200);
    expect(index.body).toMatch(/importmap/);
    expect((await call('/app.js')).status).toBe(200);
    for (const v of ['preact.mjs', 'hooks.mjs', 'htm.mjs']) expect((await call(`/vendor/${v}`)).status).toBe(200);
    // the logo (Phase 11): the favicon, the header's icon and the empty states' logo
    expect(index.body).toMatch(/<link rel="icon" type="image\/png" href="\/atelier-icon.png" \/>/);
    for (const f of ['atelier-icon.png', 'atelier-logo.png']) {
      const res = await fetch(`${web.url}/${f}`);
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toBe('image/png');
    }
    const status = await call('/api/status');
    expect(status.body).toMatchObject({ project: { name: 'webtest' }, assets: 1, openRequests: 0, budget: { session: { usd: 0 } } });
  });

  it('serves the history, newest first and by asset', async () => {
    const { project, call } = await setup();
    project.createAsset({ id: 'crate', description: 'box', canvas: { width: 32, height: 32 }, directions: '1' });
    project.editAsset('hero', { status: 'approved' }, 'web_edit');
    project.record({ assetId: 'crate', op: 'import_frames', note: 'a', request: { secret: 1 } });
    const all = (await call('/api/history')).body;
    expect(all.map((e: { op: string }) => e.op)).toEqual(['import_frames', 'web_edit']);
    expect(all[0].request).toBeUndefined();
    expect((await call('/api/history?assetId=hero')).body).toHaveLength(1);
  });

  it('shows and edits the style guide', async () => {
    const { project, call } = await setup();
    fs.mkdirSync(path.join(project.styleDir, 'refs'), { recursive: true });
    fs.writeFileSync(path.join(project.styleDir, 'refs', 'look.png'), await encode(blank(4, 4)));
    fs.writeFileSync(path.join(project.styleDir, 'palette.hex'), '#112233\n; a comment\n#aabbcc\n');
    fs.writeFileSync(path.join(project.styleDir, 'palette.png'), await encode(blank(2, 1)));
    project.updateStyleGuide({ palette: { file: 'palette.hex' }, promptPrefix: 'muted', negative: ['text'] });

    const view = (await call('/api/style')).body;
    expect(view.palette).toEqual({ file: 'palette.hex', found: true, colours: ['#112233', '#aabbcc'] });
    expect(view.prompt).toBe('<the asset>. Style: muted. Avoid: text');
    expect(view.references).toEqual([]);
    // the palette's own strip is not offered as a reference
    expect(view.available.map((r: { file: string }) => r.file)).toEqual(['refs/look.png']);
    expect((await fetch(`${servers[0].url}${view.available[0].url}`)).headers.get('content-type')).toBe('image/png');

    const saved = await call('/api/style', {
      method: 'PATCH',
      body: JSON.stringify({ promptPrefix: 'bright', negative: [], notes: 'n', palette: { enforce: 'warn' }, references: ['refs/look.png'] }),
    });
    expect(saved.status).toBe(200);
    expect(project.styleGuide()).toMatchObject({ promptPrefix: 'bright', negative: [], notes: 'n', palette: { file: 'palette.hex', enforce: 'warn' }, references: ['refs/look.png'] });
    expect(saved.body.available).toEqual([]);
    expect(saved.body.references[0].url).toMatch(/refs\/look\.png\?k=[\w-]+&v=\w+$/);
  });

  it('refuses style edits it has no business making', async () => {
    const { project, call } = await setup();
    const patch = (body: unknown) => call('/api/style', { method: 'PATCH', body: JSON.stringify(body) });
    expect((await patch({ render: 'pixel' })).status).toBe(400);
    expect((await patch({ palette: { file: 'x.hex' } })).status).toBe(400);
    expect((await patch({ references: ['refs/none.png'] })).status).toBe(400);
    expect((await patch({ references: ['../atelier.json'] })).status).toBe(403);
    expect(project.styleGuide().references).toEqual([]);
  });

  it('runs the pick flow over HTTP', async () => {
    const { project, providers, call } = await setup();
    await generateImage(project, providers, { assetId: 'hero', n: 2, timeoutSec: 5 });
    const req = createPickRequest(project, { assetId: 'hero' });
    const got = await call(`/api/requests/${req.id}`);
    expect(got.body.candidates).toHaveLength(2);
    const img = await fetch(`${servers[0].url}${got.body.candidates[0]}`);
    expect(img.headers.get('content-type')).toBe('image/png');
    const posted = await call(`/api/requests/${req.id}`, { method: 'POST', body: JSON.stringify({ index: 1 }) });
    expect(posted.body.status).toBe('done');
    expect((await call('/api/requests?status=pending')).body).toEqual([]);
    expect((await call('/api/ledger')).body[0]).toMatchObject({ provider: 'ludo', unit: 'credits' });
  });

  it('edits an asset and validates the patch', async () => {
    const { call, project } = await setup();
    const ok = await call('/api/assets/hero', { method: 'PATCH', body: JSON.stringify({ pivot: { x: 10, y: 29 }, attachmentPoints: { hand: { x: 20, y: 18 } } }) });
    expect(ok.status).toBe(200);
    expect(project.asset('hero').attachmentPoints).toEqual({ hand: { x: 20, y: 18 } });
    await call('/api/assets/hero', { method: 'PATCH', body: JSON.stringify({ attachmentPoints: { hand: null } }) });
    expect(project.asset('hero').attachmentPoints).toEqual({});
    const bad = await call('/api/assets/hero', { method: 'PATCH', body: JSON.stringify({ id: 'renamed' }) });
    expect(bad.status).toBe(400);
  });

  it('refuses foreign hosts, cross-origin writes, non-JSON writes and path traversal', async () => {
    const { call, web, project } = await setup();
    const token = projectToken(project.root);
    expect(await rawGet(web.port, '/api/status', 'evil.example:80', { [TOKEN_HEADER]: token })).toBe(403);
    expect(await rawGet(web.port, '/api/status', `localhost:${web.port}`, { [TOKEN_HEADER]: token })).toBe(200);
    const cross = await call('/api/assets/hero', { method: 'PATCH', body: '{}', headers: { Origin: 'http://evil.example' } });
    expect(cross.status).toBe(403);
    const form = await fetch(`${web.url}/api/assets/hero`, { method: 'PATCH', body: 'a=b', headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
    expect(form.status).toBe(415);
    expect(await rawGet(web.port, `/files/..%2F..%2Fetc%2Fpasswd?k=${fileKey(token)}`, `127.0.0.1:${web.port}`)).toBe(403);
  });
});

describe('web app registry', () => {
  it('lists the other running projects with their open requests', async () => {
    const a = await setup();
    const b = await setup();
    b.project.updateConfig({ name: 'other-game' });
    createReviewRequest(b.project, { assetId: 'hero' });
    const list = (await a.call('/api/instances')).body;
    const self = list.find((i: any) => i.self);
    const other = list.find((i: any) => i.root === b.project.root);
    expect(self).toMatchObject({ root: a.project.root, url: a.web.url, openRequests: 0 });
    expect(other.open).toBe(`${b.web.url}/?token=${projectToken(b.project.root)}#/work`);
    expect(other).toMatchObject({ name: 'other-game', url: b.web.url, openRequests: 1, self: false });
  });

  it('drops entries for processes that are gone, and frees its own on close', async () => {
    const { registerInstance, listInstances } = await import('../src/web/registry.js');
    registerInstance({ pid: 2 ** 22 + 12345, port: 1, url: 'http://127.0.0.1:1', root: '/nowhere', name: 'ghost', kind: 'web', startedAt: new Date().toISOString() });
    expect(listInstances().some(i => i.name === 'ghost')).toBe(false);
    const { web } = await setup();
    expect(listInstances().some(i => i.url === web.url)).toBe(true);
    await servers.pop()!.close();
    expect(listInstances().some(i => i.url === web.url)).toBe(false);
  });

  it('gives each project a stable default port', async () => {
    const { defaultPort } = await import('../src/web/registry.js');
    const p = defaultPort('/home/someone/game-a');
    expect(p).toBe(defaultPort('/home/someone/game-a/'));
    expect(p).toBeGreaterThanOrEqual(4870);
    expect(p).toBeLessThan(4970);
    expect(new Set(['a', 'b', 'c', 'd', 'e'].map(n => defaultPort(`/games/${n}`))).size).toBeGreaterThan(1);
  });
});
