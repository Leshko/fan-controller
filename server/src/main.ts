import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module.js';
import { configureApp } from './configure-app.js';
import { AppPaths } from './core/app-paths.js';

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  configureApp(app);
  // SIGTERM (systemd stop, or a restart into an update) shuts down cleanly.
  app.enableShutdownHooks();

  const port = Number(process.env.PORT ?? 3000);
  // With no host, Node listens on IPv6 and IPv4 together. That matters for
  // links like http://fanpi.local/, which phones often resolve to IPv6.
  if (process.env.HOST) {
    await app.listen(port, process.env.HOST);
  } else {
    await app.listen(port);
  }

  const paths = app.get(AppPaths);
  new Logger('FanController').log(
    `Version ${paths.version} listening on port ${port}; data in ${paths.dataDir}`,
  );
}
await bootstrap();
