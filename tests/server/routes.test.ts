import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '@x402-flight-scaffold/server';
import { buildPaymentHeader, makeMockFacilitator } from './x402-helpers.js';

/**
 * Integration tests for the x402-GATED resource routes of the flight-search
 * demo.
 *
 * Routes under test:
 *   POST /api/search           -> deterministic, un-enriched flight options
 *   POST /api/enrich/{N}        -> enrich exactly N offers (N in 1..4)
 *
 * Payment is now REQUIRED to reach a handler, so the app is built with an
 * offline mock facilitator and every request that must reach a handler carries
 * a valid `PAYMENT-SIGNATURE` header (each header has a distinct txid by
 * default, so the replay guard never trips between independent calls).
 *
 * Input-validation 400s (bad/empty body) and the enrich count-mismatch 400
 * occur AFTER payment is supplied — payment gates the route by design — so
 * those cases send a valid payment header THEN assert 400. enrich/5 stays a 404
 * WITHOUT payment (it matches no gated route).
 */

const app = createApp({ facilitatorClient: makeMockFacilitator() });

// A valid search body per the contract. Note: NO `message` field (the contract
// for this route uses `{ searchIntentId, constraints }` only).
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

/** Fresh, valid payment header for a route (distinct txid each call). */
function pay(route: string): Promise<string> {
  return buildPaymentHeader({ route });
}

describe('POST /api/search (x402-gated)', () => {
  it('requires payment: returns 402 when no PAYMENT-SIGNATURE header is sent', async () => {
    const res = await request(app).post('/api/search').send(VALID_SEARCH_BODY);
    expect(res.status).toBe(402);
  });

  it('returns 200 with searchIntentId, constraints and a non-empty flights array', async () => {
    const res = await request(app)
      .post('/api/search')
      .set('PAYMENT-SIGNATURE', await pay('/api/search'))
      .send(VALID_SEARCH_BODY);

    expect(res.status).toBe(200);
    expect(res.body.searchIntentId).toBe('intent_test');
    expect(res.body.constraints).toBeDefined();
    expect(Array.isArray(res.body.flights)).toBe(true);
    expect(res.body.flights.length).toBeGreaterThanOrEqual(1);
  });

  it('returns un-enriched flights: enriched=false, price=null, carbon=null, id matches /^opt_/', async () => {
    const res = await request(app)
      .post('/api/search')
      .set('PAYMENT-SIGNATURE', await pay('/api/search'))
      .send(VALID_SEARCH_BODY);

    expect(res.status).toBe(200);
    for (const flight of res.body.flights) {
      expect(flight.enriched).toBe(false);
      expect(flight.price).toBeNull();
      expect(flight.carbon).toBeNull();
      expect(typeof flight.id).toBe('string');
      expect(flight.id).toMatch(/^opt_/);
    }
  });

  it('respects maxStops (no flight has stops > 2)', async () => {
    const res = await request(app)
      .post('/api/search')
      .set('PAYMENT-SIGNATURE', await pay('/api/search'))
      .send(VALID_SEARCH_BODY);

    expect(res.status).toBe(200);
    for (const flight of res.body.flights) {
      expect(flight.stops).toBeLessThanOrEqual(2);
    }
  });

  it('is deterministic: two identical POSTs return identical flights', async () => {
    const first = await request(app)
      .post('/api/search')
      .set('PAYMENT-SIGNATURE', await pay('/api/search'))
      .send(VALID_SEARCH_BODY);
    const second = await request(app)
      .post('/api/search')
      .set('PAYMENT-SIGNATURE', await pay('/api/search'))
      .send(VALID_SEARCH_BODY);

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(second.body.flights).toEqual(first.body.flights);
  });

  it('returns 400 for an empty body (after payment)', async () => {
    const res = await request(app)
      .post('/api/search')
      .set('PAYMENT-SIGNATURE', await pay('/api/search'))
      .send({});
    expect(res.status).toBe(400);
  });

  it('returns 400 when constraints.origin is missing (after payment)', async () => {
    const res = await request(app)
      .post('/api/search')
      .set('PAYMENT-SIGNATURE', await pay('/api/search'))
      .send({
        searchIntentId: 'intent_test',
        constraints: {
          // origin intentionally omitted
          destination: 'BOS',
          departureDate: '2026-07-12',
          tripType: 'one-way',
          maxStops: 2,
          priorities: ['carbon', 'price', 'departure_time']
        }
      });
    expect(res.status).toBe(400);
  });
});

describe('POST /api/enrich/{N} (x402-gated)', () => {
  let offerIds: string[] = [];

  // Get real offer ids from a prior (paid) /api/search so the enrich tests
  // exercise only the dimension under test (count / range / body validity).
  beforeAll(async () => {
    const res = await request(app)
      .post('/api/search')
      .set('PAYMENT-SIGNATURE', await pay('/api/search'))
      .send(VALID_SEARCH_BODY);
    if (res.status === 200 && Array.isArray(res.body.flights)) {
      offerIds = res.body.flights.slice(0, 2).map((f: { id: string }) => f.id);
    }
  });

  it('requires payment: enrich/2 returns 402 when no PAYMENT-SIGNATURE header is sent', async () => {
    const [id0, id1] = offerIds;
    const res = await request(app)
      .post('/api/enrich/2')
      .send({ searchIntentId: 'intent_test', offerIds: [id0, id1] });
    expect(res.status).toBe(402);
  });

  it('POST /api/enrich/2 with two real ids returns 200 with two enriched flights + recommendation', async () => {
    const [id0, id1] = offerIds;
    const res = await request(app)
      .post('/api/enrich/2')
      .set('PAYMENT-SIGNATURE', await pay('/api/enrich/2'))
      .send({ searchIntentId: 'intent_test', offerIds: [id0, id1] });

    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.flights)).toBe(true);
    expect(res.body.flights.length).toBe(2);

    for (const flight of res.body.flights) {
      expect(flight.enriched).toBe(true);
      expect(flight.price).not.toBeNull();
      expect(flight.carbon).not.toBeNull();
      expect(flight.carbon.estimated).toBe(true);
    }

    expect(res.body.recommendation).toBeDefined();
    expect(typeof res.body.recommendation.flightId).toBe('string');
    expect(typeof res.body.recommendation.reason).toBe('string');

    const returnedIds = res.body.flights.map((f: { id: string }) => f.id);
    expect(returnedIds).toContain(res.body.recommendation.flightId);
  });

  it('POST /api/enrich/3 with only 2 offerIds (count mismatch) returns 400 (after payment)', async () => {
    const [id0, id1] = offerIds;
    const res = await request(app)
      .post('/api/enrich/3')
      .set('PAYMENT-SIGNATURE', await pay('/api/enrich/3'))
      .send({ searchIntentId: 'intent_test', offerIds: [id0, id1] });
    expect(res.status).toBe(400);
  });

  it('POST /api/enrich/5 (out of 1..4 range) returns 404 WITHOUT payment', async () => {
    const [id0, id1] = offerIds;
    const res = await request(app)
      .post('/api/enrich/5')
      .send({ searchIntentId: 'intent_test', offerIds: [id0, id1] });
    expect(res.status).toBe(404);
  });

  it('POST /api/enrich/2 with invalid body (missing offerIds) returns 400 (after payment)', async () => {
    const res = await request(app)
      .post('/api/enrich/2')
      .set('PAYMENT-SIGNATURE', await pay('/api/enrich/2'))
      .send({ searchIntentId: 'intent_test' });
    expect(res.status).toBe(400);
  });
});
