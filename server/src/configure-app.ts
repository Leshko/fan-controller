import { StandardSchemaValidationPipe } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { NextFunction, Request, Response } from 'express';
import { extname, join } from 'node:path';
import { AppPaths } from './core/app-paths.js';

/**
 * Everything about the HTTP surface that is not a module: shared by main.ts
 * and the tests so both run the same app.
 *
 *   /api/...   the REST API and the event stream
 *   the rest   the Angular app, whose router owns every other path
 */
export function configureApp(app: NestExpressApplication): void {
  app.setGlobalPrefix('api');
  app.useGlobalPipes(new StandardSchemaValidationPipe());

  const clientDir = app.get(AppPaths).clientDir;
  if (!clientDir) {
    app.use((req: Request, res: Response, next: NextFunction) => {
      if (isPageRequest(req)) {
        res
          .status(503)
          .type('text/plain')
          .send(
            'The API is running, but the web UI has not been built.\n' +
              'Run "npm run build" in web/, or use "npm start" there for development.\n',
          );
      } else {
        next();
      }
    });
    return;
  }

  app.useStaticAssets(clientDir, {
    index: false,
    setHeaders: (res, file) => {
      // Angular's build puts a content hash in these names, so they can be
      // cached for good; anything else is revalidated.
      res.setHeader(
        'Cache-Control',
        /[.-][A-Za-z0-9]{8,}\.(js|css)$/.test(file)
          ? 'public, max-age=31536000, immutable'
          : 'no-cache',
      );
    },
  });
  // Deep links such as /fan/ceiling-fan are routes inside the Angular app.
  app.use((req: Request, res: Response, next: NextFunction) => {
    if (isPageRequest(req)) {
      // Never cached, so browsers pick up a new UI right after an update.
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(join(clientDir, 'index.html'));
    } else {
      next();
    }
  });
}

function isPageRequest(req: Request): boolean {
  return (
    req.method === 'GET' &&
    req.path !== '/api' &&
    !req.path.startsWith('/api/') &&
    extname(req.path) === ''
  );
}
