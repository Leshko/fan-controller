import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { CaptureService } from '../src/capture/capture.service.js';
import { EventsService, type AppEvent } from '../src/core/events.service.js';
import { createTestApp, type TestApp } from './helpers.js';

/** Real recordings of the original remote, kept at the top of the repository. */
const recording = (name: string) =>
  join(import.meta.dirname, '..', '..', `${name}.complex16s`);
const LOW = '1011001001001001011001001011001001001';

describe('recording a remote', () => {
  let test: TestApp;
  const extraDirs: string[] = [];

  afterEach(async () => {
    await test.close();
    for (const dir of extraDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  /** A stand-in for /sys/bus/usb/devices with the given "vendor:product" ids. */
  const usbWith = (...ids: string[]): string => {
    const root = mkdtempSync(join(tmpdir(), 'fancontroller-usb-'));
    extraDirs.push(root);
    ids.forEach((id, i) => {
      const [vendor, product] = id.split(':');
      mkdirSync(join(root, `1-${i + 1}`));
      writeFileSync(join(root, `1-${i + 1}`, 'idVendor'), `${vendor}\n`);
      writeFileSync(join(root, `1-${i + 1}`, 'idProduct'), `${product}\n`);
    });
    return root;
  };

  describe('without a receiver', () => {
    it('says none is plugged in and refuses to record', async () => {
      test = await createTestApp({ CAPTURE_FILE: undefined, CAPTURE_DEVICE: undefined });
      test.app.get(CaptureService).usbDevicesDir = usbWith('046d:c52b');
      const http = request(test.app.getHttpServer());

      const status = await http.get('/api/capture').expect(200);
      expect(status.body).toMatchObject({ ready: false, receiver: null });

      const refused = await http
        .post('/api/capture/record')
        .send({ frequencyHz: 433_920_000 })
        .expect(503);
      expect(refused.body.message).toBe(status.body.message);
    });

    it('explains how to install the tool for a receiver that is plugged in', async () => {
      test = await createTestApp({ CAPTURE_FILE: undefined, CAPTURE_DEVICE: undefined });
      const capture = test.app.get(CaptureService);
      capture.usbDevicesDir = usbWith('0bda:2838');
      capture.hasTool = () => false;

      const status = await request(test.app.getHttpServer()).get('/api/capture').expect(200);

      expect(status.body).toMatchObject({ ready: false, receiver: 'rtl-sdr' });
      expect(status.body.message).toContain('sudo apt install rtl-sdr');
    });
  });

  describe('with an RTL-SDR', () => {
    const plugIn = async () => {
      test = await createTestApp({ CAPTURE_FILE: undefined, CAPTURE_DEVICE: undefined });
      const capture = test.app.get(CaptureService);
      capture.usbDevicesDir = usbWith('1d6b:0002', '0bda:2838');
      capture.hasTool = (tool) => tool === 'rtl_sdr';
      const calls: { tool: string; args: string[] }[] = [];
      // rtl_sdr writes unsigned bytes; the kept recordings are signed.
      const samples = Buffer.from(readFileSync(recording('fan low button')).map((b) => b ^ 0x80));
      capture.recorder = (tool, args) => {
        calls.push({ tool, args });
        return Promise.resolve(samples);
      };
      return { capture, calls, http: request(test.app.getHttpServer()) };
    };

    it('is ready', async () => {
      const { http } = await plugIn();

      const status = await http.get('/api/capture').expect(200);

      expect(status.body).toEqual({
        ready: true,
        receiver: 'rtl-sdr',
        device: null,
        message: 'RTL-SDR connected.',
        listening: null,
      });
    });

    it('tells open pages when the receiver is plugged in and pulled out', async () => {
      test = await createTestApp({ CAPTURE_FILE: undefined, CAPTURE_DEVICE: undefined });
      const capture = test.app.get(CaptureService);
      capture.hasTool = () => true;
      const empty = usbWith('1d6b:0002');
      const plugged = usbWith('1d6b:0002', '0bda:2838');
      writeFileSync(join(plugged, '1-2', 'manufacturer'), 'Realtek\n');
      writeFileSync(join(plugged, '1-2', 'product'), 'RTL2838UHIDIR\n');
      capture.usbDevicesDir = empty;
      capture.checkForChange();
      const told: AppEvent[] = [];
      const listening = test.app
        .get(EventsService)
        .stream.subscribe((event) => told.push(event));

      capture.checkForChange(); // nothing changed: nothing to tell
      capture.usbDevicesDir = plugged;
      capture.checkForChange();
      capture.checkForChange();
      capture.usbDevicesDir = empty;
      capture.checkForChange();
      listening.unsubscribe();

      expect(told).toEqual([
        {
          type: 'capture',
          data: {
            ready: true,
            receiver: 'rtl-sdr',
            device: 'Realtek RTL2838UHIDIR',
            message: 'RTL-SDR connected.',
            listening: null,
          },
        },
        {
          type: 'capture',
          data: expect.objectContaining({ ready: false, receiver: null, device: null }),
        },
      ]);
    });

    it('records four seconds beside the frequency and reads the code', async () => {
      const { http, calls } = await plugIn();

      const result = await http
        .post('/api/capture/record')
        .send({ frequencyHz: 303_941_000 })
        .expect(200);

      expect(calls).toEqual([
        {
          tool: 'rtl_sdr',
          args: ['-f', '303816000', '-s', '1000000', '-n', '4000000', '-'],
        },
      ]);
      expect(result.body.heard).toBe(true);
      expect(result.body.candidates[0]).toMatchObject({ code: LOW });
      expect(result.body.symbolUs).toBeGreaterThan(330);
      expect(result.body.symbolUs).toBeLessThan(365);
      expect(result.body.pauseUs).toBeGreaterThan(10_000);
      // Tuned 125 kHz low, and the remote sits about 171 kHz below centre.
      expect(result.body.frequencyHz).toBeGreaterThan(303_600_000);
      expect(result.body.frequencyHz).toBeLessThan(303_700_000);
      expect(result.body.frequencyHz % 1000).toBe(0);
    });

    it('keeps the recording for download, and only the latest few', async () => {
      const { http } = await plugIn();

      const result = await http
        .post('/api/capture/record')
        .send({ frequencyHz: 303_941_000 })
        .expect(200);
      const download = await http
        .get(`/api/capture/recordings/${result.body.recording}`)
        .buffer(true)
        .parse((res, done) => {
          const chunks: Buffer[] = [];
          res.on('data', (chunk: Buffer) => chunks.push(chunk));
          res.on('end', () => done(null, Buffer.concat(chunks)));
        })
        .expect(200);

      expect(result.body.recording).toMatch(/_303816000Hz_1000000sps\.cu8$/);
      expect((download.body as Buffer).length).toBe(
        readFileSync(recording('fan low button')).length,
      );
      expect(readdirSync(join(test.dataDir, 'recordings'))).toHaveLength(1);
    });

    it('answers 404 for a recording it does not have, and for paths', async () => {
      const { http } = await plugIn();

      await http.get('/api/capture/recordings/20260101T000000Z_1Hz_1sps.cu8').expect(404);
      await http.get('/api/capture/recordings/..%2Ffans.json').expect(404);
    });

    it('reports nothing heard when the remote was not pressed', async () => {
      const { http, capture } = await plugIn();
      capture.recorder = () => Promise.resolve(Buffer.alloc(8_000_000, 127));

      const result = await http
        .post('/api/capture/record')
        .send({ frequencyHz: 433_920_000 })
        .expect(200);

      expect(result.body).toMatchObject({
        heard: false,
        candidates: [],
        frequencyHz: null,
        symbolUs: null,
      });
    });

    it('refuses a second recording while one is running', async () => {
      const { http, capture } = await plugIn();
      const samples = await capture.recorder('', [], 0, 0);
      let finish = () => {};
      capture.recorder = () =>
        new Promise((resolve) => {
          finish = () => resolve(samples);
        });

      const first = http.post('/api/capture/record').send({ frequencyHz: 433_920_000 });
      const running = first.then((res) => res);
      await new Promise((resolve) => setTimeout(resolve, 50));
      await http.post('/api/capture/record').send({ frequencyHz: 433_920_000 }).expect(409);
      finish();

      expect((await running).status).toBe(200);
    });

    it('turns a failing receiver into an explanation', async () => {
      const { http, capture } = await plugIn();
      capture.recorder = () =>
        Promise.reject(
          Object.assign(new Error('exit 1'), { stderr: 'usb_claim_interface error -6\n' }),
        );

      const result = await http
        .post('/api/capture/record')
        .send({ frequencyHz: 433_920_000 })
        .expect(503);

      expect(result.body.message).toBe(
        'Could not listen: the RTL-SDR is in use by another program',
      );
    });

    it('finds the band a held button transmits on', async () => {
      const { http, capture, calls } = await plugIn();
      const pressed = await capture.recorder('', [], 0, 0);
      calls.length = 0;
      capture.recorder = (tool, args) => {
        calls.push({ tool, args });
        // The remote is only there when the receiver is tuned near 433.92 MHz.
        return Promise.resolve(
          args[1] === String(433_920_000 - 125_000) ? pressed : Buffer.alloc(1_400_000, 127),
        );
      };

      const result = await http.post('/api/capture/find-frequency').expect(200);

      expect(calls.length).toBe(7);
      expect(calls.every((call) => call.args[5] === '700000')).toBe(true);
      expect(result.body.found).toBe(true);
      expect(result.body.frequencyHz).toBeGreaterThan(433_500_000);
      expect(result.body.frequencyHz).toBeLessThan(433_800_000);
      expect(result.body.tried.filter((band: { heard: boolean }) => band.heard)).toHaveLength(1);
    });

    it('rejects a request without a frequency', async () => {
      const { http } = await plugIn();

      await http.post('/api/capture/record').send({}).expect(400);
      await http.post('/api/capture/record').send({ frequencyHz: 'high' }).expect(400);
    });
  });

  describe('with a HackRF', () => {
    it('asks hackrf_transfer for signed samples at 2 MS/s', async () => {
      test = await createTestApp({ CAPTURE_FILE: undefined, CAPTURE_DEVICE: undefined });
      const capture = test.app.get(CaptureService);
      capture.usbDevicesDir = usbWith('1d50:6089');
      capture.hasTool = () => true;
      const calls: { tool: string; args: string[] }[] = [];
      capture.recorder = (tool, args) => {
        calls.push({ tool, args });
        return Promise.resolve(Buffer.alloc(16_000_000));
      };

      await request(test.app.getHttpServer())
        .post('/api/capture/record')
        .send({ frequencyHz: 433_920_000 })
        .expect(200);

      expect(calls).toEqual([
        {
          tool: 'hackrf_transfer',
          args: [
            '-r', '-', '-f', '433670000', '-s', '2000000', '-n', '8000000',
            '-a', '0', '-l', '24', '-g', '20',
          ],
        },
      ]);
    });
  });

  describe('replaying a file', () => {
    it('decodes it and reports the frequency that was asked for', async () => {
      test = await createTestApp({
        CAPTURE_FILE: recording('fan med button'),
        CAPTURE_DEVICE: undefined,
      });
      const http = request(test.app.getHttpServer());

      const status = await http.get('/api/capture').expect(200);
      const result = await http
        .post('/api/capture/record')
        .send({ frequencyHz: 303_941_000 })
        .expect(200);

      expect(status.body).toMatchObject({ ready: true, receiver: 'file' });
      expect(result.body.candidates[0].code).toBe('1011001001001001011001011001001001001');
      expect(result.body.frequencyHz).toBe(303_941_000);
    });
  });
});
