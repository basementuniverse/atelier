import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Root of the Atelier install (the folder containing package.json). */
export const ATELIER_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  '..'
);

/**
 * All credentials live in ONE file: `<atelier>/.env` (gitignored).
 * Override the location with ATELIER_ENV_FILE. Real environment variables
 * always win over values in the file.
 */
export function envFilePath(): string {
  return process.env.ATELIER_ENV_FILE ?? path.join(ATELIER_ROOT, '.env');
}

let loaded = false;

export function loadEnv(): string {
  const file = envFilePath();
  if (!loaded && fs.existsSync(file)) {
    // Node's built-in loader never overwrites existing env vars and never
    // writes to stdout (important: stdout is the MCP transport).
    process.loadEnvFile(file);
  }
  loaded = true;
  return file;
}

/**
 * A folder named by a setting such as ATELIER_LIBRARY_DIR. Values in .env are
 * read literally (no shell), so a leading ~ is expanded here. A relative path
 * would resolve against whatever folder Atelier runs from (usually a game),
 * so it is refused rather than quietly creating folders there.
 */
export function dirSetting(name: string): string | undefined {
  loadEnv();
  const raw = process.env[name]?.trim();
  if (!raw) return undefined;
  const value = raw === '~' ? os.homedir() : /^~[\\/]/.test(raw) ? path.join(os.homedir(), raw.slice(2)) : raw;
  if (!path.isAbsolute(value)) {
    throw new Error(`${name} must be an absolute path (or start with ~/), not "${raw}"`);
  }
  return value;
}

/** An XDG base folder (XDG_DATA_HOME, ...), or the fallback: the XDG spec says to ignore relative values. */
export function xdgDir(name: string, fallback: string): string {
  const value = process.env[name]?.trim();
  return value && path.isAbsolute(value) ? value : path.join(os.homedir(), fallback);
}

export const KEYS = {
  pixellab: 'PIXELLAB_API_KEY',
  ludo: 'LUDO_API_KEY',
  openai: 'OPENAI_API_KEY',
  replicate: 'REPLICATE_API_TOKEN',
  fal: 'FAL_KEY',
} as const;

export type ProviderName = keyof typeof KEYS;

export function getKey(provider: ProviderName): string | undefined {
  loadEnv();
  const value = process.env[KEYS[provider]]?.trim();
  return value ? value : undefined;
}

/** A non-key setting from .env (or the environment), e.g. OPENAI_PREPAID_USD */
export function getSetting(name: string): string | undefined {
  loadEnv();
  const value = process.env[name]?.trim();
  return value ? value : undefined;
}

export function requireKey(provider: ProviderName): string {
  const value = getKey(provider);
  if (!value) {
    throw new Error(
      `${KEYS[provider]} is not set. Add it to ${envFilePath()} (see .env.example).`
    );
  }
  return value;
}

export function keyStatus(): Record<ProviderName, boolean> {
  return Object.fromEntries(
    (Object.keys(KEYS) as ProviderName[]).map(p => [p, !!getKey(p)])
  ) as Record<ProviderName, boolean>;
}

/** Log to stderr only. stdout carries the MCP protocol. */
export function log(...args: unknown[]): void {
  console.error('[atelier]', ...args);
}
