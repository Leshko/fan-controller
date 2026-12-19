import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createWriteStream, existsSync, readFileSync } from 'node:fs';
import {
  mkdir,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  symlink,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { basename, join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { AppPaths } from '../core/app-paths.js';
import { EventsService } from '../core/events.service.js';
import { SettingsService } from '../settings/settings.service.js';
import { isNewer, parseVersion } from './version.util.js';

export interface UpdateStatus {
  currentVersion: string;
  /** Newest published release, once a check has succeeded. */
  latestVersion: string | null;
  updateAvailable: boolean;
  releaseNotes: string | null;
  releaseUrl: string | null;
  /** False in development: there is no install root to put a release in. */
  canInstall: boolean;
  step: 'idle' | 'checking' | 'downloading' | 'installing' | 'restarting';
  lastChecked: string | null;
  error: string | null;
  /**
   * Set when the launcher gave up on an update that would not start and went
   * back to the previous release: the version that failed.
   */
  rolledBackFrom: string | null;
}

interface ReleaseAsset {
  name: string;
  /** API URL; with "Accept: application/octet-stream" it serves the file. */
  url: string;
}

interface Release {
  tag_name: string;
  body: string | null;
  html_url: string;
  assets: ReleaseAsset[];
}

/** Written before switching releases; the launcher counts start attempts in it. */
const PENDING_FILE = 'update-pending';
/** Written by the launcher when it rolls back; holds the version that failed. */
const ROLLED_BACK_FILE = 'update-rolled-back';

const FIRST_CHECK_MS = 60_000;
const CHECK_EVERY_MS = 6 * 60 * 60 * 1000;
/** A release that stays up this long is considered good. */
const CONFIRM_AFTER_MS = 30_000;

/**
 * Over-the-air updates from GitHub Releases.
 *
 * Each release carries a tarball built by .github/workflows/release.yml and
 * its SHA-256. Installing one means: download, verify, unpack beside the
 * running release, repoint the `current` symlink and exit; systemd starts the
 * new release. Data lives outside the release directories and is untouched.
 * If the new release cannot start, the launcher (deploy/launcher.sh) switches
 * back to the previous one.
 */
@Injectable()
export class UpdateService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(UpdateService.name);
  private readonly timers: NodeJS.Timeout[] = [];
  private release: Release | null = null;
  private state: UpdateStatus;

  /** Ends the process so the service manager starts the new release. */
  restart: () => void = () => {
    // SIGTERM runs the shutdown hooks (MQTT says "offline", streams close)...
    process.kill(process.pid, 'SIGTERM');
    // ...and this makes sure a stuck hook cannot keep the old release alive.
    setTimeout(() => process.exit(0), 5_000).unref();
  };

  constructor(
    private readonly paths: AppPaths,
    private readonly settings: SettingsService,
    private readonly events: EventsService,
  ) {
    this.state = {
      currentVersion: paths.version,
      latestVersion: null,
      updateAvailable: false,
      releaseNotes: null,
      releaseUrl: null,
      canInstall: paths.installRoot !== null,
      step: 'idle',
      lastChecked: null,
      error: null,
      rolledBackFrom: this.readRolledBack(),
    };
  }

  get status(): UpdateStatus {
    return this.state;
  }

  onApplicationBootstrap(): void {
    this.timers.push(
      setTimeout(() => void this.confirmBoot(), CONFIRM_AFTER_MS).unref(),
      setTimeout(() => void this.scheduledCheck(), FIRST_CHECK_MS).unref(),
      setInterval(() => void this.scheduledCheck(), CHECK_EVERY_MS).unref(),
    );
  }

  onModuleDestroy(): void {
    for (const timer of this.timers) clearTimeout(timer);
  }

  /** Asks GitHub for the newest release. */
  async check(): Promise<UpdateStatus> {
    this.assertIdle();
    this.set({ step: 'checking', error: null });
    try {
      const repo = this.settings.get().update.repo;
      if (!repo) {
        throw new Error('No GitHub repository is set (Settings, Updates)');
      }
      const response = await this.github(`/repos/${repo}/releases/latest`);
      const release = (await response.json()) as Release;
      const latest = release.tag_name.replace(/^v/, '');
      this.release = release;
      this.set({
        step: 'idle',
        latestVersion: latest,
        updateAvailable: isNewer(latest, this.paths.version),
        releaseNotes: release.body?.slice(0, 4000) || null,
        releaseUrl: release.html_url,
        lastChecked: new Date().toISOString(),
      });
    } catch (error) {
      this.fail(error);
    }
    return this.state;
  }

  /**
   * Starts installing the newest release and returns at once; progress
   * arrives as `update` events, and the app restarts at the end.
   */
  async install(): Promise<UpdateStatus> {
    this.assertIdle();
    if (!this.state.canInstall) {
      throw new BadRequestException(
        'This copy was not set up by deploy/install.sh, so there is nowhere to install an update',
      );
    }
    if (!this.release) await this.check();
    const release = this.release;
    if (!release || !this.state.updateAvailable) {
      throw new ConflictException(
        this.state.error ?? 'Already running the newest release',
      );
    }
    this.set({ step: 'downloading', error: null });
    void this.installRelease(release).catch((error: unknown) => this.fail(error));
    return this.state;
  }

  // ---- Installing --------------------------------------------------------

  private async installRelease(release: Release): Promise<void> {
    const root = this.paths.installRoot!;
    const version = release.tag_name.replace(/^v/, '');
    if (!parseVersion(version)) {
      throw new Error(`"${release.tag_name}" is not a version this updater understands`);
    }
    const tarball = release.assets.find((a) => a.name.endsWith('.tar.gz'));
    const checksum = release.assets.find(
      (a) => a.name === `${tarball?.name}.sha256`,
    );
    if (!tarball || !checksum) {
      throw new Error(
        `Release ${release.tag_name} has no .tar.gz with a .sha256 beside it`,
      );
    }

    const releases = join(root, 'releases');
    await mkdir(releases, { recursive: true });
    const archive = `.download-${version}.tar.gz`;
    const staging = `.extract-${version}`;
    const target = join(releases, version);

    try {
      const expected = (await (await this.download(checksum)).text())
        .trim()
        .split(/\s+/)[0]
        .toLowerCase();
      const actual = await this.save(
        await this.download(tarball),
        join(releases, archive),
      );
      if (!/^[0-9a-f]{64}$/.test(expected) || actual !== expected) {
        throw new Error(
          `${tarball.name} does not match its checksum; nothing was installed`,
        );
      }

      this.set({ step: 'installing' });
      await rm(join(releases, staging), { recursive: true, force: true });
      await mkdir(join(releases, staging));
      // Relative names and a working directory keep every flavour of tar happy.
      await run('tar', ['-xzf', archive, '-C', staging], releases);
      await this.assertUsable(join(releases, staging), version);

      const current = join(root, 'current');
      const running = existsSync(current) ? await realpath(current) : null;
      if (running && basename(running) === version) {
        throw new Error(`Release ${version} is the one already running`);
      }
      await rm(target, { recursive: true, force: true });
      await rename(join(releases, staging), target);

      if (running) await pointLink(join(root, 'previous'), running);
      await rm(this.paths.dataFile(ROLLED_BACK_FILE), { force: true });
      await writeFile(this.paths.dataFile(PENDING_FILE), '0\n');
      await pointLink(current, target);
    } finally {
      await rm(join(releases, archive), { force: true });
      await rm(join(releases, staging), { recursive: true, force: true });
    }

    this.logger.log(`Installed ${version}; restarting into it`);
    this.set({ step: 'restarting', rolledBackFrom: null });
    setTimeout(() => this.restart(), 1_500).unref();
  }

  /** The unpacked release must at least look like one before it goes live. */
  private async assertUsable(dir: string, version: string): Promise<void> {
    if (!existsSync(join(dir, 'dist', 'main.js'))) {
      throw new Error('The downloaded release has no dist/main.js');
    }
    const pkg = JSON.parse(
      await readFile(join(dir, 'package.json'), 'utf8'),
    ) as { version?: string };
    if (pkg.version !== version) {
      throw new Error(
        `The download says it is ${pkg.version ?? 'unversioned'}, not ${version}`,
      );
    }
  }

  private download(asset: ReleaseAsset): Promise<Response> {
    return this.github(asset.url, 'application/octet-stream');
  }

  /** Streams a response to disk and returns its SHA-256. */
  private async save(response: Response, file: string): Promise<string> {
    if (!response.body) throw new Error('The download was empty');
    const hash = createHash('sha256');
    await pipeline(
      Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]),
      async function* (source: AsyncIterable<Buffer>) {
        for await (const chunk of source) {
          hash.update(chunk);
          yield chunk;
        }
      },
      createWriteStream(file),
    );
    return hash.digest('hex');
  }

  private async github(pathOrUrl: string, accept = 'application/vnd.github+json'): Promise<Response> {
    const { token, repo } = this.settings.get().update;
    const base = process.env.GITHUB_API_URL ?? 'https://api.github.com';
    const url = pathOrUrl.startsWith('http') ? pathOrUrl : `${base}${pathOrUrl}`;
    // The token only ever goes to the API host. Asset downloads redirect to a
    // storage host, and fetch drops the Authorization header on that hop.
    const sendToken = token !== '' && new URL(url).origin === new URL(base).origin;
    const response = await fetch(url, {
      headers: {
        Accept: accept,
        'User-Agent': 'fan-controller-updater',
        'X-GitHub-Api-Version': '2022-11-28',
        ...(sendToken ? { Authorization: `Bearer ${token}` } : {}),
      },
      signal: AbortSignal.timeout(5 * 60_000),
    });
    if (response.ok) return response;
    if (response.status === 404) {
      throw new Error(
        token
          ? `GitHub has no published release for ${repo} that this token can see`
          : `GitHub has no published release for ${repo}. If the repository is private, add a token in Settings`,
      );
    }
    if (response.status === 401) {
      throw new Error('GitHub rejected the token (Settings, Updates)');
    }
    if (response.status === 403 || response.status === 429) {
      throw new Error('GitHub is rate-limiting this address; try again later');
    }
    throw new Error(`GitHub answered ${response.status}`);
  }

  // ---- Housekeeping ------------------------------------------------------

  private async scheduledCheck(): Promise<void> {
    if (this.state.step !== 'idle') return;
    const status = await this.check();
    if (
      status.updateAvailable &&
      status.canInstall &&
      this.settings.get().update.autoUpdate
    ) {
      this.logger.log(`Auto-update: installing ${status.latestVersion}`);
      await this.install().catch((error: unknown) => this.fail(error));
    }
  }

  /**
   * The app has stayed up: tell the launcher the release is good (it stops
   * counting start attempts) and delete releases that are no longer needed.
   */
  private async confirmBoot(): Promise<void> {
    const root = this.paths.installRoot;
    if (!root) return;
    try {
      await rm(this.paths.dataFile(PENDING_FILE), { force: true });
      const keep = new Set<string>();
      for (const link of ['current', 'previous']) {
        const path = join(root, link);
        if (existsSync(path)) keep.add(basename(await realpath(path)));
      }
      const releases = join(root, 'releases');
      for (const name of await readdir(releases)) {
        if (keep.has(name)) continue;
        // Dot-names are an install's working files: leave a running one alone.
        if (name.startsWith('.') && this.state.step !== 'idle') continue;
        await rm(join(releases, name), { recursive: true, force: true });
      }
    } catch (error) {
      this.logger.warn(`Could not tidy up after the update: ${text(error)}`);
    }
  }

  private readRolledBack(): string | null {
    try {
      return (
        readFileSync(this.paths.dataFile(ROLLED_BACK_FILE), 'utf8').trim() ||
        null
      );
    } catch {
      return null;
    }
  }

  private assertIdle(): void {
    if (this.state.step !== 'idle') {
      throw new ConflictException(`An update is already ${this.state.step}`);
    }
  }

  private fail(error: unknown): void {
    this.logger.warn(`Update: ${text(error)}`);
    this.set({ step: 'idle', error: text(error) });
  }

  private set(patch: Partial<UpdateStatus>): void {
    this.state = { ...this.state, ...patch };
    this.events.emit('update', this.state);
  }
}

/**
 * Points `link` at `target`, replacing what it pointed at before. Creating
 * the link under another name and renaming it over the old one means there is
 * never a moment without a `current`.
 */
async function pointLink(link: string, target: string): Promise<void> {
  const tmp = `${link}.new`;
  await unlink(tmp).catch(() => undefined);
  // 'junction' only matters on Windows (development); elsewhere it is ignored.
  await symlink(target, tmp, 'junction');
  try {
    await rename(tmp, link);
  } catch {
    // Windows cannot rename over an existing junction.
    await unlink(link);
    await rename(tmp, link);
  }
}

function run(file: string, args: string[], cwd: string): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(file, args, { cwd, timeout: 5 * 60_000 }, (error, _out, stderr) => {
      if (error) {
        reject(new Error(`${file} failed: ${stderr.trim() || error.message}`));
      } else {
        resolve();
      }
    });
  });
}

function text(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
