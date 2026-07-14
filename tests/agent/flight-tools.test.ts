/**
 * T4.A — adversarial suite for the buyer-side flight tools + hard budget gate.
 *
 * Proves, fully OFFLINE (mock signer + offline AlgorandClient + mock
 * facilitator; no algod / network / facilitator), that:
 *   - the HARD budget cap uses strict `>` (exactly-to-cap is allowed; the call
 *     that would push over the cap is refused with `budget_reached`, 0 spend);
 *   - settled-spend accounting is cumulative and only counts confirmed spend;
 *   - enrich routes by batch size to `/api/enrich/N` and price scales N x 20000;
 *   - the 1..4 batch-size guard rejects out-of-range BEFORE any spend;
 *   - settlement-phase failure surfaces as `payment_failed` WITHOUT throwing;
 *   - the per-call-max guard empties the policy → creation throws → caught as
 *     `payment_failed`;
 *   - tools NEVER reject — every path resolves to a ToolResult.
 *
 * Each test builds a FRESH tools instance (no spend bleed) and a fresh server;
 * the server is closed in afterEach. Prices are the hermetic defaults: search =
 * 10000 micro-USDC, enrich/N = N x 20000 micro-USDC.
 */

import { afterEach, describe, expect, it } from 'vitest';
import type { SearchConstraints } from '@x402-flight-scaffold/shared';
import { createFlightTools, type ToolResult } from '@x402-flight-scaffold/agent';
import {
  makeMockClientSigner,
  makeOfflineAlgorandClient,
  startServer,
  type RunningServer
} from './x402-client-helpers.js';
import { makeMockFacilitator, NETWORK } from '../server/x402-helpers.js';

let running: RunningServer | undefined;

afterEach(async () => {
  await running?.close();
  running = undefined;
});

const DEN_BOS: SearchConstraints = {
  origin: 'DEN',
  destination: 'BOS',
  departureDate: '2026-07-12',
  tripType: 'one-way',
  maxStops: 2,
  priorities: ['price']
};

const SEARCH_PRICE = 10_000n;
const ENRICH_UNIT_PRICE = 20_000n;

/** Common offline wiring for a fresh tools instance against the running server. */
function makeTools(
  budgetCapMicroUsdc: bigint,
  perCallMaxMicroUsdc?: bigint
): ReturnType<typeof createFlightTools> {
  if (!running) throw new Error('server not started');
  return createFlightTools({
    baseUrl: running.baseUrl,
    signer: makeMockClientSigner(),
    algorandClient: makeOfflineAlgorandClient(),
    budgetCapMicroUsdc,
    perCallMaxMicroUsdc
  });
}

/** Run a paid search; assert ok and return its flight ids in order. */
function offerIdsFrom(result: ToolResult): string[] {
  if (result.status !== 'ok') {
    throw new Error(`expected ok search, got ${result.status}: ${JSON.stringify(result)}`);
  }
  const flights = (result.data as { flights?: Array<{ id: string }> }).flights ?? [];
  expect(flights.length).toBeGreaterThan(0);
  return flights.map((f) => f.id);
}

