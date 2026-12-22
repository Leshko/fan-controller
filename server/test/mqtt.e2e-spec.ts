import { Aedes } from 'aedes';
import { connectAsync, type MqttClient } from 'mqtt';
import { createServer, type AddressInfo, type Server } from 'node:net';
import request from 'supertest';
import { createTestApp, eventually, type TestApp } from './helpers.js';

const LIGHT = '101100100100100101100100100100100101100';
const OFF = '101100100100100101100100100100101100100';
const LOW = '101100100100100101100100101100100100100';
const HIGH = '110110010010010010110110010010010010010';

/** Home Assistant's side of the conversation, against a real broker. */
describe('Home Assistant over MQTT', () => {
  let broker: Aedes;
  let server: Server;
  let t: TestApp;
  let ha: MqttClient;
  /** Latest payload seen per topic, like a retained-message view. */
  const seen = new Map<string, string>();

  const json = (topic: string) => JSON.parse(seen.get(topic) ?? 'null') as Record<string, unknown>;
  const expectTopic = (topic: string, payload: string) =>
    eventually(() => expect(seen.get(topic)).toBe(payload));

  beforeEach(async () => {
    seen.clear();
    broker = await Aedes.createBroker();
    server = createServer(broker.handle);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const url = `mqtt://127.0.0.1:${(server.address() as AddressInfo).port}`;

    t = await createTestApp({ MQTT_URL: url, PUBLIC_URL: 'http://fanpi.local:3000' });
    ha = await connectAsync(url);
    ha.on('message', (topic, payload) => seen.set(topic, payload.toString()));
    await ha.subscribeAsync('#');
    await expectTopic('fancontroller/status', 'online');
  });

  afterEach(async () => {
    await ha.endAsync();
    await t.close();
    await new Promise<void>((resolve) => broker.close(() => resolve()));
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('announces each fan as a fan entity and a light entity on one device', async () => {
    await eventually(() =>
      expect(seen.has('homeassistant/light/fancontroller_ceiling_fan/config')).toBe(true),
    );
    const fan = json('homeassistant/fan/fancontroller_ceiling_fan/config');
    expect(fan).toMatchObject({
      unique_id: 'fancontroller_ceiling_fan_fan',
      availability_topic: 'fancontroller/status',
      command_topic: 'fancontroller/ceiling-fan/fan/set',
      state_topic: 'fancontroller/ceiling-fan/fan/state',
      percentage_command_topic: 'fancontroller/ceiling-fan/fan/percentage/set',
      percentage_state_topic: 'fancontroller/ceiling-fan/fan/percentage/state',
      speed_range_min: 1,
      speed_range_max: 3,
      device: {
        identifiers: ['fancontroller_ceiling_fan'],
        name: 'Ceiling Fan',
        configuration_url: 'http://fanpi.local:3000/fan/ceiling-fan',
      },
    });
    const light = json('homeassistant/light/fancontroller_ceiling_fan/config');
    expect(light).toMatchObject({
      unique_id: 'fancontroller_ceiling_fan_light',
      command_topic: 'fancontroller/ceiling-fan/light/set',
      state_topic: 'fancontroller/ceiling-fan/light/state',
      device: { identifiers: ['fancontroller_ceiling_fan'] },
    });
    await expectTopic('fancontroller/ceiling-fan/fan/state', 'OFF');
    await expectTopic('fancontroller/ceiling-fan/light/state', 'OFF');
  });

  it('does not toggle the light when Home Assistant sends OFF twice', async () => {
    await ha.publishAsync('fancontroller/ceiling-fan/light/set', 'ON');
    await expectTopic('fancontroller/ceiling-fan/light/state', 'ON');
    await ha.publishAsync('fancontroller/ceiling-fan/light/set', 'OFF');
    await expectTopic('fancontroller/ceiling-fan/light/state', 'OFF');
    await ha.publishAsync('fancontroller/ceiling-fan/light/set', 'OFF');
    // Give the second OFF time to be (wrongly) acted on before checking.
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(t.transmitter.sent).toEqual([LIGHT, LIGHT]);
    expect(seen.get('fancontroller/ceiling-fan/light/state')).toBe('OFF');
  });

  it('sets the speed from a percentage command and reports it back', async () => {
    await ha.publishAsync('fancontroller/ceiling-fan/fan/percentage/set', '3');
    await expectTopic('fancontroller/ceiling-fan/fan/state', 'ON');
    await expectTopic('fancontroller/ceiling-fan/fan/percentage/state', '3');
    await ha.publishAsync('fancontroller/ceiling-fan/fan/set', 'OFF');
    await expectTopic('fancontroller/ceiling-fan/fan/state', 'OFF');
    await eventually(() => expect(t.transmitter.sent).toEqual([HIGH, OFF]));
  });

  it('turns ON followed by a speed into a single transmission', async () => {
    // What Home Assistant sends for "turn on at low".
    await ha.publishAsync('fancontroller/ceiling-fan/fan/set', 'ON');
    await ha.publishAsync('fancontroller/ceiling-fan/fan/percentage/set', '1');
    await expectTopic('fancontroller/ceiling-fan/fan/percentage/state', '1');
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(t.transmitter.sent).toEqual([LOW]);
  });

  it('turns on at the last speed for a bare ON', async () => {
    // The state topic starts out as OFF, so wait on what was transmitted to
    // know each command has really been carried out before sending the next.
    await ha.publishAsync('fancontroller/ceiling-fan/fan/percentage/set', '3');
    await eventually(() => expect(t.transmitter.sent).toEqual([HIGH]));
    await ha.publishAsync('fancontroller/ceiling-fan/fan/set', 'OFF');
    await eventually(() => expect(t.transmitter.sent).toEqual([HIGH, OFF]));
    await expectTopic('fancontroller/ceiling-fan/fan/state', 'OFF');
    await ha.publishAsync('fancontroller/ceiling-fan/fan/set', 'ON');
    await eventually(() => expect(t.transmitter.sent).toEqual([HIGH, OFF, HIGH]));
    await expectTopic('fancontroller/ceiling-fan/fan/state', 'ON');
    await expectTopic('fancontroller/ceiling-fan/fan/percentage/state', '3');
  });

  it('mirrors changes made in the web UI, including a state sync', async () => {
    await request(t.app.getHttpServer())
      .put('/api/fans/ceiling-fan/state')
      .send({ light: true })
      .expect(200);
    await expectTopic('fancontroller/ceiling-fan/light/state', 'ON');
    expect(t.transmitter.sent).toEqual([]);
  });

  it('adds a new fan to Home Assistant and removes it again when deleted', async () => {
    const api = request(t.app.getHttpServer());
    await api
      .post('/api/fans')
      .send({
        name: 'Porch',
        rf: { frequencyHz: 433_920_000, bit0Us: 300, bit1Us: 300, repeat: 3, pauseUs: 8000 },
        light: { mode: 'none' },
        fanOffCode: '1000',
        speeds: [{ name: 'On', code: '1001' }],
      })
      .expect(201);
    await eventually(() =>
      expect(seen.get('homeassistant/fan/fancontroller_porch/config')).toBeTruthy(),
    );
    const config = json('homeassistant/fan/fancontroller_porch/config');
    // One speed: plain on/off, no percentage slider. No light: no light entity.
    expect(config.percentage_command_topic).toBeUndefined();
    // Published after the fan's config, so it can arrive a moment later.
    await expectTopic('homeassistant/light/fancontroller_porch/config', '');

    await api.delete('/api/fans/porch').expect(204);
    // An empty retained config is how an entity is deleted from Home Assistant.
    await expectTopic('homeassistant/fan/fancontroller_porch/config', '');
  });

  it('offers extra buttons to Home Assistant and withdraws the ones edited away', async () => {
    const api = request(t.app.getHttpServer());
    const porch = {
      name: 'Porch',
      rf: { frequencyHz: 433_920_000, bit0Us: 300, bit1Us: 300, repeat: 3, pauseUs: 8000 },
      light: { mode: 'none' },
      fanOffCode: '1000',
      speeds: [{ name: 'On', code: '1001' }],
      buttons: [
        { name: 'Reverse', code: '1011', icon: 'reverse' },
        { name: '2 hour timer', code: '1101' },
      ],
    };
    const { body: created } = await api.post('/api/fans').send(porch).expect(201);
    const reverse = 'homeassistant/button/fancontroller_porch_button_reverse/config';
    const timer = 'homeassistant/button/fancontroller_porch_button_2_hour_timer/config';
    await eventually(() => expect(seen.get(timer)).toBeTruthy());

    // A button without an icon leaves Home Assistant's default in place.
    expect(json(timer).icon).toBeUndefined();
    expect(json(reverse)).toMatchObject({
      name: 'Reverse',
      icon: 'mdi:swap-horizontal',
      unique_id: 'fancontroller_porch_button_reverse',
      command_topic: 'fancontroller/porch/button/reverse/press',
      payload_press: 'PRESS',
      availability_topic: 'fancontroller/status',
      device: { identifiers: ['fancontroller_porch'], name: 'Porch' },
    });

    await ha.publishAsync('fancontroller/porch/button/reverse/press', 'PRESS');
    await eventually(() => expect(t.transmitter.sent).toEqual(['1011']));

    await api
      .put('/api/fans/porch')
      .send({ ...porch, buttons: [created.buttons[0]] })
      .expect(200);
    await expectTopic(timer, '');
    expect(seen.get(reverse)).toBeTruthy();

    await api.delete('/api/fans/porch').expect(204);
    await expectTopic(reverse, '');
  });

  it('announces everything again when Home Assistant restarts', async () => {
    await eventually(() =>
      expect(seen.has('homeassistant/fan/fancontroller_ceiling_fan/config')).toBe(true),
    );
    seen.clear();
    await ha.publishAsync('homeassistant/status', 'online');
    await eventually(() =>
      expect(seen.has('homeassistant/fan/fancontroller_ceiling_fan/config')).toBe(true),
    );
  });
});
