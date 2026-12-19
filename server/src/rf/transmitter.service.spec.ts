import { describe, expect, it } from 'vitest';
import type { SettingsService } from '../settings/settings.service.js';
import { RadioActivity } from './radio-activity.js';
import { TransmitterService } from './transmitter.service.js';

const rf = { frequencyHz: 303_941_000, bit0Us: 333, bit1Us: 333, repeat: 4, pauseUs: 10_000 };

function setUp(dryRun: boolean) {
  let clock = 1000;
  const activity = new RadioActivity();
  activity.now = () => clock;
  const settings = {
    get: () => ({ rf: { sendookPath: '/opt/rpitx/sendook', useSudo: false, dryRun } }),
  } as unknown as SettingsService;
  const transmitter = new TransmitterService(settings, activity);
  const runs: string[][] = [];
  transmitter.runner = (_file, args) => {
    runs.push(args);
    // sendook takes a while: the clock moves on while it keys the radio.
    clock += 400;
    return Promise.resolve({ stdout: '', stderr: '' });
  };
  return { transmitter, activity, runs, advance: (ms: number) => (clock += ms) };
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
});
