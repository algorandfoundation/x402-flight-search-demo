import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '@x402-flight-scaffold/server';
import { DuffelProvider } from '../../packages/server/src/providers/duffel/index.js';
import type { DuffelOffer } from '../../packages/server/src/providers/duffel/types.js';
import { buildPaymentHeader, makeMockFacilitator } from './x402-helpers.js';

/**
 * Hermetic end-to-end test of the LIVE Duffel path: a real DuffelProvider whose
 * HTTP layer is a stubbed `fetch` returning the captured fixture, injected into
 * createApp through the x402 payment middleware. Exercises the full round-trip —
 * paid /search -> cheap projection -> cached -> paid /enrich -> enriched — plus
 * the new failure modes (cache miss -> 409, upstream failure -> 502). No network.
 */

const offers = JSON.parse(
  readFileSync(fileURLToPath(new URL('../fixtures/duffel-search-den-bos.json', import.meta.url)), 'utf8')
) as DuffelOffer[];

/**
 * A fetch that returns the fixture offers with a 201 (offer_requests). The
 * fixture's captured `expires_at` is in the past, which the cache would (rightly)
 * treat as already-expired — so we refresh it to a future time to mimic the live
 * offers a real Duffel call returns.
 */
const okFetch = (async () => {
  const future = new Date(Date.now() + 3_600_000).toISOString();
  const fresh = offers.map((o) => ({ ...o, expires_at: future }));
  return new Response(JSON.stringify({ data: { offers: fresh } }), {
    status: 201,
    headers: { 'content-type': 'application/json', 'ratelimit-limit': '30', 'ratelimit-remaining': '29' }
  });
}) as unknown as typeof fetch;

/** A fetch that simulates a Duffel 5xx upstream failure. */
const failFetch = (async () =>
  new Response(JSON.stringify({ errors: [{ message: 'boom' }] }), { status: 500 })) as unknown as typeof fetch;

function appWith(fetchImpl: typeof fetch) {
  return createApp({
    facilitatorClient: makeMockFacilitator(),
    provider: new DuffelProvider({ token: 'duffel_test_stub', fetchImpl })
  });
}

const VALID_SEARCH_BODY = {
  searchIntentId: 'intent_duffel',
  constraints: {
    origin: 'DEN',
    destination: 'BOS',
    departureDate: '2026-07-30',
    tripType: 'one-way',
    maxStops: 2,
    priorities: ['price']
  }
};

const pay = (route: string): Promise<string> => buildPaymentHeader({ route });

describe('Duffel path via HTTP (stubbed fetch)', () => {
  const app = appWith(okFetch);
  let offerIds: string[] = [];

  beforeAll(async () => {
    const res = await request(app)
      .post('/api/search')
      .set('PAYMENT-SIGNATURE', await pay('/api/search'))
      .send(VALID_SEARCH_BODY);
    if (res.status === 200) offerIds = res.body.flights.slice(0, 2).map((f: { id: string }) => f.id);
  });

  it('search returns the cheap projection of real Duffel offers', async () => {
    const res = await request(app)
      .post('/api/search')
      .set('PAYMENT-SIGNATURE', await pay('/api/search'))
      .send(VALID_SEARCH_BODY);

    expect(res.status).toBe(200);
    expect(res.body.flights.length).toBeGreaterThanOrEqual(1);
    expect(res.body.flights.length).toBeLessThanOrEqual(6); // capped
    for (const f of res.body.flights) {
      expect(f.id).toMatch(/^off_/); // Duffel native ids (not mock's opt_)
      expect(f.enriched).toBe(false);
      expect(f.price).toBeNull();
      expect(f.carbon).toBeNull();
    }
    // codeshares deduped: no two candidates share a departure+arrival time
    const sigs = res.body.flights.map((f: { departureTime: string; arrivalTime: string }) => `${f.departureTime}-${f.arrivalTime}`);
    expect(new Set(sigs).size).toBe(sigs.length);
  });

  it('enrich returns offers with real price + carbon (even with a DIFFERENT searchIntentId)', async () => {
    expect(offerIds.length).toBe(2);
    // The agent generates a fresh searchIntentId per tool call, so enrich's id
    // never matches search's. Enrich must still resolve via the offer id alone.
    const res = await request(app)
      .post('/api/enrich/2')
      .set('PAYMENT-SIGNATURE', await pay('/api/enrich/2'))
      .send({ searchIntentId: 'intent_DIFFERENT_from_search', offerIds });

    expect(res.status).toBe(200);
    expect(res.body.flights).toHaveLength(2);
    for (const f of res.body.flights) {
      expect(f.enriched).toBe(true);
      expect(f.price).not.toBeNull();
      expect(typeof f.price.amount).toBe('string');
      expect(f.carbon).not.toBeNull();
      expect(f.carbon.estimated).toBe(true);
    }
    expect(res.body.recommendation).toBeDefined();
  });

  it('enrich on unknown offers returns 409 (offers expired / re-search)', async () => {
    const fresh = appWith(okFetch); // no prior search -> empty cache
    const res = await request(fresh)
      .post('/api/enrich/1')
      .set('PAYMENT-SIGNATURE', await pay('/api/enrich/1'))
      .send({ searchIntentId: 'never_searched', offerIds: ['off_bogus'] });
    expect(res.status).toBe(409);
  });

  it('search returns 502 when Duffel fails upstream', async () => {
    const bad = appWith(failFetch);
    const res = await request(bad)
      .post('/api/search')
      .set('PAYMENT-SIGNATURE', await pay('/api/search'))
      .send(VALID_SEARCH_BODY);
    expect(res.status).toBe(502);
  });
});
