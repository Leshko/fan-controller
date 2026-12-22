import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { SettingsService } from '../settings/settings.service.js';
import { RadioActivity } from './radio-activity.js';
import { TransmitterService } from './transmitter.service.js';

const rf = { frequencyHz: 303_941_000, bit0Us: 333, bit1Us: 333, repeat: 4, pauseUs: 10_000 };

function setUp(dryRun: boolean, rfSettings: object = {}) {
  let clock = 1000;
  const activity = new RadioActivity();
  activity.now = () => clock;
  const settings = {
    get: () => ({ rf: { sendookPath: '/opt/rpitx/sendook', useSudo: false, dryRun, ...rfSettings } }),
  } as unknown as SettingsService;
  const transmitter = new TransmitterService(settings, activity);
  const runs: string[][] = [];
  const files: string[] = [];
  transmitter.runner = (file, args) => {
    files.push(file);
    runs.push(args);
    // sendook takes a while: the clock moves on while it keys the radio.
    clock += 400;
    return Promise.resolve({ stdout: '', stderr: '' });
  };
  return { transmitter, activity, runs, files, advance: (ms: number) => (clock += ms) };
}

describe('TransmitterService', () => {
  it('says when the app was on the air, for whoever listens for the remote', async () => {
    const { transmitter, activity, runs, advance } = setUp(false);
    advance(5000);

    expect(await transmitter.send(rf, '1011')).toEqual({ sent: true });

    expect(runs).toHaveLength(1);
    // On the air from 6000 to 6400.
    expect(activity.overlaps(6100, 6200)).toBe(true);
    expect(activity.overlaps(5000, 6000)).toBe(true);
    expect(activity.overlaps(6400, 9000)).toBe(true);
    expect(activity.overlaps(1000, 5999)).toBe(false);
    expect(activity.overlaps(6401, 9000)).toBe(false);
  });

  it('counts a transmission that is still going', async () => {
    const { transmitter, activity } = setUp(false);
    let finish: () => void = () => undefined;
    transmitter.runner = () =>
      new Promise((resolve) => {
        finish = () => resolve({ stdout: '', stderr: '' });
      });

    const sending = transmitter.send(rf, '1011');
    await Promise.resolve();
    await Promise.resolve();

    expect(activity.overlaps(5000, 6000)).toBe(true);
    finish();
    await sending;
  });

  it('was not on the air when a dry run kept the radio quiet', async () => {
    const { transmitter, activity, runs } = setUp(true);

    expect(await transmitter.send(rf, '1011')).toEqual({ sent: false });

    expect(runs).toEqual([]);
    expect(activity.overlaps(0, 100_000)).toBe(false);
  });

  it('sends through rpitx as root when that is chosen', async () => {
    const { transmitter, files, runs } = setUp(false, { transmitter: 'rpitx', useSudo: true });

    await transmitter.send(rf, '1011');

    expect(files).toEqual(['sudo']);
    expect(runs[0].slice(0, 2)).toEqual(['-n', '/opt/rpitx/sendook']);
  });

  it('sends through the CC1101 at the chosen power, never as root or through rpitx', async () => {
    const { transmitter, activity, files, runs } = setUp(false, {
      transmitter: 'cc1101',
      cc1101PowerDbm: -20,
      useSudo: true,
    });

    expect(await transmitter.send(rf, '1011')).toEqual({ sent: true });

    expect(files).toEqual(['python3']);
    expect(existsSync(runs[0][0])).toBe(true);
    expect(runs[0].slice(1)).toEqual([
      '--power=-20', '-f', '303941000', '-0', '333', '-1', '333', '-r', '4', '-p', '10000', '1011',
    ]);
    expect(activity.overlaps(0, 100_000)).toBe(true);
  });

  it("uses the fan's own transmitter over the one in Settings", async () => {
    const { transmitter, files, runs } = setUp(false, {
      transmitter: 'cc1101',
      cc1101PowerDbm: 5,
      useSudo: true,
    });

    await transmitter.send({ ...rf, transmitter: 'rpitx' }, '1011');
    await transmitter.send({ ...rf, frequencyHz: 433_920_000 }, '1011');

    expect(files).toEqual(['sudo', 'python3']);
    expect(runs[0].slice(0, 4)).toEqual(['-n', '/opt/rpitx/sendook', '-f', '303941000']);
    expect(runs[1].slice(1, 4)).toEqual(['--power=5', '-f', '433920000']);
  });

  it('can send one fan through the CC1101 when Settings says rpitx', async () => {
    const { transmitter, files } = setUp(false, { transmitter: 'rpitx', cc1101PowerDbm: 0 });

    await transmitter.send({ ...rf, transmitter: 'cc1101' }, '1011');

    expect(files).toEqual(['python3']);
  });

  it('keeps the CC1101 quiet in a dry run too', async () => {
    const { transmitter, runs } = setUp(true, { transmitter: 'cc1101', cc1101PowerDbm: -15 });

    expect(await transmitter.send(rf, '1011')).toEqual({ sent: false });
    expect(runs).toEqual([]);
  });

  it('checks for the module without being on the air, and passes on what is wrong', async () => {
    const { transmitter, activity, runs } = setUp(false);

    await transmitter.checkModule();
    expect(runs[0][1]).toBe('--check');
    expect(activity.overlaps(0, 100_000)).toBe(false);

    transmitter.runner = () =>
      Promise.reject(Object.assign(new Error('failed'), { stderr: 'no CC1101 module answered\n' }));
    await expect(transmitter.checkModule()).rejects.toThrow('no CC1101 module answered');
    // The queue goes on after a failure.
    transmitter.runner = () => Promise.resolve({ stdout: 'CC1101 found\n', stderr: '' });
    expect(await transmitter.checkModule()).toEqual({ message: 'CC1101 found' });
  });
});
