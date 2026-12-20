import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppPaths } from '../core/app-paths.js';
import { ModuleSetupService } from './module-setup.service.js';

describe('ModuleSetupService', () => {
  let dir: string;
  const touch = (path: string) => writeFileSync(path, '');

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'module-setup-'));
  });
  afterEach(() => {
    vi.useRealTimers();
    rmSync(dir, { recursive: true, force: true });
  });

  function setUp({ helper = true, installed = true } = {}) {
    const paths = { installRoot: installed ? dir : null } as AppPaths;
    const setup = new ModuleSetupService(paths);
    setup.platform = 'linux';
    setup.device = join(dir, 'spidev0.0');
    setup.helper = join(dir, 'enable-spi');
    setup.waitMs = 0;
    setup.restart = vi.fn();
    setup.runner = vi.fn(() => {
      touch(setup.device);
      return Promise.resolve();
    });
    if (helper) touch(setup.helper);
    return setup;
  }

  it('says where the Pi stands', () => {
    const setup = setUp({ helper: false });
    expect(setup.status()).toEqual({ state: 'needs-installer' });
    touch(setup.helper);
    expect(setup.status()).toEqual({ state: 'off' });
    touch(setup.device);
    expect(setup.status()).toEqual({ state: 'ready' });
    setup.platform = 'win32';
    expect(setup.status()).toEqual({ state: 'unsupported' });
  });

  it('turns SPI on with the helper alone, without arguments', async () => {
    const setup = setUp();
    expect(await setup.enable()).toEqual({ state: 'ready', restarting: false });
    expect(setup.runner).toHaveBeenCalledExactlyOnceWith('sudo', ['-n', setup.helper]);
    // Again: nothing left to do.
    await setup.enable();
    expect(setup.runner).toHaveBeenCalledTimes(1);
    expect(setup.restart).not.toHaveBeenCalled();
  });

  it('restarts to pick up the permission it was just given', async () => {
    vi.useFakeTimers();
    const setup = setUp();
    setup.canUse = () => false;
    expect(await setup.enable()).toEqual({ state: 'off', restarting: true });
    vi.advanceTimersByTime(1000);
    expect(setup.restart).toHaveBeenCalledTimes(1);
  });

  it('never ends a copy that nothing would start again', async () => {
    const setup = setUp({ installed: false });
    setup.canUse = () => false;
    await expect(setup.enable()).rejects.toThrow('Restart this app');
    expect(setup.restart).not.toHaveBeenCalled();
  });

  it('runs nothing without the helper', async () => {
    const setup = setUp({ helper: false });
    await expect(setup.enable()).rejects.toThrow('Run the installer');
    expect(setup.runner).not.toHaveBeenCalled();
  });

  it('passes on what went wrong, and can be tried again', async () => {
    const setup = setUp();
    const works = setup.runner;
    setup.runner = () => Promise.reject(new Error('a password is required'));
    await expect(setup.enable()).rejects.toThrow('a password is required');
    setup.runner = () => Promise.resolve();
    await expect(setup.enable()).rejects.toThrow('the Pi has to restart');
    setup.runner = works;
    expect((await setup.enable()).state).toBe('ready');
  });
});
