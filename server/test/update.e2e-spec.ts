import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import request from 'supertest';
import { AppPaths } from '../src/core/app-paths.js';
import { UpdateService } from '../src/update/update.service.js';
import { createTestApp, eventually, type TestApp } from './helpers.js';

/**
 * A release tarball as the release workflow builds it, served by a stand-in
 * for the two GitHub endpoints the updater uses.
 */
describe('Over-the-air updates', () => {
  let work: string;
  let root: string;
  let github: Server;
  let apiUrl: string;
  let t: TestApp;
  let restarts: number;
  /** What the fake GitHub serves; tests adjust it. */
  let published: { version: string; tarball: Buffer; sha256: string };
  let seenAuth: (string | undefined)[];
  /** The repository the app looks for releases in. */
  let repo: string;
  let unpublished: boolean;

  const api = () => request(t.app.getHttpServer());
  const running = () => basename(realpathSync(join(root, 'current')));

  function buildTarball(version: string): Buffer {
    const dir = join(work, `build-${version}`);
    mkdirSync(join(dir, 'dist'), { recursive: true });
    writeFileSync(join(dir, 'dist', 'main.js'), `console.log(${JSON.stringify(version)});\n`);
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ version }));
    const name = `fancontroller-${version}.tar.gz`;
    execFileSync('tar', ['-czf', name, '-C', `build-${version}`, '.'], { cwd: work });
    return readFileSync(join(work, name));
  }

  function publish(version: string): void {
    const tarball = buildTarball(version);
    published = {
      version,
      tarball,
      sha256: createHash('sha256').update(tarball).digest('hex'),
    };
  }

  beforeEach(async () => {
    work = mkdtempSync(join(tmpdir(), 'fancontroller-update-'));
    restarts = 0;
    seenAuth = [];
    unpublished = false;

    // An installed system: a running release with `current` pointing at it.
    root = join(work, 'install');
    const installed = join(root, 'releases', '0.0.1');
    mkdirSync(installed, { recursive: true });
    mkdirSync(join(root, 'data'));
    symlinkSync(installed, join(root, 'current'), 'junction');

    publish('99.0.0');
    github = createServer((req, res) => {
      seenAuth.push(req.headers.authorization);
      const name = `fancontroller-${published.version}.tar.gz`;
      if (req.url === `/repos/${repo}/releases/latest` && !unpublished) {
        res.setHeader('Content-Type', 'application/json');
        res.end(
          JSON.stringify({
            tag_name: `v${published.version}`,
            body: 'Faster fans.',
            html_url: 'https://example.invalid/release',
            assets: [
              { name, url: `${apiUrl}/assets/tarball` },
              { name: `${name}.sha256`, url: `${apiUrl}/assets/checksum` },
            ],
          }),
        );
      } else if (req.url === '/assets/tarball') {
        res.end(published.tarball);
      } else if (req.url === '/assets/checksum') {
        res.end(`${published.sha256}  ${name}\n`);
      } else {
        res.statusCode = 404;
        res.end();
      }
    });
    await new Promise<void>((resolve) => github.listen(0, '127.0.0.1', resolve));
    apiUrl = `http://127.0.0.1:${(github.address() as AddressInfo).port}`;

    t = await createTestApp({
      FANCONTROLLER_ROOT: root,
      DATA_DIR: join(root, 'data'),
      GITHUB_API_URL: apiUrl,
    });
    t.app.get(UpdateService).restart = () => {
      restarts++;
    };
    repo = t.app.get(AppPaths).repo;
  });

  afterEach(async () => {
    await t.close();
    await new Promise<void>((resolve) => github.close(() => resolve()));
    rmSync(work, { recursive: true, force: true });
  });

  it('reports a newer release', async () => {
    const { body } = await api().post('/api/update/check').expect(200);
    expect(body).toMatchObject({
      latestVersion: '99.0.0',
      updateAvailable: true,
      canInstall: true,
      releaseNotes: 'Faster fans.',
      error: null,
    });
  });

  it('installs it beside the running release, switches over and restarts', async () => {
    await api().post('/api/update/install').expect(202);
    await eventually(() => expect(restarts).toBe(1));

    expect(running()).toBe('99.0.0');
    expect(readFileSync(join(root, 'current', 'dist', 'main.js'), 'utf8')).toContain('99.0.0');
    // The old release is kept for the launcher to fall back to...
    expect(basename(realpathSync(join(root, 'previous')))).toBe('0.0.1');
    // ...and the launcher is told this release has yet to prove itself.
    expect(readFileSync(join(root, 'data', 'update-pending'), 'utf8').trim()).toBe('0');
    // Working files are gone.
    expect(existsSync(join(root, 'releases', '.download-99.0.0.tar.gz'))).toBe(false);

    const { body } = await api().get('/api/update').expect(200);
    expect(body.step).toBe('restarting');
  });

  it('leaves fans and settings alone', async () => {
    await api().put('/api/fans/ceiling-fan/state').send({ light: true }).expect(200);
    await api().post('/api/update/install').expect(202);
    await eventually(() => expect(restarts).toBe(1));
    const fans = JSON.parse(readFileSync(join(root, 'data', 'fans.json'), 'utf8'));
    expect(fans.fans[0].state.light).toBe(true);
  });

  it('refuses a download that does not match its checksum', async () => {
    published.sha256 = 'a'.repeat(64);
    await api().post('/api/update/install').expect(202);
    const status = await eventually(async () => {
      const { body } = await api().get('/api/update');
      expect(body.error).toBeTruthy();
      return body;
    });
    expect(status.error).toContain('checksum');
    expect(status.step).toBe('idle');
    expect(running()).toBe('0.0.1');
    expect(existsSync(join(root, 'releases', '99.0.0'))).toBe(false);
    expect(restarts).toBe(0);
  });

  it('has nothing to install when already on the newest release', async () => {
    publish('0.0.1');
    const { body } = await api().post('/api/update/check').expect(200);
    expect(body.updateAvailable).toBe(false);
    await api().post('/api/update/install').expect(409);
    expect(restarts).toBe(0);
  });

  it('looks in the repository it was built from, without credentials', async () => {
    expect(repo).toBe('Leshko/fan-controller');

    await api().post('/api/update/install').expect(202);
    await eventually(() => expect(restarts).toBe(1));

    // The release list, the tarball and its checksum.
    expect(seenAuth.length).toBeGreaterThanOrEqual(3);
    expect(seenAuth.filter((header) => header !== undefined)).toEqual([]);
  });

  it('installs a new release by itself unless that is turned off', async () => {
    const settings = await api().get('/api/settings').expect(200);
    expect(settings.body.update).toEqual({ autoUpdate: true });

    await api().patch('/api/settings').send({ update: { autoUpdate: false } }).expect(200);
    await t.app.get(UpdateService).scheduledCheck();
    expect((await api().get('/api/update')).body).toMatchObject({
      updateAvailable: true,
      step: 'idle',
    });
    expect(restarts).toBe(0);

    await api().patch('/api/settings').send({ update: { autoUpdate: true } }).expect(200);
    await t.app.get(UpdateService).scheduledCheck();
    await eventually(() => expect(restarts).toBe(1));
    expect(running()).toBe('99.0.0');
  });

  it('forgets the repository and token an older version stored', async () => {
    await t.close();
    writeFileSync(
      join(root, 'data', 'settings.json'),
      JSON.stringify({
        update: { repo: 'someone/else', token: 'old-secret', autoUpdate: false },
      }),
    );
    t = await createTestApp({
      FANCONTROLLER_ROOT: root,
      DATA_DIR: join(root, 'data'),
      GITHUB_API_URL: apiUrl,
    });

    const before = await api().get('/api/settings').expect(200);
    // A choice that was made is kept; the rest is gone.
    expect(before.body.update).toEqual({ autoUpdate: false });
    const { body } = await api().post('/api/update/check').expect(200);
    expect(body).toMatchObject({ latestVersion: '99.0.0', error: null });
    expect(seenAuth).toEqual([undefined]);

    // The next save writes the file without them.
    await api().patch('/api/settings').send({ update: { autoUpdate: true } }).expect(200);
    const stored = readFileSync(join(root, 'data', 'settings.json'), 'utf8');
    expect(stored).not.toContain('old-secret');
    expect(stored).not.toContain('someone/else');
  });

  it('explains a missing release instead of failing silently', async () => {
    unpublished = true;
    const { body } = await api().post('/api/update/check').expect(200);
    expect(body.error).toBe(`GitHub has no published release for ${repo}`);
    expect(body.updateAvailable).toBe(false);
  });

  it('cannot install without an install root (development)', async () => {
    const dev = await createTestApp({ GITHUB_API_URL: apiUrl });
    try {
      const devApi = request(dev.app.getHttpServer());
      const { body } = await devApi.get('/api/update').expect(200);
      expect(body.canInstall).toBe(false);
      await devApi.post('/api/update/install').expect(400);
    } finally {
      await dev.close();
    }
  });
});
