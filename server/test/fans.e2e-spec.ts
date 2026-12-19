import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import request from 'supertest';
import { createTestApp, type TestApp } from './helpers.js';

const LIGHT = '101100100100100101100100100100100101100';
const OFF = '101100100100100101100100100100101100100';
const MEDIUM = '101100100100100101100101100100100100100';
const HIGH = '110110010010010010110110010010010010010';

const newFan = {
  name: 'Bedroom Fan',
  rf: { frequencyHz: 303_875_000, bit0Us: 400, bit1Us: 400, repeat: 5, pauseUs: 9000 },
  light: { mode: 'discrete', onCode: '1011', offCode: '1001' },
  fanOffCode: '1100',
  speeds: [
    { name: 'Low', code: '1110' },
    { name: 'High', code: '1111' },
  ],
};

describe('Fans API', () => {
  let t: TestApp;
  const api = () => request(t.app.getHttpServer());

  beforeEach(async () => {
    t = await createTestApp();
  });
  afterEach(() => t.close());

  it('starts with the original fan so the existing setup keeps working', async () => {
    const { body } = await api().get('/api/fans').expect(200);
    expect(body).toHaveLength(1);
    expect(body[0]).toMatchObject({
      id: 'ceiling-fan',
      name: 'Ceiling Fan',
      rf: { frequencyHz: 303_941_000, bit0Us: 333, bit1Us: 333, repeat: 4, pauseUs: 10_000 },
      light: { mode: 'toggle', toggleCode: LIGHT },
      state: { light: false, speed: 0 },
    });
    expect(body[0].speeds.map((s: { name: string }) => s.name)).toEqual([
      'Low',
      'Medium',
      'High',
    ]);
  });

  describe('a toggle light', () => {
    it('sends the toggle code once when asked for "off" twice', async () => {
      await api()
        .post('/api/fans/ceiling-fan/command')
        .send({ type: 'light', on: true })
        .expect(200);
      expect(t.transmitter.sent).toEqual([LIGHT]);

      const first = await api()
        .post('/api/fans/ceiling-fan/command')
        .send({ type: 'light', on: false })
        .expect(200);
      expect(first.body).toMatchObject({ skipped: false, fan: { state: { light: false } } });

      // The bug this replaces: a second "off" used to turn the light back on.
      const second = await api()
        .post('/api/fans/ceiling-fan/command')
        .send({ type: 'light', on: false })
        .expect(200);
      expect(second.body).toMatchObject({ skipped: true, fan: { state: { light: false } } });
      expect(t.transmitter.sent).toEqual([LIGHT, LIGHT]);
    });

    it('presses the button once when two "on" requests arrive together', async () => {
      await Promise.all([
        api().post('/api/fans/ceiling-fan/command').send({ type: 'light', on: true }),
        api().post('/api/fans/ceiling-fan/command').send({ type: 'light', on: true }),
      ]);
      expect(t.transmitter.sent).toEqual([LIGHT]);
    });

    it('syncs the tracked state without transmitting', async () => {
      const { body } = await api()
        .put('/api/fans/ceiling-fan/state')
        .send({ light: true })
        .expect(200);
      expect(body.state.light).toBe(true);
      expect(t.transmitter.sent).toEqual([]);

      // Now "off" really is a change, so the button gets pressed.
      await api()
        .post('/api/fans/ceiling-fan/command')
        .send({ type: 'light', on: false })
        .expect(200);
      expect(t.transmitter.sent).toEqual([LIGHT]);
    });

    it('always sends for an explicit toggle', async () => {
      const { body } = await api()
        .post('/api/fans/ceiling-fan/command')
        .send({ type: 'lightToggle' })
        .expect(200);
      expect(body.fan.state.light).toBe(true);
      expect(t.transmitter.sent).toEqual([LIGHT]);
    });
  });

  describe('fan speed', () => {
    it('sets a speed, turns off, and comes back on at the last speed', async () => {
      await api().post('/api/fans/ceiling-fan/command').send({ type: 'speed', speed: 3 }).expect(200);
      await api().post('/api/fans/ceiling-fan/command').send({ type: 'power', on: false }).expect(200);
      const { body } = await api()
        .post('/api/fans/ceiling-fan/command')
        .send({ type: 'power', on: true })
        .expect(200);
      expect(body.fan.state).toMatchObject({ speed: 3, lastSpeed: 3 });
      expect(t.transmitter.sent).toEqual([HIGH, OFF, HIGH]);
    });

    it('turns a fan that has never run on at the middle speed', async () => {
      const { body } = await api()
        .post('/api/fans/ceiling-fan/command')
        .send({ type: 'power', on: true })
        .expect(200);
      expect(body.fan.state.speed).toBe(2);
      expect(t.transmitter.sent).toEqual([MEDIUM]);
    });

    it('re-sends the current speed, since speed buttons are absolute', async () => {
      await api().post('/api/fans/ceiling-fan/command').send({ type: 'speed', speed: 2 });
      await api().post('/api/fans/ceiling-fan/command').send({ type: 'speed', speed: 2 });
      expect(t.transmitter.sent).toEqual([MEDIUM, MEDIUM]);
    });

    it('rejects a speed the fan does not have', async () => {
      await api()
        .post('/api/fans/ceiling-fan/command')
        .send({ type: 'speed', speed: 4 })
        .expect(400);
      expect(t.transmitter.sent).toEqual([]);
    });

    it('syncs the speed without transmitting', async () => {
      const { body } = await api()
        .put('/api/fans/ceiling-fan/state')
        .send({ speed: 1 })
        .expect(200);
      expect(body.state).toMatchObject({ speed: 1, lastSpeed: 1 });
      expect(t.transmitter.sent).toEqual([]);
    });
  });

  it('leaves the state alone when the radio fails', async () => {
    t.transmitter.failWith = new Error('sendook missing');
    await api()
      .post('/api/fans/ceiling-fan/command')
      .send({ type: 'light', on: true })
      .expect(500);
    const { body } = await api().get('/api/fans/ceiling-fan').expect(200);
    expect(body.state.light).toBe(false);
  });

  describe('adding and editing fans', () => {
    it('adds a second fan with its own id, codes and state', async () => {
      const created = await api().post('/api/fans').send(newFan).expect(201);
      expect(created.body).toMatchObject({
        id: 'bedroom-fan',
        state: { light: false, speed: 0 },
      });

      await api().post('/api/fans/bedroom-fan/command').send({ type: 'light', on: false }).expect(200);
      await api().post('/api/fans/bedroom-fan/command').send({ type: 'speed', speed: 2 }).expect(200);
      // Discrete lights have a real "off" button, so it is always sent.
      expect(t.transmitter.sent).toEqual(['1001', '1111']);

      const { body } = await api().get('/api/fans').expect(200);
      expect(body.map((f: { id: string }) => f.id)).toEqual(['ceiling-fan', 'bedroom-fan']);
      expect(body[0].state.speed).toBe(0);
    });

    it('gives two fans with the same name different ids', async () => {
      await api().post('/api/fans').send(newFan).expect(201);
      const second = await api().post('/api/fans').send(newFan).expect(201);
      expect(second.body.id).toBe('bedroom-fan-2');
    });

    it('rejects codes that are not 0s and 1s', async () => {
      const { body } = await api()
        .post('/api/fans')
        .send({ ...newFan, fanOffCode: '1100; reboot' })
        .expect(400);
      expect(body.message.join(' ')).toContain('fanOffCode');
    });

    it('keeps the id and fits the state when a fan is edited', async () => {
      await api().post('/api/fans/ceiling-fan/command').send({ type: 'speed', speed: 3 });
      const { body } = await api()
        .put('/api/fans/ceiling-fan')
        .send({ ...newFan, name: 'Renamed' })
        .expect(200);
      // The edited fan has two speeds, so "3" no longer exists.
      expect(body).toMatchObject({ id: 'ceiling-fan', name: 'Renamed', state: { speed: 2 } });
    });

    it('deletes a fan', async () => {
      await api().delete('/api/fans/ceiling-fan').expect(204);
      await api().get('/api/fans/ceiling-fan').expect(404);
      await api().post('/api/fans/ceiling-fan/command').send({ type: 'lightToggle' }).expect(404);
    });

    it('remembers fans and their state across a restart', async () => {
      await api().post('/api/fans').send(newFan).expect(201);
      await api().put('/api/fans/ceiling-fan/state').send({ light: true }).expect(200);
      const dataDir = t.dataDir;
      await t.app.close();

      const again = await createTestApp({ DATA_DIR: dataDir });
      try {
        const { body } = await request(again.app.getHttpServer()).get('/api/fans').expect(200);
        expect(body.map((f: { id: string }) => f.id)).toEqual(['ceiling-fan', 'bedroom-fan']);
        expect(body[0].state.light).toBe(true);
      } finally {
        await again.app.close();
      }
    });
  });
});

