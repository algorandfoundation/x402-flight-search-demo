import { describe, expect, it } from 'vitest';
import request from 'supertest';
import type { Response } from 'supertest';
import { createApp } from '@x402-flight-scaffold/server';
import {
  buildPaymentHeader,
  makeMockFacilitator,
  ROUTE_PRICES_USD,
  FEE_PAYER_ADDRESS,
  PAY_TO_ADDRESS,
  NETWORK,
  X402_VERSION
} from './x402-helpers.js';
import { usdToMicro } from '@x402-flight-scaffold/shared';
import type { Flight } from '@x402-flight-scaffold/shared';

/**
 * Adversarial suite for the x402 PAYMENT LAYER of the flight-search resource
 * server. Companion to `routes.test.ts` (which proves handler behavior); this
 * file proves the *gating* + *replay binding* and runs FULLY OFFLINE via the
 * injected mock facilitator.
 *
 * KEY SHAPE (discovered by exploratory run, differs from the task packet):
 * the 402 payment requirements are NOT in the response BODY (the body is `{}`).
 * They are advertised in the base64(JSON) `payment-required` RESPONSE HEADER:
 *   { x402Version, error, resource, accepts: [ { scheme, network, amount,
 *     asset, payTo, maxTimeoutSeconds, extra:{ feePayer, asset, decimals } } ] }
 * The replay-abort REASON, by contrast, IS in the body (`{ error: '...' }`).
 *
 * `amount` is in micro-units (USDC has 6 decimals): $0.01 -> "10000".
 */

const VALID_SEARCH_BODY = {
  searchIntentId: 'intent_test',
  constraints: {
    origin: 'DEN',
    destination: 'BOS',
    departureDate: '2026-07-12',
    tripType: 'one-way',
    maxStops: 2,
    priorities: ['carbon', 'price', 'departure_time']
  }
};

/** Decode the base64(JSON) `payment-required` header the middleware emits. */
function paymentRequirements(res: Response): {
  x402Version: number;
  accepts: Array<{
    scheme: string;
    network: string;
    amount: string;
    asset: string;
    payTo: string;
    maxTimeoutSeconds: number;
    extra: { feePayer: string; asset: string; decimals: number };
  }>;
} {
  const header = res.headers['payment-required'];
  if (typeof header !== 'string') {
    throw new Error('no payment-required header on response');
  }
  return JSON.parse(Buffer.from(header, 'base64').toString('utf8'));
}

/** Expected on-wire micro-unit `amount` string for a route ($price * 10^6). */
function expectedAmount(route: string): string {
  return Math.round(ROUTE_PRICES_USD[route] * 1e6).toString();
}

/** Assert the advertised requirements bind to the server config for `route`. */
function assertRequirements(res: Response, route: string): void {
  const reqs = paymentRequirements(res);
  expect(reqs.x402Version).toBe(X402_VERSION);
  expect(Array.isArray(reqs.accepts)).toBe(true);

  const accept = reqs.accepts[0];
  expect(accept).toBeDefined();
  expect(accept.scheme).toBe('exact');
  expect(accept.network).toBe(NETWORK);
  expect(accept.payTo).toBe(PAY_TO_ADDRESS);
  expect(accept.asset).toBe('10458941');
  expect(accept.maxTimeoutSeconds).toBe(300);
  expect(accept.amount).toBe(expectedAmount(route));
  expect(accept.extra.feePayer).toBe(FEE_PAYER_ADDRESS);
  expect(accept.extra.asset).toBe('10458941');
  expect(accept.extra.decimals).toBe(6);
}

describe('x402 gating: no payment -> 402 with requirements (header)', () => {
  // Shared app: these are independent read-only 402 probes (no payment header
  // ever sent), so they cannot trip the per-app replay store.
  const app = createApp({ facilitatorClient: makeMockFacilitator() });

  it('POST /api/search with no PAYMENT-SIGNATURE -> 402 advertising $0.01 (10000)', async () => {
    const res = await request(app).post('/api/search').send(VALID_SEARCH_BODY);
    expect(res.status).toBe(402);
    assertRequirements(res, '/api/search');
    // Body carries no requirements; they live in the header.
    expect(res.body).toEqual({});
  });

  it('POST /api/enrich/1 with no payment -> 402 advertising $0.02 (20000)', async () => {
    const res = await request(app)
      .post('/api/enrich/1')
      .send({ searchIntentId: 'intent_test', offerIds: ['a'] });
    expect(res.status).toBe(402);
    assertRequirements(res, '/api/enrich/1');
  });

  it('POST /api/enrich/4 with no payment -> 402 advertising $0.08 (80000)', async () => {
    const res = await request(app)
      .post('/api/enrich/4')
      .send({ searchIntentId: 'intent_test', offerIds: ['a', 'b', 'c', 'd'] });
    expect(res.status).toBe(402);
    assertRequirements(res, '/api/enrich/4');
  });

  it('price scales by enrich count: distinct absolute amounts across routes', async () => {
    const r1 = await request(app)
      .post('/api/enrich/1')
      .send({ searchIntentId: 'intent_test', offerIds: ['a'] });
    const r4 = await request(app)
      .post('/api/enrich/4')
      .send({ searchIntentId: 'intent_test', offerIds: ['a', 'b', 'c', 'd'] });

    const a1 = paymentRequirements(r1).accepts[0].amount;
    const a4 = paymentRequirements(r4).accepts[0].amount;

    expect(a1).toBe('20000');
    expect(a4).toBe('80000');
    expect(a1).not.toBe(a4); // proves the price is not flat across enrich routes
    expect(Number(a4)).toBe(Number(a1) * 4); // $0.02 unit * N
  });
});

