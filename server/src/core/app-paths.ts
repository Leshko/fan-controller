import { Injectable } from '@nestjs/common';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

interface PackageJson {
  version?: string;
  repository?: string | { url?: string };
}

/**
 * Where things live on disk.
 *
 * Installed on the Pi (see deploy/install.sh) the layout is:
 *
 *   <installRoot>/releases/<version>/   one directory per installed version
 *   <installRoot>/current               symlink to the running release
 *   <installRoot>/previous              symlink to the release before it
 *   <installRoot>/data/                 fans, settings - survives updates
 *
 * In development there is no install root: data sits in ./data and the UI is
 * served from the Angular build output if it exists.
 */
@Injectable()
export class AppPaths {
  /** Directory holding package.json: the release directory, or server/ in development. */
  readonly appRoot = resolve(import.meta.dirname, '..', '..');

  /** Set by the launcher on an installed system; null in development. */
  readonly installRoot = process.env.FANCONTROLLER_ROOT
    ? resolve(process.env.FANCONTROLLER_ROOT)
    : null;

  readonly dataDir = resolve(
    process.env.DATA_DIR ??
      (this.installRoot
        ? join(this.installRoot, 'data')
        : join(process.cwd(), 'data')),
  );

  readonly version: string;
  /** "owner/name" of the GitHub repository releases are published to. */
  readonly defaultRepo: string;

  constructor() {
    const pkg = this.readPackageJson();
    this.version = pkg.version ?? '0.0.0';
    const repository =
      typeof pkg.repository === 'string'
        ? pkg.repository
        : (pkg.repository?.url ?? '');
    this.defaultRepo =
      /(?:github:|github\.com[/:])([\w.-]+\/[\w.-]+?)(?:\.git)?$/.exec(
        repository,
      )?.[1] ?? '';
    mkdirSync(this.dataDir, { recursive: true });
  }

  /** The built Angular app, or null when it has not been built. */
  get clientDir(): string | null {
    const candidates = [
      process.env.CLIENT_DIR,
      join(this.appRoot, 'client'),
      join(this.appRoot, '..', 'web', 'dist', 'web', 'browser'),
    ];
    for (const dir of candidates) {
      if (dir && existsSync(join(dir, 'index.html'))) return resolve(dir);
    }
    return null;
  }

  dataFile(name: string): string {
    return join(this.dataDir, name);
  }

  private readPackageJson(): PackageJson {
    try {
      return JSON.parse(
        readFileSync(join(this.appRoot, 'package.json'), 'utf8'),
      ) as PackageJson;
    } catch {
      return {};
    }
  }
}
