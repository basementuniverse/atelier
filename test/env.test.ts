import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { dirSetting, xdgDir } from '../src/core/env.js';
import { libraryDir } from '../src/core/motions.js';
import { stateDir } from '../src/web/registry.js';

const saved = { ...process.env };
afterEach(() => {
  for (const name of ['ATELIER_LIBRARY_DIR', 'ATELIER_STATE_DIR', 'XDG_DATA_HOME', 'XDG_STATE_HOME']) {
    if (saved[name] === undefined) delete process.env[name];
    else process.env[name] = saved[name];
  }
});

describe('folder settings', () => {
  it('expands a leading ~, since .env values never pass through a shell', () => {
    process.env.ATELIER_LIBRARY_DIR = '~/.local/share/atelier/library';
    expect(libraryDir()).toBe(path.join(os.homedir(), '.local/share/atelier/library'));
    process.env.ATELIER_STATE_DIR = '~';
    expect(stateDir()).toBe(os.homedir());
  });

  it('refuses a relative path instead of creating folders in the current game', () => {
    process.env.ATELIER_LIBRARY_DIR = 'library';
    expect(() => libraryDir()).toThrow(/ATELIER_LIBRARY_DIR must be an absolute path/);
    process.env.ATELIER_STATE_DIR = '~user/state';
    expect(() => stateDir()).toThrow(/ATELIER_STATE_DIR/);
  });

  it('falls back to the XDG folders, ignoring relative XDG values as the spec says', () => {
    delete process.env.ATELIER_LIBRARY_DIR;
    process.env.XDG_DATA_HOME = '/data';
    expect(libraryDir()).toBe(path.join('/data', 'atelier', 'library'));
    process.env.XDG_DATA_HOME = 'data';
    expect(libraryDir()).toBe(path.join(os.homedir(), '.local/share', 'atelier', 'library'));
    delete process.env.XDG_STATE_HOME;
    expect(xdgDir('XDG_STATE_HOME', '.local/state')).toBe(path.join(os.homedir(), '.local/state'));
    expect(dirSetting('ATELIER_NO_SUCH_SETTING')).toBeUndefined();
  });
});