describe('x402 gating: valid payment -> 200 unlocks the handler', () => {
  // Each request below uses a fresh, distinct-txid header by default, so the
  // replay store never trips between these independent calls.
  const app = createApp({ facilitatorClient: makeMockFacilitator() });

  it('valid PAYMENT-SIGNATURE on /api/search -> 200 with flights array', async () => {
    const res = await request(app)
      .post('/api/search')
      .set('PAYMENT-SIGNATURE', await buildPaymentHeader({ route: '/api/search' }))
      .send(VALID_SEARCH_BODY);

    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.flights)).toBe(true);
    expect(res.body.flights.length).toBeGreaterThanOrEqual(1);
  });

  it('valid PAYMENT-SIGNATURE on /api/enrich/2 -> 200 with 2 enriched flights + recommendation', async () => {
    // Get real offer ids from a paid search first.
    const search = await request(app)
      .post('/api/search')
      .set('PAYMENT-SIGNATURE', await buildPaymentHeader({ route: '/api/search' }))
      .send(VALID_SEARCH_BODY);
    expect(search.status).toBe(200);
    const offerIds = search.body.flights.slice(0, 2).map((f: { id: string }) => f.id);

    const res = await request(app)
      .post('/api/enrich/2')
      .set('PAYMENT-SIGNATURE', await buildPaymentHeader({ route: '/api/enrich/2' }))
      .send({ searchIntentId: 'intent_test', offerIds });

    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.flights)).toBe(true);
    expect(res.body.flights.length).toBe(2);
    expect(res.body.recommendation).toBeDefined();
  });

  it('enrich ranks by the FORWARDED priorities (carbon-first vs price-first pick the right flight)', async () => {
    // Paid search for real candidate ids.
    const search = await request(app)
      .post('/api/search')
      .set('PAYMENT-SIGNATURE', await buildPaymentHeader({ route: '/api/search', unique: 'prio-search' }))
      .send(VALID_SEARCH_BODY);
    expect(search.status).toBe(200);
    const offerIds = (search.body.flights as Flight[]).slice(0, 4).map((f) => f.id);
    expect(offerIds.length).toBe(4);

    // Expected winner under a single priority: the min on that metric, with the
    // SAME tiebreak pickRecommendation uses (all enriched → lexicographically
    // smallest id).
    const expectWinner = (flights: Flight[], metric: (f: Flight) => number): string => {
      const best = Math.min(...flights.map(metric));
      return flights
        .filter((f) => metric(f) === best)
        .map((f) => f.id)
        .sort()[0];
    };

    const enrichWith = async (
      priorities: string[],
      unique: string
    ): Promise<{ flights: Flight[]; recommendation: { flightId: string } }> => {
      const res = await request(app)
        .post('/api/enrich/4')
        .set('PAYMENT-SIGNATURE', await buildPaymentHeader({ route: '/api/enrich/4', unique }))
        .send({
          searchIntentId: 'intent_test',
          offerIds,
          constraints: { ...VALID_SEARCH_BODY.constraints, priorities }
        });
      expect(res.status).toBe(200);
      return res.body as { flights: Flight[]; recommendation: { flightId: string } };
    };

    const carbon = await enrichWith(['carbon'], 'prio-carbon');
    expect(carbon.recommendation.flightId).toBe(
      expectWinner(carbon.flights, (f) => f.carbon!.kgCo2e)
    );

    const price = await enrichWith(['price'], 'prio-price');
    expect(price.recommendation.flightId).toBe(
      expectWinner(price.flights, (f) => Number(usdToMicro(f.price!.amount)))
    );
  });
});

describe('x402 replay binding: txid-keyed, not blanket-blocking', () => {
  // Dedicated app instance so the per-app `seenTxids` store is owned entirely
  // by this block and cannot be perturbed by other tests.
  const app = createApp({ facilitatorClient: makeMockFacilitator() });

  it('same header reused verbatim -> 403; a fresh distinct header still -> 200', async () => {
    // Build ONE header and capture the exact string so the second send is a
    // byte-for-byte replay (same signed axfer -> same txid).
    const headerA = await buildPaymentHeader({ route: '/api/search', unique: 'replay-A' });

    const first = await request(app)
      .post('/api/search')
      .set('PAYMENT-SIGNATURE', headerA)
      .send(VALID_SEARCH_BODY);
    expect(first.status).toBe(200);

    const replay = await request(app)
      .post('/api/search')
      .set('PAYMENT-SIGNATURE', headerA) // SAME string -> replay
      .send(VALID_SEARCH_BODY);
    expect(replay.status).toBe(403);
    expect(replay.body.error).toBe('payment already used');

    // A DIFFERENT freshly-built header (distinct txid) still succeeds: proves
    // the guard is keyed on txid, not blanket-blocking the route after one use.
    const headerB = await buildPaymentHeader({ route: '/api/search', unique: 'replay-B' });
    const fresh = await request(app)
      .post('/api/search')
      .set('PAYMENT-SIGNATURE', headerB)
      .send(VALID_SEARCH_BODY);
    expect(fresh.status).toBe(200);
  });
});

describe('x402 catch-all: out-of-range enrich is ungated', () => {
  const app = createApp({ facilitatorClient: makeMockFacilitator() });

  it('POST /api/enrich/5 -> 404 WITHOUT payment and WITHOUT a payment-required header', async () => {
    const res = await request(app)
      .post('/api/enrich/5')
      .send({ searchIntentId: 'intent_test', offerIds: ['a', 'b', 'c', 'd', 'e'] });

    expect(res.status).toBe(404);
    // No gating happened: the middleware passed through to the ungated 404, so
    // there is no advertised payment requirement.
    expect(res.headers['payment-required']).toBeUndefined();
  });
});
