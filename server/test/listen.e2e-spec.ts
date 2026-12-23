import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { CaptureService } from '../src/capture/capture.service.js';
import {
  RemoteListenerService,
  type SampleStream,
} from '../src/capture/remote-listener.service.js';
import { RemoteLogService } from '../src/capture/remote-log.service.js';
import { RadioActivity } from '../src/rf/radio-activity.js';
import { createTestApp, eventually, type TestApp } from './helpers.js';

/**
 * Real recordings of the original remote, one press each. The receiver in
 * these tests is an RTL-SDR, which writes unsigned bytes; the recordings are
 * signed.
 */
const press = (name: string) =>
  Buffer.from(
    readFileSync(
      join(import.meta.dirname, '..', '..', `${name}.complex16s`),
    ).map((byte) => byte ^ 0x80),
  );
const LIGHT = press('Fan Light Button');
const LOW = press('fan low button');
const HIGH = press('fan high button');
const OFF = press('fan off button');

/**
 * A press as it sounds from rooms away: the remote an eighth as strong, under
 * the background noise of the whole band, and on the fan's own frequency
 * (125 kHz above where the receiver tunes; it is 171 kHz below in the recording).
 */
function fromAfar(name: string): Buffer {
  const near = new Int8Array(
    readFileSync(join(import.meta.dirname, '..', '..', `${name}.complex16s`))
      .buffer,
  );
  let seed = 24680;
  const uniform = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) | 0;
    return (seed >>> 8) / 2 ** 24;
  };
  const noise = () =>
    3 *
    Math.sqrt(-2 * Math.log(uniform() + 1e-9)) *
    Math.cos(2 * Math.PI * uniform());
  const out = Buffer.alloc(near.length);
  for (let n = 0; n < near.length / 2; n++) {
    const angle = (2 * Math.PI * 296_000 * n) / 1_000_000;
    const i =
      (near[2 * n] * Math.cos(angle) - near[2 * n + 1] * Math.sin(angle)) / 8;
    const q =
      (near[2 * n] * Math.sin(angle) + near[2 * n + 1] * Math.cos(angle)) / 8;
    out[2 * n] = Math.max(0, Math.min(255, Math.round(i + noise() + 127.5)));
    out[2 * n + 1] = Math.max(
      0,
      Math.min(255, Math.round(q + noise() + 127.5)),
    );
  }
  return out;
}

/** Stands in for rtl_sdr left running. */
class FakeStream implements SampleStream {
  stopped = false;
  private data: (samples: Buffer) => void = () => undefined;
  private end: (problem: string | null) => void = () => undefined;

  constructor(
    readonly tool: string,
    readonly args: string[],
  ) {}

  onData(listener: (samples: Buffer) => void): void {
    this.data = listener;
  }

  onEnd(listener: (problem: string | null) => void): void {
    this.end = listener;
  }

  stop(): Promise<void> {
    this.stopped = true;
    return Promise.resolve();
  }

  /** Delivers samples the way a pipe does, in pieces. */
  play(samples: Buffer): void {
    for (let at = 0; at < samples.length; at += 65_536) {
      this.data(samples.subarray(at, at + 65_536));
    }
  }

  fail(problem: string): void {
    this.end(problem);
  }
}

