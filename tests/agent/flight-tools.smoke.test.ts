/**
 * Smoke test for the buyer-side paid flight tools (T4.1).
 *
 * Proves the OFFLINE in-process round-trip end to end:
 *   start server (mock facilitator) → build tools with the mock signer + the
 *   offline AlgorandClient → searchFlights(DEN→BOS) → status:'ok', flights
 *   non-empty, settled spend === $0.01 (10000 micro-USDC).
 *
 * A fresh tools instance + a fresh server are built per test (no state bleed),
 * and the server is closed in afterEach.
 */

import { afterEach, describe, expect, it } from 'vitest';
import type { SearchConstraints } from '@x402-flight-scaffold/shared';
import { createFlightTools } from '@x402-flight-scaffold/agent';
import {
  makeMockClientSigner,
  makeOfflineAlgorandClient,
  startServer,
  type RunningServer
} from './x402-client-helpers.js';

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
  preferredDepartureWindow: 'early_morning',
  maxStops: 1,
  priorities: ['price', 'departure_time']
};

describe('flight-tools smoke (offline round-trip)', () => {
  it('searchFlights pays $0.01 and returns flights', async () => {
    running = await startServer();
    const tools = createFlightTools({
      baseUrl: running.baseUrl,
      signer: makeMockClientSigner(),
      algorandClient: makeOfflineAlgorandClient(),
      // Generous cap so the gate never trips on a single $0.01 search.
      budgetCapMicroUsdc: 1_000_000n
    });

    const result = await tools.searchFlights(DEN_BOS);

    expect(result.status).toBe('ok');
    if (result.status !== 'ok') {
      throw new Error(`expected ok, got ${result.status}: ${JSON.stringify(result)}`);
    }

    const data = result.data as { flights?: unknown[] };
    expect(Array.isArray(data.flights)).toBe(true);
    expect((data.flights ?? []).length).toBeGreaterThan(0);

    // Settled spend = one search at $0.01 = 10000 micro-USDC, as a STRING.
    expect(result.paidMicroUsdc).toBe('10000');
    expect(tools.getSpentMicroUsdc()).toBe(10_000n);

    // Regression guard: the result is fed back into the model request as JSON, so
    // it MUST be JSON-serializable (a bigint here throws against a real provider).
    expect(() => JSON.stringify(result)).not.toThrow();
  });
});
