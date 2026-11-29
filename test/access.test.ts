import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Project } from '../src/core/project.js';
import { Providers } from '../src/providers/registry.js';
import { buildExportFrame } from '../src/mcp/apps.js';
import { fileKey, pageUrl, projectToken, TOKEN_HEADER } from '../src/web/access.js';
import { findServing, stateDir } from '../src/web/registry.js';
import { startWebServer, type WebServer } from '../src/web/server.js';
import { figurePng, tempDir } from './helpers.js';

const servers: WebServer[] = [];
afterEach(async () => {
  while (servers.length) await servers.pop()!.close();
});

async function setup() {
  const project = new Project(tempDir());
  project.init({ name: 'access', render: 'painted' });
  project.createAsset({ id: 'hero', description: 'fox', canvas: { width: 32, height: 32 }, directions: '1' });
  project.writeFrames('hero', 'raw', 'stand', 'default', [await figurePng({ size: 32 })]);
  const web = await startWebServer(project, Providers.of({}), { port: 0 });
  servers.push(web);
  return { project, web, token: projectToken(project.root) };
}

/** A request as some other program makes it: node:http, so test/setup.ts adds no token */
function raw(web: WebServer, p: string, opts: { method?: string; headers?: Record<string, string>; body?: string } = {}) {
  return new Promise<{ status: number; headers: http.IncomingHttpHeaders; text: string }>((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: web.port, path: p, method: opts.method ?? 'GET', headers: opts.headers }, res => {
      let text = '';
      res.on('data', d => (text += d));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, text }));
    });
    req.on('error', reject);
    req.end(opts.body);
  });
}

describe("the web app's token", () => {
  it('guards every API route, reads included, and the assistant and queue runs', async () => {
    const { web, token } = await setup();
    const json = { 'Content-Type': 'application/json' };
    const routes: [string, string][] = [
      ['GET', 'status'], ['GET', 'instances'], ['GET', 'assets'], ['GET', 'work'], ['POST', 'work'], ['PATCH', 'config'], ['GET', 'assistant'],
      ['POST', 'assistant/conversations'], ['POST', 'assistant/conversations/chat_x/messages'], ['POST', 'recipes/new-prop'], ['POST', 'widget/call'], ['GET', 'export-frame'], ['GET', 'nope'],
    ];
    for (const [method, route] of routes) {
      for (const headers of [{}, { [TOKEN_HEADER]: '' }, { [TOKEN_HEADER]: 'x'.repeat(43) }, { [TOKEN_HEADER]: fileKey(token) }, { Cookie: `token=${token}` }]) {
        const r = await raw(web, `/api/${route}`, { method, headers: { ...json, ...headers } as Record<string, string>, body: method === 'GET' ? undefined : '{}' });
        expect(r.status, `${method} ${route} ${JSON.stringify(headers)}`).toBe(401);
      }
      expect((await raw(web, `/api/${route}?token=${token}`, { method, headers: json, body: method === 'GET' ? undefined : '{}' })).status, `${route} by query`).toBe(401);
    }
    expect((await raw(web, '/api/status', { headers: { [TOKEN_HEADER]: token } })).status).toBe(200);
    // a sandboxed frame's origin, even with the token
    expect((await raw(web, '/api/config', { method: 'PATCH', headers: { ...json, [TOKEN_HEADER]: token, Origin: 'null' }, body: '{}' })).status).toBe(403);
  });

  it('is one per project, kept privately, and shared by processes serving it', async () => {
    const a = await setup();
    const b = await setup();
    expect(a.token).toMatch(/^[\w-]{43}$/);
    expect(a.token).not.toBe(b.token);
    expect(projectToken(a.project.root)).toBe(a.token);
    expect((await raw(b.web, '/api/status', { headers: { [TOKEN_HEADER]: a.token } })).status).toBe(401);
    const dir = path.join(stateDir(), 'tokens');
    if (process.platform !== 'win32') {
      expect(fs.statSync(dir).mode & 0o077).toBe(0);
      for (const f of fs.readdirSync(dir)) expect(fs.statSync(path.join(dir, f)).mode & 0o077, f).toBe(0);
    }
    expect((await findServing(a.project.root))?.url).toBe(a.web.url);
    expect(pageUrl(a.web.url, a.project.root, 'work')).toBe(`${a.web.url}/?token=${a.token}#/work`);
    // a broken file is replaced
    for (const f of fs.readdirSync(dir)) if (fs.readFileSync(path.join(dir, f), 'utf8') === a.token) fs.writeFileSync(path.join(dir, f), '');
    expect(projectToken(a.project.root)).toMatch(/^[\w-]{43}$/);
  });

  it("leaves the client's own code open, with nothing secret in it, and refuses to be framed", async () => {
    const { web, token } = await setup();
    for (const p of ['/', '/app.js', '/session.js', '/style.css', '/widgets', '/vendor/preact.mjs']) {
      const r = await raw(web, p);
      expect(r.status, p).toBe(200);
      expect(r.text).not.toContain(token);
      expect(r.headers['content-security-policy']).toContain("frame-ancestors 'none'");
      expect(r.headers['access-control-allow-origin']).toBeUndefined();
    }
  });
});

