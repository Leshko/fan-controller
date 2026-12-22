import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { createTestApp, type TestApp } from './helpers.js';

describe('Serving the UI behind Home Assistant ingress', () => {
  let t: TestApp;
  let clientDir: string;
  const api = () => request(t.app.getHttpServer());

  beforeEach(async () => {
    clientDir = mkdtempSync(join(tmpdir(), 'fancontroller-ui-'));
    writeFileSync(
      join(clientDir, 'index.html'),
      '<html><head><base href="/"></head><body></body></html>',
    );
    t = await createTestApp({ CLIENT_DIR: clientDir });
  });
  afterEach(async () => {
    await t.close();
    rmSync(clientDir, { recursive: true, force: true });
  });

  it('keeps the root base when opened directly', async () => {
    const res = await api().get('/fan/ceiling').expect(200);
    expect(res.text).toContain('<base href="/">');
  });

  it('sets the base to the ingress path', async () => {
    const res = await api()
      .get('/')
      .set('X-Ingress-Path', '/api/ingress/fans')
      .expect(200);
    expect(res.text).toContain('<base href="/api/ingress/fans/">');
    expect(res.headers.vary).toContain('X-Ingress-Path');
  });

  it('ignores an ingress path that is not a plain path', async () => {
    const res = await api()
      .get('/')
      .set('X-Ingress-Path', '/x"><script>alert(1)</script>')
      .expect(200);
    expect(res.text).toContain('<base href="/">');
    expect(res.text).not.toContain('<script>');
  });
});
