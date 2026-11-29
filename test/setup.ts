import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { KEYS } from '../src/core/env.js';
import { projectToken, TOKEN_HEADER } from '../src/web/access.js';
import { listInstances } from '../src/web/registry.js';

/**
 * Runs before every test file (see vitest.config.ts). `npm test` must never
 * reach a real provider: point the env loader at a file that doesn't exist
 * (so the developer's real .env is never read) and drop any keys already in
 * the shell environment. Providers then only exist when a test injects one.
 */
process.env.ATELIER_ENV_FILE = path.join(import.meta.dirname, '__no_such_dir__', '.env');
// the web app registry: a private temp dir, never the developer's ~/.local/state
process.env.ATELIER_STATE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'atelier-state-'));
// the user's own settings (queue schedules): never the developer's ~/.config
process.env.ATELIER_CONFIG_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'atelier-config-'));
// programs run only as a test says
for (const name of ['ATELIER_CLAUDE', 'ATELIER_BLENDER']) delete process.env[name];
// the shared motion library (Phase 8): a private temp dir, never the developer's ~/.local/share
process.env.ATELIER_LIBRARY_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'atelier-library-'));
for (const name of Object.values(KEYS)) delete process.env[name];
// the assistant's (Phase 15): tests inject a fake client
for (const name of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN']) delete process.env[name];

/** Belt and braces: any un-faked request to a non-local host fails loudly. */
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
const realFetch = globalThis.fetch;
globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
  // relative URLs come from the web app's pages, rendered in a DOM (test/routes.test.ts)
  const url = new URL(input instanceof Request ? input.url : String(input), (globalThis as { location?: { href: string } }).location?.href);
  if (url.protocol.startsWith('http') && !LOCAL_HOSTS.has(url.hostname)) {
    return Promise.reject(new Error(`Test tried to reach a real host: ${url.origin}. Inject a fake fetch instead.`));
  }
  // the web app's token, as its own pages send it, unless the test sends a header of its own (test/access.test.ts)
  const served = LOCAL_HOSTS.has(url.hostname) && listInstances().find(i => i.port === Number(url.port));
  const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
  if (served && !headers.has(TOKEN_HEADER)) {
    headers.set(TOKEN_HEADER, projectToken(served.root));
    return realFetch(input, { ...init, headers });
  }
  return realFetch(input, init);
}) as typeof fetch;