describe('Settings API', () => {
  let t: TestApp;
  const api = () => request(t.app.getHttpServer());

  beforeEach(async () => {
    t = await createTestApp();
  });
  afterEach(() => t.close());

  it('never returns the MQTT password, and keeps nothing it was not asked to', async () => {
    const { body } = await api()
      .patch('/api/settings')
      // An older page may still send the repository and token fields.
      .send({ mqtt: { password: 'hunter2' }, update: { token: 'ghp_example', repo: 'a/b' } })
      .expect(200);
    expect(JSON.stringify(body)).not.toContain('hunter2');
    expect(body.mqtt.hasPassword).toBe(true);
    expect(body.update).toEqual({ autoUpdate: true });
    expect(readFileSync(join(t.dataDir, 'settings.json'), 'utf8')).not.toContain('ghp_example');

    // Leaving a secret out keeps it; other fields change independently.
    const next = await api()
      .patch('/api/settings')
      .send({ mqtt: { baseTopic: 'fans' } })
      .expect(200);
    expect(next.body.mqtt).toMatchObject({ baseTopic: 'fans', hasPassword: true });
  });

  it('rejects a broker address that is not a URL', async () => {
    await api().patch('/api/settings').send({ mqtt: { url: '192.168.1.10' } }).expect(400);
  });
});
