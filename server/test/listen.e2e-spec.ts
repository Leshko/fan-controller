import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { CaptureService } from '../src/capture/capture.service.js';
import {
  RemoteListenerService,
  type SampleStream,
} from '../src/capture/remote-listener.service.js';
import { RadioActivity } from '../src/rf/radio-activity.js';
import { createTestApp, eventually, type TestApp } from './helpers.js';

/**
 * Real recordings of the original remote, one press each. The receiver in
 * these tests is an RTL-SDR, which writes unsigned bytes; the recordings are
 * signed.
 */
const press = (name: string) =>
  Buffer.from(
    readFileSync(join(import.meta.dirname, '..', '..', `${name}.complex16s`)).map(
      (byte) => byte ^ 0x80,
    ),
  );
const LIGHT = press('Fan Light Button');
const LOW = press('fan low button');
const HIGH = press('fan high button');
const OFF = press('fan off button');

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
  const fan = async (id = 'ceiling-fan') => (await api().get(`/api/fans/${id}`).expect(200)).body;
  const listening = async () => (await api().get('/api/capture').expect(200)).body.listening;
  /** The stream that is running now. */
  const live = () => {
    const stream = streams.at(-1);
    if (!stream || stream.stopped) throw new Error('The receiver is not listening');
    return stream;
  };
  const follow = async (id = 'ceiling-fan', followRemote = true) => {
    const { id: _, state: __, ...input } = await fan(id);
    await api().put(`/api/fans/${id}`).send({ ...input, followRemote }).expect(200);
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
    t = await createTestApp({ CAPTURE_FILE: undefined, CAPTURE_DEVICE: undefined });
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
    expect(streams[0].args).toEqual(['-f', '303816000', '-s', '1000000', '-b', '65536', '-']);
    expect(await listening()).toEqual({
      active: true,
      frequencyHz: 303_941_000,
      fanIds: ['ceiling-fan'],
      outOfRangeFanIds: [],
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

    expect((await fan()).state).toEqual({ light: false, speed: 0, lastSpeed: 3 });
    expect(t.transmitter.sent).toEqual([]);
    expect((await listening()).lastHeard).toEqual({
      fanId: 'ceiling-fan',
      what: 'Light',
      at: new Date(clock).toISOString(),
    });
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
    await api().post('/api/fans/ceiling-fan/command').send({ type: 'light', on: true }).expect(200);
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
      frequencyHz: null,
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
        light: { mode: 'toggle', toggleCode: '101100100100100101100100100101100100100' },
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
      frequencyHz: 303_941_000,
      fanIds: ['ceiling-fan', 'bedroom-fan'],
      outOfRangeFanIds: ['office-fan'],
    });

    // Low is on both remotes here; the light codes differ.
    live().play(LOW);
    await eventually(async () => expect((await fan('bedroom-fan')).state.speed).toBe(1));
    live().play(LIGHT);
    await eventually(async () => expect((await fan()).state.light).toBe(true));

    expect((await fan()).state.speed).toBe(1);
    expect((await fan('bedroom-fan')).state.light).toBe(false);
    // Out of reach, so nothing is assumed about it.
    expect((await fan('office-fan')).state).toEqual({ light: false, speed: 0, lastSpeed: 0 });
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

  it('stops the receiver when the app shuts down', async () => {
    await follow();

    await t.app.close();

    expect(streams[0].stopped).toBe(true);
  });
});