describe('flight-tools adversarial (offline budget gate / routing / degradation)', () => {
  it('aborts at the cap and records only settled spend', async () => {
    // cap = 25000: one search (10000) fits; a following enrich/1 (20000) would
    // push the total to 30000 > 25000, so it must be refused with no spend.
    running = await startServer();
    const tools = makeTools(25_000n);

    const search = await tools.searchFlights(DEN_BOS);
    expect(search.status).toBe('ok');
    if (search.status !== 'ok') throw new Error('search should be ok');
    expect(search.paidMicroUsdc).toBe(SEARCH_PRICE.toString());

    const ids = offerIdsFrom(search);
    const enrich = await tools.enrichOffers([ids[0]]);
    expect(enrich.status).toBe('budget_reached');

    // The refused enrich added nothing; only the search settled.
    expect(tools.getSpentMicroUsdc()).toBe(SEARCH_PRICE);
  });

  it('allows spending EXACTLY to the cap but not one micro-USDC over', async () => {
    // cap == search price: the first search spends exactly to the cap (allowed);
    // a second search (10000 + 10000 > 10000) is refused.
    running = await startServer();
    const tools = makeTools(SEARCH_PRICE);

    const first = await tools.searchFlights(DEN_BOS);
    expect(first.status).toBe('ok');
    if (first.status !== 'ok') throw new Error('first search should be ok');
    expect(first.paidMicroUsdc).toBe(SEARCH_PRICE.toString());
    expect(tools.getSpentMicroUsdc()).toBe(SEARCH_PRICE);

    const second = await tools.searchFlights(DEN_BOS);
    expect(second.status).toBe('budget_reached');
    expect(tools.getSpentMicroUsdc()).toBe(SEARCH_PRICE);

    // cap one micro-USDC below the search price: refused immediately, no spend.
    const tightTools = makeTools(SEARCH_PRICE - 1n);
    const tight = await tightTools.searchFlights(DEN_BOS);
    expect(tight.status).toBe('budget_reached');
    expect(tightTools.getSpentMicroUsdc()).toBe(0n);
  });

  it('routes enrich by batch size and scales price N x 20000', async () => {
    // Generous cap: search 10000 + enrich/1 20000 + enrich/2 40000 = 70000.
    running = await startServer();
    const tools = makeTools(1_000_000n);

    const search = await tools.searchFlights(DEN_BOS);
    const ids = offerIdsFrom(search);
    expect(ids.length).toBeGreaterThanOrEqual(3);

    const one = await tools.enrichOffers([ids[0]]);
    expect(one.status).toBe('ok');
    if (one.status !== 'ok') throw new Error('enrich/1 should be ok');
    expect(one.paidMicroUsdc).toBe(ENRICH_UNIT_PRICE.toString()); // 1 x 20000
    expect(tools.getSpentMicroUsdc()).toBe(SEARCH_PRICE + ENRICH_UNIT_PRICE);

    const two = await tools.enrichOffers([ids[1], ids[2]]);
    expect(two.status).toBe('ok');
    if (two.status !== 'ok') throw new Error('enrich/2 should be ok');
    expect(two.paidMicroUsdc).toBe((2n * ENRICH_UNIT_PRICE).toString()); // 2 x 20000 = 40000

    expect(tools.getSpentMicroUsdc()).toBe(SEARCH_PRICE + 3n * ENRICH_UNIT_PRICE); // 70000
  });

  it('rejects out-of-range enrich batch sizes before any spend', async () => {
    running = await startServer();
    const tools = makeTools(1_000_000n);

    // 5 ids — over the 1..4 cap. Format-valid ids, but the guard fires first.
    const fiveIds = [0, 1, 2, 3, 4].map((i) => `opt_DEN-BOS-20260712-${i}`);
    const tooMany = await tools.enrichOffers(fiveIds);
    expect(tooMany.status).toBe('payment_failed');
    if (tooMany.status === 'payment_failed') {
      expect(tooMany.reason).toMatch(/1\.\.4/);
    }
    expect(tools.getSpentMicroUsdc()).toBe(0n);

    // 0 ids — under the cap. Same guard.
    const none = await tools.enrichOffers([]);
    expect(none.status).toBe('payment_failed');
    if (none.status === 'payment_failed') {
      expect(none.reason).toMatch(/1\.\.4/);
    }
    expect(tools.getSpentMicroUsdc()).toBe(0n);
  });

  it('degrades gracefully when settlement FAILS (regime 2, no throw)', async () => {
    // Settle-fail facilitator: verify still passes, but settle reports failure.
    // wrapFetchWithPayment does NOT throw here — it returns a non-2xx Response,
    // surfaced as payment_failed. No settled spend is recorded.
    const base = makeMockFacilitator();
    const settleFailFacilitator: typeof base = {
      ...base,
      async settle() {
        // SettleResponse failure variant: success:false (the code keys only off
        // `settleResponse?.success === true`). transaction/network are required
        // by the type; errorReason/errorMessage carry the failure detail.
        return {
          success: false,
          errorReason: 'mock_settle_failure',
          errorMessage: 'mock settle failure',
          transaction: '',
          network: NETWORK
        };
      }
    };
    running = await startServer(settleFailFacilitator);
    const tools = makeTools(1_000_000n);

    const result = await tools.searchFlights(DEN_BOS);
    expect(result.status).toBe('payment_failed');
    expect(tools.getSpentMicroUsdc()).toBe(0n);
  });

  it('degrades gracefully when the per-call max guard empties the policy (regime 1 throw)', async () => {
    // perCallMax 5000 < search price 10000: the policy filters the only
    // requirement out → payload creation throws → caught as payment_failed.
    running = await startServer();
    const tools = makeTools(1_000_000n, 5_000n);

    const result = await tools.searchFlights(DEN_BOS);
    expect(result.status).toBe('payment_failed');
    expect(tools.getSpentMicroUsdc()).toBe(0n);
  });

  it('never rejects — failing calls resolve to a ToolResult', async () => {
    running = await startServer();
    // Tight cap so search is refused; per-call max also set so any path that
    // got past the cap would still be a creation-phase failure.
    const tools = makeTools(0n, 5_000n);

    const search = await tools.searchFlights(DEN_BOS);
    expect(['budget_reached', 'payment_failed']).toContain(search.status);

    const enrich = await tools.enrichOffers(['opt_DEN-BOS-20260712-0']);
    expect(['budget_reached', 'payment_failed']).toContain(enrich.status);

    // The bad-input guard path also resolves (never rejects).
    const badInput = await tools.enrichOffers([]);
    expect(badInput.status).toBe('payment_failed');
  });
});

