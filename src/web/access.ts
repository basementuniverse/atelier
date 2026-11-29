import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { log } from '../core/env.js';
import { stateDir } from './registry.js';

/**
 * Who may use a project's web app: whoever holds its token. The links Atelier
 * gives out carry it (`/?token=…#/route`); the page keeps it in its own
 * localStorage and sends it as a header with every API call, so other users
 * and sandboxed programs on this machine can't spend or change anything, and
 * neither can another site (a custom header needs a CORS preflight, which is
 * never answered). It isn't a cookie, because cookies on 127.0.0.1 are sent to
 * every port.
 *
 * A token is made once per project and kept in the user's state folder, so
 * open tabs and old links survive restarts, and an MCP server can reuse the
 * web app another process serves. Delete the file to change it.
 */

export const TOKEN_HEADER = 'x-atelier-token';

const VALID = /^[A-Za-z0-9_-]{43}$/;
/** Tokens that couldn't be written to disk: for this process only */
const unsaved = new Map<string, string>();

function keyOf(root: string): string {
  let real = path.resolve(root);
  try {
    real = fs.realpathSync(real);
  } catch {
    // not there (any more): its path is the best there is
  }
  return crypto.createHash('sha256').update(real).digest('hex').slice(0, 32);
}

function read(file: string): string | undefined {
  try {
    const token = fs.readFileSync(file, 'utf8').trim();
    return VALID.test(token) ? token : undefined;
  } catch {
    return undefined;
  }
}

/** The project's token, made the first time it's asked for */
export function projectToken(root: string): string {
  const key = keyOf(root);
  const file = path.join(stateDir(), 'tokens', key);
  const kept = read(file) ?? unsaved.get(key);
  if (kept) return kept;
  const token = crypto.randomBytes(32).toString('base64url');
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    // written whole, then put in place: two processes starting at once agree on the first one's
    const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}`;
    fs.writeFileSync(tmp, token, { mode: 0o600, flag: 'wx' });
    try {
      if (fs.existsSync(file)) fs.rmSync(file); // not a token (read() said so)
      fs.linkSync(tmp, file);
    } catch {
      const first = read(file);
      if (first) return first;
      fs.copyFileSync(tmp, file); // no hard links on this disk
      fs.chmodSync(file, 0o600);
    } finally {
      fs.rmSync(tmp, { force: true });
    }
    return read(file) ?? token;
  } catch (e) {
    log(`web: couldn't keep the access token (${e instanceof Error ? e.message : e}); it lasts until this process stops`);
    unsaved.set(key, token);
    return token;
  }
}

/** The key file URLs carry: image elements can't send headers, and a file's URL shouldn't open the API */
export function fileKey(token: string): string {
  return crypto.createHmac('sha256', token).update('files').digest('base64url').slice(0, 22);
}

export function sameSecret(given: string | null | undefined, secret: string): boolean {
  const hash = (s: string) => crypto.createHash('sha256').update(s).digest();
  return typeof given === 'string' && crypto.timingSafeEqual(hash(given), hash(secret));
}

/** A link that opens a page of a project's web app: the token, then the hash route */
export function pageUrl(baseUrl: string, root: string, route = ''): string {
  return `${baseUrl.replace(/\/$/, '')}/?token=${projectToken(root)}${route ? `#/${route}` : ''}`;
}