describe('following the real remote', () => {
  let t: TestApp;
  let usb: string;
  let streams: FakeStream[];
  let clock: number;
  let listener: RemoteListenerService;

  const api = () => request(t.app.getHttpServer());
  const fan = async (id = 'ceiling-fan') =>
    (await api().get(`/api/fans/${id}`).expect(200)).body;
  const listening = async () =>
    (await api().get('/api/capture').expect(200)).body.listening;
  /** The stream that is running now. */
  const live = () => {
    const stream = streams.at(-1);
    if (!stream || stream.stopped)
      throw new Error('The receiver is not listening');
    return stream;
  };
  const follow = async (id = 'ceiling-fan', followRemote = true) => {
    const { id: _, state: __, ...input } = await fan(id);
    await api()
      .put(`/api/fans/${id}`)
      .send({ ...input, followRemote })
      .expect(200);
    await listener.reconcile();
  };
  const plug = (present: boolean) => {
    rmSync(join(usb, '1-1'), { recursive: true, force: true });
    if (present) {
      mkdirSync(join(usb, '1-1'));
      writeFileSync(join(usb, '1-1', 'idVendor'), '0bda\n');
      writeFileSync(join(usb, '1-1', 'idProduct'), '2838\n');
    }
  };

  beforeEach(async () => {
    t = await createTestApp({
      CAPTURE_FILE: undefined,
      CAPTURE_DEVICE: undefined,
    });
    usb = mkdtempSync(join(tmpdir(), 'fancontroller-usb-'));
    plug(true);
    const capture = t.app.get(CaptureService);
    capture.usbDevicesDir = usb;
    capture.hasTool = () => true;

    streams = [];
    clock = Date.UTC(2026, 0, 1, 12);
    listener = t.app.get(RemoteListenerService);
    listener.streamer = (tool, args) => {
      const stream = new FakeStream(tool, args);
      streams.push(stream);
      return stream;
    };
    listener.now = () => clock;
    t.app.get(RadioActivity).now = () => clock;
    t.app.get(RemoteLogService).now = () => clock;
  });

  afterEach(async () => {
    await t.close();
    rmSync(usb, { recursive: true, force: true });
  });

  it('does not touch the receiver until a fan asks for it', async () => {
    await listener.reconcile();

    expect(streams).toEqual([]);
    expect(await listening()).toBeNull();
    expect((await fan()).followRemote).toBe(false);
  });

  it('listens beside the fan’s frequency once it is turned on, and stops when turned off', async () => {
    await follow();

    expect(streams).toHaveLength(1);
    expect(streams[0].tool).toBe('rtl_sdr');
    // 125 kHz below the fan, and no sample count: it goes on until stopped.
    expect(streams[0].args).toEqual([
      '-f',
      '303816000',
      '-s',
      '1000000',
      '-b',
      '65536',
      '-',
    ]);
    expect(await listening()).toEqual({
      active: true,
      frequenciesHz: [303_941_000],
      fanIds: ['ceiling-fan'],
      outOfRangeFanIds: [],
      priorityFanIds: [],
      problem: null,
      lastHeard: null,
    });

    await follow('ceiling-fan', false);

    expect(streams[0].stopped).toBe(true);
    expect(streams).toHaveLength(1);
    expect(await listening()).toBeNull();
  });

  it('moves the tracked state with the remote, without sending anything', async () => {
    await follow();

    live().play(LIGHT);
    await eventually(async () => expect((await fan()).state.light).toBe(true));
    live().play(LOW);
    await eventually(async () => expect((await fan()).state.speed).toBe(1));
    // The stored High code is a symbol out of step with what the remote sends.
    live().play(HIGH);
    await eventually(async () => expect((await fan()).state.speed).toBe(3));
    live().play(OFF);
    await eventually(async () => expect((await fan()).state.speed).toBe(0));
    // The light button is a toggle: a second press turns it off again.
    live().play(LIGHT);
    await eventually(async () => expect((await fan()).state.light).toBe(false));

    expect((await fan()).state).toEqual({
      light: false,
      speed: 0,
      lastSpeed: 3,
    });
    expect(t.transmitter.sent).toEqual([]);
    // Recorded just after the state changes, so it can lag a moment behind.
    await eventually(async () =>
      expect((await listening()).lastHeard).toEqual({
        fanId: 'ceiling-fan',
        what: 'Light',
        at: new Date(clock).toISOString(),
        // The recordings were made right beside the receiver.
        strengthDb: expect.closeTo(63.4, 0),
      }),
    );
  });

  it('counts a button that is held down as one press', async () => {
    await follow();
    // The loud part of the recording over and over: about three seconds held.
    const from = 560 * 2000;
    const to = 760 * 2000;
    const held = Buffer.concat([
      LIGHT.subarray(0, from),
      ...Array.from({ length: 15 }, () => LIGHT.subarray(from, to)),
      LIGHT.subarray(to),
    ]);

    live().play(held);
    live().play(LOW);
    await eventually(async () => expect((await fan()).state.speed).toBe(1));

    // An even number of toggles would have left it off.
    expect((await fan()).state.light).toBe(true);
  });

  it('ignores what the app itself transmits', async () => {
    await follow();

    // The app turns the light on; the receiver hears that very transmission.
    await api()
      .post('/api/fans/ceiling-fan/command')
      .send({ type: 'light', on: true })
      .expect(200);
    live().play(LIGHT);
    // Later a person presses Low on the remote.
    clock += 5000;
    live().play(LOW);
    await eventually(async () => expect((await fan()).state.speed).toBe(1));

    // Heard as a press, the app's own code would have flipped the light back off.
    expect((await fan()).state.light).toBe(true);
    expect(t.transmitter.sent).toHaveLength(1);

    // And a person pressing the light button after that is believed.
    clock += 5000;
    live().play(LIGHT);
    await eventually(async () => expect((await fan()).state.light).toBe(false));
  });

  it('lets go of the receiver while a code is recorded, then carries on', async () => {
    await follow();
    const capture = t.app.get(CaptureService);
    let listeningDuringRecording: boolean | null = null;
    capture.recorder = () => {
      listeningDuringRecording = !streams[0].stopped;
      return Promise.resolve(LOW);
    };

    const recorded = await api()
      .post('/api/capture/record')
      .send({ frequencyHz: 303_941_000 })
      .expect(200);
    await listener.reconcile();

    expect(recorded.body.heard).toBe(true);
    expect(listeningDuringRecording).toBe(false);
    expect(streams).toHaveLength(2);
    expect(streams[1].stopped).toBe(false);
    // Recording a button is not pressing it.
    expect((await fan()).state.speed).toBe(0);
  });

  it('says why it is not listening, and starts when the receiver is plugged in', async () => {
    plug(false);
    await follow();

    expect(streams).toEqual([]);
    expect(await listening()).toMatchObject({
      active: false,
      frequenciesHz: [],
      fanIds: [],
      // The wording differs between the Pi and a development machine.
      problem: expect.stringContaining('USB receiver'),
    });

    plug(true);
    await listener.reconcile();

    expect(streams).toHaveLength(1);
    expect(await listening()).toMatchObject({ active: true, problem: null });
  });

  it('waits before trying again when the receiver fails', async () => {
    await follow();

    streams[0].fail('usb_claim_interface error -6');
    await listener.reconcile();

    expect(await listening()).toMatchObject({
      active: false,
      problem: 'usb_claim_interface error -6',
    });
    expect(streams).toHaveLength(1);

    clock += 20_000;
    await listener.reconcile();

    expect(streams).toHaveLength(2);
    expect(await listening()).toMatchObject({ active: true, problem: null });
  });

  it('follows fans that share a frequency and says which one is out of reach', async () => {
    const { id: _, state: __, ...ceiling } = await fan();
    // The same make in another room: same frequency, its own codes.
    await api()
      .post('/api/fans')
      .send({
        ...ceiling,
        name: 'Bedroom Fan',
        rf: { ...ceiling.rf, frequencyHz: 304_000_000 },
        light: {
          mode: 'toggle',
          toggleCode: '101100100100100101100100100101100100100',
        },
        followRemote: true,
      })
      .expect(201);
    // A different remote on another band altogether.
    await api()
      .post('/api/fans')
      .send({
        ...ceiling,
        name: 'Office Fan',
        rf: { ...ceiling.rf, frequencyHz: 433_920_000 },
        followRemote: true,
      })
      .expect(201);
    await follow();

    expect(await listening()).toMatchObject({
      active: true,
      frequenciesHz: [303_941_000],
      fanIds: ['ceiling-fan', 'bedroom-fan'],
      outOfRangeFanIds: ['office-fan'],
    });

    // Low is on both remotes here; the light codes differ.
    live().play(LOW);
    await eventually(async () =>
      expect((await fan('bedroom-fan')).state.speed).toBe(1),
    );
    live().play(LIGHT);
    await eventually(async () => expect((await fan()).state.light).toBe(true));

    expect((await fan()).state.speed).toBe(1);
    expect((await fan('bedroom-fan')).state.light).toBe(false);
    // Out of reach, so nothing is assumed about it.
    expect((await fan('office-fan')).state).toEqual({
      light: false,
      speed: 0,
      lastSpeed: 0,
    });
  });

  it('turns a fan back on when its power button is a toggle', async () => {
    const { id: _, state: __, ...ceiling } = await fan();
    await api()
      .put('/api/fans/ceiling-fan')
      .send({ ...ceiling, fanOffToggles: true, followRemote: true })
      .expect(200);
    await listener.reconcile();

    live().play(LOW);
    await eventually(async () => expect((await fan()).state.speed).toBe(1));
    live().play(OFF);
    await eventually(async () => expect((await fan()).state.speed).toBe(0));
    live().play(OFF);
    await eventually(async () => expect((await fan()).state.speed).toBe(1));
  });

  it('hears a press from far away, too faint to stand out across the whole band', async () => {
    await follow();

    live().play(fromAfar('Fan Light Button'));
    await eventually(async () => expect((await fan()).state.light).toBe(true));
    live().play(fromAfar('fan low button'));
    await eventually(async () => expect((await fan()).state.speed).toBe(1));

    await eventually(async () =>
      expect((await listening()).lastHeard).toMatchObject({
        fanId: 'ceiling-fan',
        what: 'Low',
      }),
    );
    const { lastHeard } = await listening();
    // Heard, but only just.
    expect(lastHeard.strengthDb).toBeGreaterThan(6);
    expect(lastHeard.strengthDb).toBeLessThan(20);
  });

  it('listens with the gain chosen in the settings', async () => {
    await follow();
    expect(
      (await api().get('/api/settings').expect(200)).body.receiver,
    ).toEqual({
      listenGain: 'normal',
      hopBands: false,
      priorityFanId: null,
    });

    await api()
      .patch('/api/settings')
      .send({ receiver: { listenGain: 'max' } })
      .expect(200);
    await listener.reconcile();

    expect(streams[0].stopped).toBe(true);
    expect(streams).toHaveLength(2);
    expect(streams[1].args).toEqual([
      '-f',
      '303816000',
      '-s',
      '1000000',
      '-b',
      '65536',
      '-g',
      '49.6',
      '-',
    ]);
    await api()
      .patch('/api/settings')
      .send({ receiver: { listenGain: 'loud' } })
      .expect(400);
  });

  describe('with fans on two bands', () => {
    beforeEach(async () => {
      const { id: _, state: __, ...ceiling } = await fan();
      // The same codes on another band altogether.
      await api()
        .post('/api/fans')
        .send({
          ...ceiling,
          name: 'Office Fan',
          rf: { ...ceiling.rf, frequencyHz: 433_920_000 },
          followRemote: true,
        })
        .expect(201);
      await follow();
      // Only the stream that is running now counts from here on.
      streams.splice(0, streams.length - 1);
    });
    const takeTurns = async (hopBands: boolean) => {
      await api()
        .patch('/api/settings')
        .send({ receiver: { hopBands } })
        .expect(200);
      await listener.reconcile();
    };
    const tunedTo = () => live().args[1];

    it('stays on the first fan’s band unless told to take turns', async () => {
      clock += 60_000;
      await listener.reconcile();

      expect(streams).toHaveLength(1);
      expect(await listening()).toMatchObject({
        frequenciesHz: [303_941_000],
        fanIds: ['ceiling-fan'],
        outOfRangeFanIds: ['office-fan'],
      });
    });

    it('takes turns between the bands when that is switched on', async () => {
      await takeTurns(true);

      expect(await listening()).toMatchObject({
        active: true,
        frequenciesHz: [303_941_000, 433_920_000],
        fanIds: ['ceiling-fan', 'office-fan'],
        outOfRangeFanIds: [],
      });
      expect(tunedTo()).toBe('303816000');

      // Not before its turn is up.
      clock += 2000;
      await listener.reconcile();
      expect(streams).toHaveLength(1);

      clock += 1000;
      await listener.reconcile();
      expect(streams[0].stopped).toBe(true);
      expect(tunedTo()).toBe('433795000');

      clock += 3000;
      await listener.reconcile();
      expect(tunedTo()).toBe('303816000');
      expect(streams).toHaveLength(3);
    });

    it('counts a press for the fan whose band it was heard on', async () => {
      await takeTurns(true);
      clock += 3000;
      await listener.reconcile();
      expect(tunedTo()).toBe('433795000');

      live().play(LOW);
      await eventually(async () =>
        expect((await fan('office-fan')).state.speed).toBe(1),
      );

      // Both remotes send the same code, but only one of them is on this band.
      expect((await fan()).state.speed).toBe(0);
    });

    it('stays where a remote was just used, though not for ever', async () => {
      await takeTurns(true);
      live().play(LIGHT);
      await eventually(async () =>
        expect((await fan()).state.light).toBe(true),
      );

      // Its turn is long over, but a second press is likely.
      clock += 9000;
      await listener.reconcile();
      expect(streams).toHaveLength(1);

      clock += 1000;
      await listener.reconcile();
      expect(tunedTo()).toBe('433795000');

      // Someone who keeps pressing still does not keep the other band waiting long.
      const tuned: string[] = [];
      for (let seconds = 0; seconds < 35; seconds += 5) {
        clock += 5000;
        tuned.push(tunedTo());
        live().play(LIGHT);
        const now = new Date(clock).toISOString();
        await eventually(async () =>
          expect((await listening()).lastHeard.at).toBe(now),
        );
        await listener.reconcile();
      }
      // Half a minute on the office fan's band, then the other one had its turn.
      expect(tuned.slice(0, 6)).toEqual(Array(6).fill('433795000'));
      expect(tuned[6]).toBe('303816000');
    });

    const prioritise = async (priorityFanId: string | null) => {
      await api()
        .patch('/api/settings')
        .send({ receiver: { priorityFanId } })
        .expect(200);
      await listener.reconcile();
    };

    it('gives the priority fan’s band most of the time, between every other turn', async () => {
      await takeTurns(true);
      await prioritise('office-fan');

      expect(tunedTo()).toBe('433795000');
      expect(await listening()).toMatchObject({
        frequenciesHz: [433_920_000, 303_941_000],
        fanIds: ['office-fan', 'ceiling-fan'],
        priorityFanIds: ['office-fan'],
      });

      // Still there after what would have been several ordinary turns.
      clock += 11_000;
      await listener.reconcile();
      expect(tunedTo()).toBe('433795000');

      clock += 1000;
      await listener.reconcile();
      expect(tunedTo()).toBe('303816000');

      // The other fan gets an ordinary turn, then it is the priority fan's again.
      clock += 3000;
      await listener.reconcile();
      expect(tunedTo()).toBe('433795000');
      clock += 3000;
      await listener.reconcile();
      expect(tunedTo()).toBe('433795000');
    });

    it('listens on the priority fan’s band when not taking turns', async () => {
      await prioritise('office-fan');

      expect(tunedTo()).toBe('433795000');
      expect(await listening()).toMatchObject({
        frequenciesHz: [433_920_000],
        fanIds: ['office-fan'],
        outOfRangeFanIds: ['ceiling-fan'],
        priorityFanIds: [],
      });

      await prioritise(null);
      expect(tunedTo()).toBe('303816000');
    });

    it('takes equal turns when the priority fan is gone or does not follow its remote', async () => {
      await takeTurns(true);
      await prioritise('no-such-fan');

      expect(tunedTo()).toBe('303816000');
      expect((await listening()).priorityFanIds).toEqual([]);
      clock += 3000;
      await listener.reconcile();
      expect(tunedTo()).toBe('433795000');

      await api()
        .patch('/api/settings')
        .send({ receiver: { priorityFanId: '' } })
        .expect(400);
    });

    it('goes back to one band when taking turns is switched off', async () => {
      await takeTurns(true);
      clock += 3000;
      await listener.reconcile();
      expect(tunedTo()).toBe('433795000');

      await takeTurns(false);

      expect(tunedTo()).toBe('303816000');
      expect(await listening()).toMatchObject({
        frequenciesHz: [303_941_000],
        outOfRangeFanIds: ['office-fan'],
      });
    });
  });

  describe('the log of what was heard', () => {
    const log = async (query = '') =>
      (await api().get(`/api/capture/log${query}`).expect(200)).body as {
        at: string;
        code: string;
        match: { fanId: string; fanName: string; what: string } | null;
        own: boolean;
        strengthDb: number;
      }[];

    it('keeps every press, newest first, with the button it was', async () => {
      await follow();

      live().play(LIGHT);
      live().play(LOW);
      await eventually(async () => expect(await log()).toHaveLength(2));

      const [low, light] = await log();
      expect(light.match).toEqual({
        fanId: 'ceiling-fan',
        fanName: expect.any(String),
        what: 'Light',
      });
      expect(low.match?.what).toBe('Low');
      expect(light.code).toMatch(/^[01]+$/);
      expect(light.own).toBe(false);
      expect(light.strengthDb).toBeGreaterThan(6);
    });

    it('keeps codes no fan knows, and the app’s own transmissions, marked as such', async () => {
      await follow();
      const { id: _, state: __, ...input } = await fan();
      // The light button is no longer this fan's.
      await api()
        .put('/api/fans/ceiling-fan')
        .send({ ...input, light: { mode: 'none' } })
        .expect(200);
      await listener.reconcile();

      live().play(LIGHT);
      await eventually(async () => expect(await log()).toHaveLength(1));
      expect((await log())[0]).toMatchObject({ match: null, own: false });

      clock += 5000;
      await api()
        .post('/api/fans/ceiling-fan/command')
        .send({ type: 'speed', speed: 1 })
        .expect(200);
      live().play(LOW);
      await eventually(async () => expect(await log()).toHaveLength(2));
      expect((await log())[0]).toMatchObject({
        own: true,
        match: { what: 'Low' },
      });
    });

    it('counts a held button once, survives a restart, and forgets after 48 hours', async () => {
      await follow();
      const from = 560 * 2000;
      const to = 760 * 2000;
      live().play(
        Buffer.concat([
          LIGHT.subarray(0, from),
          ...Array.from({ length: 15 }, () => LIGHT.subarray(from, to)),
          LIGHT.subarray(to),
        ]),
      );
      await eventually(async () => expect(await log()).toHaveLength(1));
      // Written to disk once the press is over.
      await eventually(() =>
        expect(
          readFileSync(join(t.dataDir, 'remote-log.jsonl'), 'utf8')
            .trim()
            .split('\n'),
        ).toHaveLength(1),
      );

      expect(await log(`?since=${clock + 60_000}`)).toEqual([]);
      clock += 49 * 60 * 60 * 1000;
      expect(await log()).toEqual([]);

      await api().delete('/api/capture/log').expect(204);
      expect(readFileSync(join(t.dataDir, 'remote-log.jsonl'), 'utf8')).toBe(
        '',
      );
    });
  });

  it('stops the receiver when the app shuts down', async () => {
    await follow();

    await t.app.close();

    expect(streams[0].stopped).toBe(true);
  });
});
