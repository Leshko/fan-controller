import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/configure-app.js';
import { RadioActivity } from '../src/rf/radio-activity.js';
import type { RfConfig } from '../src/rf/rf.schemas.js';
import { TransmitterService } from '../src/rf/transmitter.service.js';

/** Stands in for the radio and records what would have been sent. */
export class FakeTransmitter {
  readonly sent: string[] = [];
  /** Set to make the next transmissions fail. */
  failWith: Error | null = null;
  /** As the real transmitter does, says when the app is on the air. */
  activity: RadioActivity | null = null;

  send(_rf: RfConfig, code: string): Promise<{ sent: boolean }> {
    if (this.failWith) return Promise.reject(this.failWith);
    const transmit = () => {
      this.sent.push(code);
      return Promise.resolve({ sent: true });
    };
    return this.activity ? this.activity.during(transmit) : transmit();
  }
}

export interface TestApp {
  app: NestExpressApplication;
  transmitter: FakeTransmitter;
  dataDir: string;
  close: () => Promise<void>;
}

/**
 * The whole app on a throwaway data directory, with a fake radio. Paths and
 * first-run defaults are read from the environment when the app is created,
 * so `env` is applied first and restored on close.
 */
export async function createTestApp(
  env: Record<string, string | undefined> = {},
): Promise<TestApp> {
  const dataDir = mkdtempSync(join(tmpdir(), 'fancontroller-test-'));
  const applied: Record<string, string | undefined> = {
    DATA_DIR: dataDir,
    FANCONTROLLER_ROOT: undefined,
    MQTT_URL: undefined,
    // Keep the UI out of API tests whether or not web/ has been built.
    CLIENT_DIR: undefined,
    ...env,
  };
  const before = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries(applied)) {
    before.set(key, process.env[key]);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }

  const transmitter = new FakeTransmitter();
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(TransmitterService)
    .useValue(transmitter)
    .compile();
  const app = moduleRef.createNestApplication<NestExpressApplication>();
  configureApp(app);
  await app.init();
  transmitter.activity = app.get(RadioActivity);

  return {
    app,
    transmitter,
    dataDir,
    close: async () => {
      await app.close();
      for (const [key, value] of before) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

/** Polls until `check` stops throwing, for things that happen over MQTT or timers. */
export async function eventually<T>(
  check: () => T | Promise<T>,
  timeoutMs = 4000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      return await check();
    } catch (error) {
      if (Date.now() > deadline) throw error;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }
}
