import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { createTestApp, type TestApp } from './helpers.js';

/** A remote with six speeds, one power button and a row of extras. */
const dcFan = {
  name: 'Office Fan',
  rf: { frequencyHz: 433_920_000, bit0Us: 350, bit1Us: 350, repeat: 4, pauseUs: 11_000 },
  light: { mode: 'toggle', toggleCode: '1010' },
  fanOffCode: '1000',
  fanOffToggles: true,
  speeds: [1, 2, 3, 4, 5, 6].map((n) => ({ name: String(n), code: `11${n.toString(2).padStart(3, '0')}1` })),
  buttons: [
    { name: 'Dim -', code: '100001' },
    { name: 'Dim +', code: '100011' },
    { name: 'Reverse', code: '100111' },
  ],
};

describe('extra buttons and a power button that toggles', () => {
  let t: TestApp;
  let olderData = '';
  const api = () => request(t.app.getHttpServer());
  const press = (command: object) => api().post('/api/fans/office-fan/command').send(command);

  beforeEach(async () => {
    t = await createTestApp();
    await api().post('/api/fans').send(dcFan).expect(201);
  });
  afterEach(async () => {
    await t.close();
    if (olderData) rmSync(olderData, { recursive: true, force: true });
    olderData = '';
  });

  it('gives each button an id taken from its name', async () => {
    const { body } = await api().get('/api/fans/office-fan').expect(200);

    expect(body.buttons).toEqual([
      { id: 'dim', name: 'Dim -', code: '100001' },
      { id: 'dim-2', name: 'Dim +', code: '100011' },
      { id: 'reverse', name: 'Reverse', code: '100111' },
    ]);
  });

  it('sends the code of a pressed button and leaves the tracked state alone', async () => {
    const { body } = await press({ type: 'button', id: 'reverse' }).expect(200);

    expect(t.transmitter.sent).toEqual(['100111']);
    expect(body).toMatchObject({ skipped: false, transmitted: true });
    expect(body.fan.state).toEqual({ light: false, speed: 0, lastSpeed: 0 });
  });

  it('sends a button every time it is pressed', async () => {
    await press({ type: 'button', id: 'dim-2' }).expect(200);
    await press({ type: 'button', id: 'dim-2' }).expect(200);

    expect(t.transmitter.sent).toEqual(['100011', '100011']);
  });

  it('answers 404 for a button the fan does not have', async () => {
    const { body } = await press({ type: 'button', id: 'turbo' }).expect(404);

    expect(body.message).toBe('Office Fan has no button "turbo"');
    expect(t.transmitter.sent).toEqual([]);
  });

  it('keeps a button id when the button is renamed, and names new ones', async () => {
    const { body: before } = await api().get('/api/fans/office-fan').expect(200);
    const buttons = [
      { ...before.buttons[2], name: 'Summer / winter' },
      { name: 'Reverse', code: '111111' },
    ];

    const { body } = await api()
      .put('/api/fans/office-fan')
      .send({ ...dcFan, buttons })
      .expect(200);

    expect(body.buttons).toEqual([
      { id: 'reverse', name: 'Summer / winter', code: '100111' },
      { id: 'reverse-2', name: 'Reverse', code: '111111' },
    ]);
  });

  it('keeps the icon chosen for a button and refuses one it does not know', async () => {
    const buttons = [
      { name: 'Reverse', code: '100111', icon: 'reverse' },
      { name: 'Breeze', code: '101010' },
    ];

    const { body } = await api()
      .put('/api/fans/office-fan')
      .send({ ...dcFan, buttons })
      .expect(200);
    await api()
      .put('/api/fans/office-fan')
      .send({ ...dcFan, buttons: [{ name: 'Reverse', code: '100111', icon: 'rocket' }] })
      .expect(400);

    expect(body.buttons).toEqual([
      { id: 'reverse', name: 'Reverse', code: '100111', icon: 'reverse' },
      { id: 'breeze', name: 'Breeze', code: '101010' },
    ]);
  });

  it('rejects a button without a name or with a code that is not 0s and 1s', async () => {
    await api()
      .put('/api/fans/office-fan')
      .send({ ...dcFan, buttons: [{ name: ' ', code: '101' }] })
      .expect(400);
    await api()
      .put('/api/fans/office-fan')
      .send({ ...dcFan, buttons: [{ name: 'Timer', code: '12' }] })
      .expect(400);
  });

  it('does not press the power button when the fan is already off', async () => {
    const { body } = await press({ type: 'power', on: false }).expect(200);

    expect(t.transmitter.sent).toEqual([]);
    expect(body).toMatchObject({ skipped: true, transmitted: false });
  });

  it('presses the power button once to stop a running fan', async () => {
    await press({ type: 'speed', speed: 4 }).expect(200);
    await press({ type: 'speed', speed: 0 }).expect(200);
    await press({ type: 'speed', speed: 0 }).expect(200);

    expect(t.transmitter.sent).toEqual([dcFan.speeds[3].code, '1000']);
  });

  it('still sends "off" every time for a remote with a real off button', async () => {
    await api().post('/api/fans/ceiling-fan/command').send({ type: 'power', on: false }).expect(200);
    await api().post('/api/fans/ceiling-fan/command').send({ type: 'power', on: false }).expect(200);

    expect(t.transmitter.sent).toHaveLength(2);
  });

  it('loads fans saved before buttons existed', async () => {
    const file = join(t.dataDir, 'fans.json');
    const stored = JSON.parse(readFileSync(file, 'utf8')) as { fans: Record<string, unknown>[] };
    for (const fan of stored.fans) {
      delete fan.buttons;
      delete fan.fanOffToggles;
    }
    await t.close();
    olderData = mkdtempSync(join(tmpdir(), 'fancontroller-older-'));
    writeFileSync(join(olderData, 'fans.json'), JSON.stringify(stored));
    t = await createTestApp({ DATA_DIR: olderData });

    const { body } = await api().get('/api/fans/office-fan').expect(200);

    expect(body).toMatchObject({ buttons: [], fanOffToggles: false });
  });
});
