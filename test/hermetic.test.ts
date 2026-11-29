import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ATELIER_ROOT, envFilePath, keyStatus } from '../src/core/env.js';
import { configDir } from '../src/core/env.js';
import { Providers } from '../src/providers/registry.js';

describe('test isolation (test/setup.ts)', () => {
  it('never reads the real .env or provider keys', () => {
    expect(envFilePath()).not.toBe(path.join(ATELIER_ROOT, '.env'));
    expect(configDir().startsWith(os.tmpdir())).toBe(true);
    expect(keyStatus()).toEqual({ pixellab: false, ludo: false, openai: false, replicate: false, fal: false });
    const providers = new Providers();
    for (const name of ['pixellab', 'ludo', 'openai', 'replicate', 'fal'] as const) expect(providers.has(name)).toBe(false);
  });

  it('blocks requests to real hosts', async () => {
    await expect(fetch('https://api.example.com/v1')).rejects.toThrow(/real host/);
  });
});
