import fs from 'node:fs';
import path from 'node:path';
import { dirSetting, xdgDir } from '../core/env.js';
import { projectToken, TOKEN_HEADER } from './access.js';

/**
 * Running web apps, one small file each, so every instance can link to the
 * others and an MCP server or `atelier web` can reuse one that already serves
 * its project instead of starting a second. Files live in
 * $ATELIER_STATE_DIR, else $XDG_STATE_HOME/atelier, else ~/.local/state/atelier,
 * under instances/. Stale entries (dead pids) are removed when listed.
 */

export type Instance = {
  pid: number;
  port: number;
  url: string;
  /** project root */
  root: string;
  name: string;
  /** who started it: an MCP server, or `atelier web` */
  kind: 'mcp' | 'web';
  startedAt: string;
};

export function stateDir(): string {
  return dirSetting('ATELIER_STATE_DIR') ?? path.join(xdgDir('XDG_STATE_HOME', '.local/state'), 'atelier');
}

function instancesDir() {
  return path.join(stateDir(), 'instances');
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** Record a running instance; returns a function that removes the record. */
export function registerInstance(instance: Instance): () => void {
  const dir = instancesDir();
  const file = path.join(dir, `${instance.pid}-${instance.port}.json`);
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, JSON.stringify(instance, null, 2));
  } catch {
    return () => {}; // the registry is a convenience; never block the web app on it
  }
  const remove = () => {
    try {
      fs.rmSync(file, { force: true });
    } catch {
      /* ignore */
    }
    process.off('exit', remove);
  };
  process.on('exit', remove);
  return remove;
}

/** Live instances, oldest first */
export function listInstances(): Instance[] {
  const dir = instancesDir();
  if (!fs.existsSync(dir)) return [];
  const out: Instance[] = [];
  for (const f of fs.readdirSync(dir)) {
    if (!f.endsWith('.json')) continue;
    const file = path.join(dir, f);
    try {
      const i = JSON.parse(fs.readFileSync(file, 'utf8')) as Instance;
      if (alive(i.pid)) out.push(i);
      else fs.rmSync(file, { force: true });
    } catch {
      /* unreadable: skip */
    }
  }
  return out.sort((a, b) => a.startedAt.localeCompare(b.startedAt));
}

/** A live instance already serving this project root that answers HTTP, if any */
export async function findServing(root: string, fetchImpl: typeof fetch = fetch): Promise<Instance | undefined> {
  const resolved = path.resolve(root);
  for (const i of listInstances()) {
    if (path.resolve(i.root) !== resolved) continue;
    try {
      const res = await fetchImpl(`${i.url}/api/status`, { headers: { [TOKEN_HEADER]: projectToken(i.root) }, signal: AbortSignal.timeout(1500) });
      const body = (await res.json()) as { project?: { root?: string } };
      if (res.ok && body.project?.root && path.resolve(body.project.root) === resolved) return i;
    } catch {
      /* not answering */
    }
  }
  return undefined;
}

/**
 * Default port when atelier.json doesn't set web.port: stable per project
 * (derived from its path) in 4870–4969, so each game keeps its own URL.
 */
export function defaultPort(root: string): number {
  let h = 0x811c9dc5;
  for (const ch of path.resolve(root)) {
    h ^= ch.charCodeAt(0);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return 4870 + (h % 100);
}
