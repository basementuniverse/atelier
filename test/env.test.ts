import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { configDir, createEnvFile, dirSetting, envFileExposed, envFilePath, isInstalled, xdgDir } from '../src/core/env.js';
import { libraryDir } from '../src/core/motions.js';
import { stateDir } from '../src/web/registry.js';
import { tempDir } from './helpers.js';

const saved = { ...process.env };
afterEach(() => {
  for (const name of ['ATELIER_LIBRARY_DIR', 'ATELIER_STATE_DIR', 'XDG_DATA_HOME', 'XDG_STATE_HOME', 'XDG_CONFIG_HOME', 'ATELIER_CONFIG_DIR', 'ATELIER_ENV_FILE']) {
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

describe('the credentials file', () => {
  /** A config folder of its own, and a stand-in for Atelier's install folder with a .env in it */
  const setup = (installDir: string) => {
    delete process.env.ATELIER_ENV_FILE;
    const base = tempDir();
    process.env.ATELIER_CONFIG_DIR = path.join(base, 'config');
    const root = path.join(base, installDir);
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(path.join(root, '.env'), '');
    return { root, user: path.join(base, 'config', '.env') };
  };

  it("is in the user's config folder, never inside an installed package", () => {
    const { root, user } = setup('lib/node_modules/@basementuniverse/atelier');
    expect(isInstalled(root)).toBe(true);
    expect(envFilePath(root)).toBe(user);
  });

  it("is a checkout's own .env until there's one in the config folder", () => {
    const { root, user } = setup('Projects/atelier');
    expect(envFilePath(root)).toBe(path.join(root, '.env'));
    fs.mkdirSync(path.dirname(user), { recursive: true });
    fs.writeFileSync(user, '');
    expect(envFilePath(root)).toBe(user);
    process.env.ATELIER_ENV_FILE = '/elsewhere/.env';
    expect(envFilePath(root)).toBe('/elsewhere/.env');
  });

  it('follows XDG_CONFIG_HOME, and refuses a relative ATELIER_CONFIG_DIR', () => {
    delete process.env.ATELIER_CONFIG_DIR;
    process.env.XDG_CONFIG_HOME = '/conf';
    expect(configDir()).toBe(path.join('/conf', 'atelier'));
    process.env.ATELIER_CONFIG_DIR = 'conf';
    expect(() => configDir()).toThrow(/ATELIER_CONFIG_DIR must be an absolute path/);
  });

  it('is created from the template, private to the user, and never overwritten', () => {
    const file = path.join(tempDir(), 'new', '.env');
    process.env.ATELIER_ENV_FILE = file;
    expect(createEnvFile()).toEqual({ file, created: true });
    expect(fs.readFileSync(file, 'utf8')).toContain('PIXELLAB_API_KEY=');
    expect(envFileExposed(file)).toBe(false);
    fs.writeFileSync(file, 'PIXELLAB_API_KEY=mine');
    expect(createEnvFile().created).toBe(false);
    expect(fs.readFileSync(file, 'utf8')).toBe('PIXELLAB_API_KEY=mine');
    if (process.platform !== 'win32') {
      fs.chmodSync(file, 0o644);
      expect(envFileExposed(file)).toBe(true);
    }
  });
});
