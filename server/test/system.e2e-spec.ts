import request from 'supertest';
import { createTestApp, type TestApp } from './helpers.js';

describe('System API', () => {
  let t: TestApp;
  const api = () => request(t.app.getHttpServer());

  beforeEach(async () => {
    t = await createTestApp();
  });
  afterEach(() => t.close());

  it('reports how the machine is doing', async () => {
    const { body } = await api().get('/api/system').expect(200);
    expect(body).toMatchObject({
      load: expect.any(Array),
      cores: expect.any(Number),
      memory: {
        totalBytes: expect.any(Number),
        availableBytes: expect.any(Number),
      },
      hostname: expect.any(String),
      appVersion: expect.any(String),
      nodeVersion: process.version,
      radio: {
        transmitter: expect.any(String),
        receiver: { ready: expect.any(Boolean) },
      },
      // Not installed by the installer, so never allowed to power off here.
      power: { available: false, reason: expect.any(String) },
    });
    expect(body.memory.availableBytes).toBeLessThanOrEqual(
      body.memory.totalBytes,
    );
  });

  it('needs an explicit confirmation to shut down or reboot', async () => {
    await api().post('/api/system/shutdown').send({}).expect(400);
    await api().post('/api/system/reboot').send({ confirm: 'yes' }).expect(400);
  });

  it('refuses to power off a copy the installer did not set up', async () => {
    const { body } = await api()
      .post('/api/system/shutdown')
      .send({ confirm: true })
      .expect(409);
    expect(body.message).toBeTruthy();
  });
});
