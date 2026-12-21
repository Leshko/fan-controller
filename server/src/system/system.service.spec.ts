import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CaptureService } from '../capture/capture.service.js';
import type { AppPaths } from '../core/app-paths.js';
import type { EventsService } from '../core/events.service.js';
import type { ModuleSetupService } from '../rf/module-setup.service.js';
import type { SettingsService } from '../settings/settings.service.js';
import {
  decodeThrottled,
  parseMeminfo,
  SystemService,
} from './system.service.js';

describe('decodeThrottled', () => {
  it('reads a healthy Pi as all clear', () => {
    expect(decodeThrottled(0)).toMatchObject({
      underVoltageNow: false,
      throttledNow: false,
      underVoltageSinceBoot: false,
    });
  });

  it('separates what is happening now from what happened since boot', () => {
    // Under-voltage and throttled now, and both have happened since boot.
    expect(decodeThrottled(0x50005)).toEqual({
      raw: 0x50005,
      underVoltageNow: true,
      freqCappedNow: false,
      throttledNow: true,
      softTempLimitNow: false,
      underVoltageSinceBoot: true,
      freqCappedSinceBoot: false,
      throttledSinceBoot: true,
      softTempLimitSinceBoot: false,
    });
  });
});

describe('parseMeminfo', () => {
  it('reads total and available memory in bytes', () => {
    const text =
      'MemTotal:         944268 kB\nMemFree:          100000 kB\nMemAvailable:     612340 kB\n';
    expect(parseMeminfo(text)).toEqual({
      total: 944268 * 1024,
      available: 612340 * 1024,
    });
  });

  it('falls back to free memory on old kernels, and gives up on nonsense', () => {
    expect(parseMeminfo('MemTotal: 2048 kB\nMemFree: 1024 kB\n')).toEqual({
      total: 2048 * 1024,
      available: 1024 * 1024,
    });
    expect(parseMeminfo('')).toBeNull();
  });
});

describe('SystemService power', () => {
  afterEach(() => vi.useRealTimers());

  function setUp({
    installed = true,
    helper = true,
    platform = 'linux' as NodeJS.Platform,
  } = {}) {
    const events = { emit: vi.fn() };
    const service = new SystemService(
      { installRoot: installed ? '/opt/fancontroller' : null } as AppPaths,
      events as unknown as EventsService,
      {} as SettingsService,
      {} as ModuleSetupService,
      {} as CaptureService,
    );
    service.platform = platform;
    service.helper = '/usr/local/sbin/fancontroller-power';
    service.exists = vi.fn((path) => helper && path === service.helper);
    service.runner = vi.fn(() => Promise.resolve(''));
    return { service, events };
  }

  it('refuses where it cannot work, and says why', () => {
    expect(setUp({ platform: 'win32' }).service.powerStatus().available).toBe(
      false,
    );
    expect(setUp({ installed: false }).service.powerStatus().available).toBe(
      false,
    );
    const { service } = setUp({ helper: false });
    expect(service.powerStatus()).toEqual({
      available: false,
      reason: 'Run the installer on the Pi once more to allow this from here',
    });
    expect(() => service.power('shutdown')).toThrow(/installer/);
    expect(service.runner).not.toHaveBeenCalled();
  });

  it('answers first, then runs the helper with exactly poweroff or reboot', async () => {
    vi.useFakeTimers();
    const { service, events } = setUp();
    expect(service.power('shutdown')).toEqual({ action: 'shutdown' });
    expect(events.emit).toHaveBeenCalledWith('system', { power: 'shutdown' });
    expect(service.runner).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(service.delayMs);
    expect(service.runner).toHaveBeenCalledExactlyOnceWith('sudo', [
      '-n',
      service.helper,
      'poweroff',
    ]);
    // A second press while it is going down does nothing more.
    expect(() => service.power('reboot')).toThrow(/already/);
  });

  it('reboots with the reboot argument, and recovers if sudo refuses', async () => {
    vi.useFakeTimers();
    const { service, events } = setUp();
    service.runner = vi.fn(() =>
      Promise.reject(new Error('a password is required')),
    );
    service.power('reboot');
    await vi.advanceTimersByTimeAsync(service.delayMs);
    expect(service.runner).toHaveBeenCalledWith('sudo', [
      '-n',
      service.helper,
      'reboot',
    ]);
    expect(events.emit).toHaveBeenLastCalledWith('system', {
      power: null,
      error: 'a password is required',
    });
    expect(service.powerStatus().available).toBe(true);
  });
});
