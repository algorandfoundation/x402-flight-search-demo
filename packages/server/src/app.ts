/**
 * Builds the Express app for the x402-gated flight-search resource server.
 *
 * `createApp()` returns the configured app WITHOUT calling `listen`, so tests
 * (supertest) can import it without starting a real server. The actual
 * `listen` happens in `index.ts`.
 *
 * Payment gating: five route patterns (POST /api/search and
 * POST /api/enrich/{1..4}) are protected by the x402 Express middleware. The
 * middleware runs BEFORE the Express handlers; a request without a valid
 * `PAYMENT-SIGNATURE` gets a 402 from the middleware and never reaches a
 * handler. enrich/{n} for n outside 1..4 matches no gated pattern, so the
 * middleware passes it through (next()) to the ungated catch-all 404.
 */

import cors from 'cors';
import express, { type Express } from 'express';
import { x402HTTPResourceServer, paymentMiddlewareFromHTTPServer } from '@x402/express';
import {
  HTTPFacilitatorClient,
  x402ResourceServer,
  type FacilitatorClient,
  type RoutesConfig,
  type ProtectedRequestHook
} from '@x402/core/server';
import type { Network } from '@x402/core/types';
import { ExactAvmScheme } from '@x402/avm/exact/server';
import { decodeSignedTransaction } from 'algosdk';
import { config } from './config.js';
import { makeSearchHandler, makeEnrichHandler } from './handlers/flights.js';
import { resolveProvider, type FlightProvider } from './providers/index.js';

/**
 * Format a USD dollar amount as a PaymentRequirements price string ("$X.XX").
 */
function usd(amount: number): string {
  return `$${amount.toFixed(2)}`;
}

/**
 * Build the five gated route configs keyed by `METHOD path`. Each route advertises
 * the `exact` AVM scheme on Algorand testnet, paying to `config.merchantAddress` in
 * USDC. `extra.feePayer` is the facilitator fee payer (also overwritten from the
 * facilitator's supported kind, so the two must agree). enrich/N price = N x unit.
 */
function buildRoutes(): RoutesConfig {
  const network = config.algorandTestnetCaip2 as Network;
  const sharedExtra = {
    feePayer: config.feePayerAddress,
    asset: config.usdcTestnetAsaId,
    decimals: 6
  };

  const routes: Record<string, { accepts: unknown }> = {
    'POST /api/search': {
      accepts: {
        scheme: 'exact',
        network,
        payTo: config.merchantAddress,
        price: usd(config.searchPriceUsd),
        extra: sharedExtra
      }
    }
  };

  for (let n = 1; n <= 4; n++) {
    routes[`POST /api/enrich/${n}`] = {
      accepts: {
        scheme: 'exact',
        network,
        payTo: config.merchantAddress,
        price: usd(config.enrichUnitPriceUsd * n),
        extra: sharedExtra
      }
    };
  }

  return routes as RoutesConfig;
}

export interface CreateAppDeps {
  /**
   * Facilitator client used by the resource server. Defaults to a real
   * HTTP client against `config.facilitatorUrl`. Tests inject a mock so the
   * suite runs fully offline (constructing the middleware eagerly calls
   * `getSupported()`, which is network I/O for the real client).
   */
  facilitatorClient?: FacilitatorClient;
  /**
   * Flight-data provider. Defaults to `resolveProvider()` (Duffel when a token
   * is configured, else the mock generator). Tests inject a provider to stay
   * hermetic and to exercise the Duffel path with a stubbed fetch.
   */
  provider?: FlightProvider;
}

export function createApp(deps: CreateAppDeps = {}): Express {
  const facilitatorClient =
    deps.facilitatorClient ?? new HTTPFacilitatorClient({ url: config.facilitatorUrl });
  const provider = deps.provider ?? resolveProvider();

  const resourceServer = new x402ResourceServer(facilitatorClient).register(
    config.algorandTestnetCaip2 as Network,
    new ExactAvmScheme()
  );

  const httpServer = new x402HTTPResourceServer(resourceServer, buildRoutes());

  // Defense-in-depth replay binding. Per-app in-memory set so each createApp()
  // instance (e.g. each test) is isolated. NOT persisted across restarts — fine
  // for the demo; the facilitator remains the authoritative double-spend guard.
  const seenTxids = new Set<string>();

  const replayHook: ProtectedRequestHook = async (ctx) => {
    // The middleware pre-extracts the request payment header onto the context
    // (lowercased `payment-signature`, falling back to `x-payment`).
    const header = ctx.paymentHeader;
    if (!header) {
      // No payment supplied -> let the normal 402 flow run.
      return undefined;
    }

    let txid: string;
    try {
      const decoded = JSON.parse(Buffer.from(header, 'base64').toString('utf8'));
      const payload = decoded?.payload;
      const group: unknown = payload?.paymentGroup;
      const index: unknown = payload?.paymentIndex;
      if (!Array.isArray(group) || typeof index !== 'number') {
        return undefined;
      }
      const signedB64 = group[index];
      if (typeof signedB64 !== 'string') {
        return undefined;
      }
      const signed = decodeSignedTransaction(Buffer.from(signedB64, 'base64'));
      txid = signed.txn.txID();
    } catch {
      // Any decode failure: do NOT pollute the store. Let verify reject garbage.
      return undefined;
    }

    if (seenTxids.has(txid)) {
      return { abort: true, reason: 'payment already used' };
    }
    seenTxids.add(txid);
    return undefined;
  };

  httpServer.onProtectedRequest(replayHook);

  const app = express();

  app.use(cors({ origin: config.clientOrigin }));
  app.use(express.json());

  // ═══ DEMO POINT 1 — a route becomes "payment required" (see DEMO_WALKTHROUGH.md §3) ═══
  // Gating is declarative middleware, not code in the handler. An unpaid request
  // to a route in buildRoutes() gets a 402 + the machine-readable price (in the
  // PAYMENT-REQUIRED response header) HERE, and never reaches the handler below.
  //
  // Payment gating runs before the route handlers. Unpaid gated routes get a
  // 402 here; paid (or replay-aborted) requests fall through to the handlers
  // (or get a 403 from the replay hook).
  app.use(paymentMiddlewareFromHTTPServer(httpServer));

  app.post('/api/search', makeSearchHandler(provider));

  // Static, payment-gated enrich routes for n in {1,2,3,4}, mapped to the
  // matching fixed-batch handler.
  for (let n = 1; n <= 4; n++) {
    app.post(`/api/enrich/${n}`, makeEnrichHandler(provider, n));
  }

  // Ungated catch-all: enrich/{n} for n outside 1..4 matches no gated pattern,
  // so the middleware calls next() and lands here -> 404 WITHOUT payment.
  app.post('/api/enrich/:n', (req, res) => {
    const n = Number(req.params.n);
    if (!Number.isInteger(n) || n < 1 || n > 4) {
      res.status(404).json({ error: 'not found' });
      return;
    }
    // n in 1..4 is handled by the static routes above; reaching here is unexpected.
    makeEnrichHandler(provider, n)(req, res);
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
