#!/usr/bin/env node
/**
 * Install the packed package in a folder of its own, as a user would, and use
 * it: the CLI, the credentials file, a project, and the MCP server over stdio
 * with its web app. Needs the network (npm installs the dependencies).
 *
 *     npm run build && npm run smoke
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const windows = process.platform === 'win32';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atelier-smoke-'));
const game = path.join(dir, 'game');
const install = path.join(dir, 'install');
fs.mkdirSync(game);
fs.mkdirSync(install);
// nothing of this machine's own: no keys, config, or running web apps
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^ATELIER_|_API_KEY$|^FAL_KEY$|_API_TOKEN$/.test(k)));
Object.assign(env, { ATELIER_CONFIG_DIR: path.join(dir, 'config'), ATELIER_STATE_DIR: path.join(dir, 'state'), ATELIER_LIBRARY_DIR: path.join(dir, 'library') });

const assert = (ok, what) => {
  if (!ok) throw new Error(`Failed: ${what}`);
  console.log(`ok  ${what}`);
};
const npm = (args, cwd) => execFileSync('npm', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], shell: windows });

let client;
try {
  const tarball = path.join(dir, JSON.parse(npm(['pack', '--json', '--ignore-scripts', '--pack-destination', dir], process.cwd()))[0].filename);
  fs.writeFileSync(path.join(install, 'package.json'), '{"private":true}');
  npm(['install', '--no-audit', '--no-fund', '--ignore-scripts', tarball], install);

  const bin = path.join(install, 'node_modules', '.bin', windows ? 'atelier.cmd' : 'atelier');
  const atelier = (...args) => execFileSync(bin, args, { cwd: game, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], shell: windows });
  assert(/game art MCP server/.test(atelier('help')), 'the atelier command runs');
  assert(atelier('env').includes(path.join(dir, 'config', '.env')), 'atelier env creates the credentials file in the config folder');
  assert(windows || (fs.statSync(path.join(dir, 'config', '.env')).mode & 0o077) === 0, 'only this user can read it');
  assert(/atelier\.json/.test(atelier('init')), 'atelier init creates a project');
  assert(JSON.parse(atelier('status')).initialised, 'atelier status reads it');

  const root = path.join(install, 'node_modules', '@basementuniverse', 'atelier');
  const require = createRequire(path.join(root, 'package.json'));
  const load = id => import(pathToFileURL(require.resolve(id)).href);
  const { Client } = await load('@modelcontextprotocol/sdk/client/index.js');
  const { StdioClientTransport } = await load('@modelcontextprotocol/sdk/client/stdio.js');
  client = new Client({ name: 'smoke', version: '0' });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [path.join(root, 'dist', 'cli.js'), 'mcp', '--project', game], env, stderr: 'ignore' }));
  const { tools } = await client.listTools();
  assert(tools.length > 100 && tools.every(t => t.annotations), `the MCP server lists its tools (${tools.length}), annotated`);
  const link = (await client.callTool({ name: 'web_app', arguments: {} })).content[0].text;
  const url = new URL(link);
  for (const p of ['/', '/app.js', '/session.js', '/vendor/preact.mjs', '/vendor/htm.mjs', '/vendor/three/build/three.module.js', '/widgets']) {
    const r = await fetch(new URL(p, url.origin));
    if (!r.ok) throw new Error(`Failed: ${p} answered ${r.status}`);
  }
  console.log('ok  the web app serves its pages and libraries');
  const status = headers => fetch(new URL('/api/status', url.origin), { headers });
  assert((await status({})).status === 401, 'its API refuses a call without the token');
  assert((await status({ 'X-Atelier-Token': url.searchParams.get('token') })).ok, 'and takes one with it');
} finally {
  await client?.close().catch(() => {});
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch {
    // Windows may hold a file a moment longer: it's the temp folder
  }
}
