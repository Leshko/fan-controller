import { StandardSchemaValidationPipe } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { NextFunction, Request, Response } from 'express';
import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { AppPaths } from './core/app-paths.js';

/**
 * Everything about the HTTP surface that is not a module: shared by main.ts
 * and the tests so both run the same app.
 *
 *   /api/...   the REST API and the event stream
 *   the rest   the Angular app, whose router owns every other path
 *
 * Behind a Home Assistant ingress proxy the app lives under a sub-path such as
 * /api/ingress/fans/, which the proxy names in the X-Ingress-Path header. The
 * page's <base href> is set from it, and the UI uses only relative URLs, so
 * the same build works at the Pi's own address and through Home Assistant.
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
      res.setHeader('Vary', 'X-Ingress-Path');
      readFile(join(clientDir, 'index.html'), 'utf8').then(
        (html) =>
          res
            .type('html')
            .send(html.replace('<base href="/">', `<base href="${baseHref(req)}">`)),
        next,
      );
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

/**
 * The path the browser sees as the app's root: "/" when opened directly, or
 * the ingress path plus "/" when proxied. Anything that is not a plain path is
 * ignored, so the header cannot inject markup into the page.
 */
export function baseHref(req: Request): string {
  const ingress = req.get('X-Ingress-Path');
  if (ingress && /^(\/[A-Za-z0-9._~-]+)+\/?$/.test(ingress)) {
    return ingress.endsWith('/') ? ingress : `${ingress}/`;
  }
  return '/';
}
