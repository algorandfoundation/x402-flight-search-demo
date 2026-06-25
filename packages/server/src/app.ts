/**
 * Builds the Express app for the MOCK resource server (NO payment yet).
 *
 * `createApp()` returns the configured app WITHOUT calling `listen`, so tests
 * (supertest) can import it without starting a real server. The actual
 * `listen` happens in `index.ts`.
 */

import cors from 'cors';
import express, { type Express } from 'express';
import { config } from './config.js';
import { searchHandler, makeEnrichHandler } from './handlers/flights.js';

export function createApp(): Express {
  const app = express();

  app.use(cors({ origin: config.clientOrigin }));
  app.use(express.json());

  app.post('/api/search', searchHandler);

  // POST /api/enrich/:n for n in {1,2,3,4}. A single param route validates the
  // batch size; anything outside 1..4 falls through to a 404.
  app.post('/api/enrich/:n', (req, res) => {
    const n = Number(req.params.n);
    if (!Number.isInteger(n) || n < 1 || n > 4) {
      res.status(404).json({ error: 'not found' });
      return;
    }
    makeEnrichHandler(n)(req, res);
  });

  // JSON parse errors and anything thrown synchronously land here as 400/500.
  app.use(
    (
      error: unknown,
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction
    ) => {
      // express.json() throws a SyntaxError with status 400 on malformed bodies.
      const status =
        typeof error === 'object' &&
        error !== null &&
        'status' in error &&
        typeof (error as { status?: unknown }).status === 'number'
          ? (error as { status: number }).status
          : 500;
      const message = error instanceof Error ? error.message : 'Internal server error';
      res.status(status).json({ error: message });
    }
  );

  return app;
}