describe('flight-tools: unsupported-route guard (pre-payment, offline)', () => {
  // No server: the guard must short-circuit BEFORE any network/payment.
  function offlineTools() {
    return createFlightTools({
      baseUrl: 'http://127.0.0.1:1', // unreachable — must never be called
      signer: makeMockClientSigner(),
      algorandClient: makeOfflineAlgorandClient(),
      budgetCapMicroUsdc: 1_000_000n
    });
  }

  it('returns a terminal ok result with 0 spend and an unsupported marker', async () => {
    const tools = offlineTools();
    const res = await tools.searchFlights({
      origin: 'DEN',
      destination: 'HND', // Tokyo — off-network
      departureDate: '2026-07-12',
      tripType: 'one-way',
      maxStops: 1,
      priorities: ['price']
    });

    expect(res.status).toBe('ok');
    if (res.status !== 'ok') throw new Error('expected ok');
    expect(res.paidMicroUsdc).toBe('0');
    expect(tools.getSpentMicroUsdc()).toBe(0n);

    const data = res.data as {
      flights: unknown[];
      unsupported?: { codes: string[]; message: string };
    };
    expect(data.flights).toEqual([]);
    expect(data.unsupported?.codes).toContain('HND');
    expect(data.unsupported?.message).toMatch(/not supported/i);
  });

  it('passes a fully-supported route through to the (real) paid path', async () => {
    // Supported route reaches paidPost → the unreachable baseUrl makes the fetch
    // fail, surfacing as payment_failed (NOT the ok guard sentinel). Proves the
    // guard does not intercept supported routes.
    const tools = offlineTools();
    const res = await tools.searchFlights({
      origin: 'YYZ',
      destination: 'DUB',
      departureDate: '2026-07-12',
      tripType: 'one-way',
      maxStops: 1,
      priorities: ['price']
    });
    expect(res.status).toBe('payment_failed');
  });

  it('accepts a metro alias (TOR→YYZ) instead of rejecting the city', async () => {
    // Toronto IS supported as YYZ; the model often sends the metro code TOR.
    // The guard must normalize and let it through (payment_failed = reached the
    // paid path), NOT return the unsupported sentinel.
    const tools = offlineTools();
    const res = await tools.searchFlights({
      origin: 'TOR',
      destination: 'DUB',
      departureDate: '2026-07-12',
      tripType: 'one-way',
      maxStops: 1,
      priorities: ['price_desc']
    });
    expect(res.status).toBe('payment_failed'); // not the unsupported ok-sentinel
  });
});