describe("a game's files", () => {
  it('need their key, which is not the token', async () => {
    const { web, token } = await setup();
    const file = '/files/assets/hero/raw/stand/default/0001.png';
    expect((await raw(web, file)).status).toBe(401);
    expect((await raw(web, `${file}?k=${token}`)).status).toBe(401);
    const ok = await raw(web, `${file}?k=${fileKey(token)}`);
    expect([ok.status, ok.headers['content-type']]).toEqual([200, 'image/png']);
    const list = JSON.parse((await raw(web, '/api/assets/hero', { headers: { [TOKEN_HEADER]: token } })).text);
    expect(JSON.stringify(list)).toContain(`0001.png?k=${fileKey(token)}&v=`);
    expect(JSON.stringify(list)).not.toContain(token);
  });

  it('are never pages or scripts on the web app\'s address', async () => {
    const { project, web, token } = await setup();
    const k = `?k=${fileKey(token)}`;
    for (const name of ['x.html', 'x.js', 'x.mjs', 'x.css', 'x.xhtml', 'x.HTM']) {
      fs.writeFileSync(path.join(project.art, name), '<script>alert(1)</script>');
      const r = await raw(web, `/files/${name}${k}`);
      expect([r.status, r.headers['content-type'], r.headers['content-disposition']], name).toEqual([200, 'application/octet-stream', 'attachment']);
      expect(r.headers['x-content-type-options']).toBe('nosniff');
    }
    fs.writeFileSync(path.join(project.art, 'x.svg'), '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    const svg = await raw(web, `/files/x.svg${k}`);
    expect(svg.headers['content-type']).toBe('image/svg+xml');
    expect(svg.headers['content-security-policy']).toMatch(/^sandbox; default-src 'none'/);
    // nor under the static route
    expect((await raw(web, '/../art/x.html')).status).not.toBe(200);
    expect((await raw(web, '/..%2fart%2fx.html')).status).not.toBe(200);
  });

  it("play exports in a sandboxed frame, so the game's packages can't reach the page", () => {
    const page = fs.readFileSync('web/pages/export.js', 'utf8');
    expect(page).toMatch(/sandbox="allow-scripts"/);
    expect(page).not.toMatch(/allow-same-origin|export-player/);
    // nothing else on the web app's own pages loads the player
    for (const dir of ['web', 'web/pages', 'web/components']) {
      for (const f of fs.readdirSync(dir).filter(n => n.endsWith('.js'))) expect(fs.readFileSync(path.join(dir, f), 'utf8'), f).not.toContain('export-player.js');
    }
    const frame = buildExportFrame();
    expect(frame).toContain('atelier-export-ready');
    expect(frame).not.toMatch(/<script[^>]+src=/);
  });
});
