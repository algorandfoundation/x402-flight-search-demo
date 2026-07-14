/**
 * CHARACTERIZATION of composeStructuredResponse — the post-loop builder that
 * turns recorded tool results into the UI-ready StructuredResponse.
 *
 * The full agent suite exercises compose only INDIRECTLY (through the mock-model
 * loop) and asserts structure, never the demo-facing `summary` sentence. This
 * file drives compose DIRECTLY with hand-built ComposeParams to pin its output
 * across all four control-flow branches — single-shot, multi-turn session,
 * unsupported-route short-circuit, and the no-search fallback — plus the lossy
 * stoppedReason mapping. A refactor that extracts the derivation helpers must
 * keep these strings + shapes byte-identical.
 */

import { describe, expect, it } from 'vitest';
import type {
  Flight,
  SearchConstraints,
  StructuredResponse
} from '@x402-flight-scaffold/shared';
import {
  composeStructuredResponse,
  type ComposeParams,
  type RecordedToolCall,
  type ComposeSessionView
} from '@x402-flight-scaffold/agent';

const SEARCH_TOOL = 'search_flights';
const ENRICH_TOOL = 'enrich_offers';

const CONSTRAINTS: SearchConstraints = {
  origin: 'DEN',
  destination: 'BOS',
  departureDate: '2026-07-12',
  tripType: 'one-way',
  maxStops: 2,
  priorities: ['price']
};

function mkFlight(over: Partial<Flight>): Flight {
  return {
    id: 'opt-0',
    airline: 'United',
    flightNumbers: ['UA1'],
    departureAirport: 'DEN',
    arrivalAirport: 'BOS',
    departureTime: '08:00',
    arrivalTime: '12:00',
    durationMinutes: 240,
    stops: 0,
    priceBand: 'low',
    enriched: false,
    price: null,
    carbon: null,
    score: 80,
    badges: [],
    explanation: '',
    ...over
  };
}

const candidate0 = mkFlight({ id: 'opt-0', airline: 'United', score: 80 });
const candidate1 = mkFlight({ id: 'opt-1', airline: 'JetBlue', score: 60 });
const enriched0 = mkFlight({
  id: 'opt-0',
  airline: 'JetBlue',
  enriched: true,
  price: { amount: '214.00', currency: 'USD' },
  carbon: { kgCo2e: 148, label: 'medium', estimated: true },
  score: 90
});

/** Base params shared by every scenario; spread + override per test. */
function baseParams(calls: RecordedToolCall[], over: Partial<ComposeParams> = {}): ComposeParams {
  return {
    calls,
    spentMicroUsdc: 30000n,
    budgetCapMicroUsdc: 100000n,
    currency: 'USDC-test',
    searchPriceMicroUsdc: 10000n,
    enrichUnitPriceMicroUsdc: 20000n,
    ...over
  };
}

const searchOk: RecordedToolCall = {
  tool: SEARCH_TOOL,
  input: CONSTRAINTS,
  result: {
    status: 'ok',
    paidMicroUsdc: '10000',
    data: { searchIntentId: 'i1', constraints: CONSTRAINTS, flights: [candidate0, candidate1] }
  }
};

const enrichOk: RecordedToolCall = {
  tool: ENRICH_TOOL,
  input: { offerIds: ['opt-0'] },
  result: {
    status: 'ok',
    paidMicroUsdc: '20000',
    data: {
      searchIntentId: 'i1',
      flights: [enriched0],
      recommendation: { flightId: 'opt-0', reason: 'Best overall.' }
    }
  }
};

describe('compose: single-shot', () => {
  it('happy path — enriched replaces its candidate, recommendation + summary', () => {
    const res = composeStructuredResponse(baseParams([searchOk, enrichOk]));
    expect(res.summary).toBe(
      'Found 2 options DEN→BOS; enriched 1 within your $0.1 allowance; recommending JetBlue because Best overall. Stopped: completed.'
    );
    expect(res.flights.map((f) => f.id)).toEqual(['opt-0', 'opt-1']);
    expect(res.flights.find((f) => f.id === 'opt-0')!.enriched).toBe(true);
    expect(res.recommendation).toEqual({ flightId: 'opt-0', reason: 'Best overall.' });
    expect(res.payment).toEqual({
      currency: 'USDC-test',
      cap: '$0.1',
      spent: '$0.03',
      calls: [
        { tool: SEARCH_TOOL, price: '$0.01' },
        { tool: ENRICH_TOOL, count: 1, price: '$0.02' }
      ],
      stoppedReason: 'completed'
    });
  });

  it('budget_reached on enrich — falls back to top candidate, budget summary', () => {
    const enrichBudget: RecordedToolCall = {
      tool: ENRICH_TOOL,
      input: { offerIds: ['opt-0'] },
      result: { status: 'budget_reached', reason: 'cap hit' }
    };
    const res = composeStructuredResponse(baseParams([searchOk, enrichBudget]));
    expect(res.summary).toBe(
      'Found 2 options DEN→BOS; enriched 0 within your $0.1 allowance; recommending United because Top-scored candidate United (opt-0); no offers were enriched, so this is based on the un-priced ranking. Stopped: budget reached (cap hit).'
    );
    expect(res.recommendation.flightId).toBe('opt-0');
    expect(res.payment.stoppedReason).toBe('budget_reached');
    expect(res.payment.calls).toEqual([{ tool: SEARCH_TOOL, price: '$0.01' }]);
  });

  it('payment_failed on enrich — maps to insufficient_funds (lossy), keeps reason text', () => {
    const enrichFail: RecordedToolCall = {
      tool: ENRICH_TOOL,
      input: { offerIds: ['opt-0'] },
      result: { status: 'payment_failed', reason: 'settle failed' }
    };
    const res = composeStructuredResponse(baseParams([searchOk, enrichFail]));
    expect(res.payment.stoppedReason).toBe('insufficient_funds');
    expect(res.summary).toContain('Stopped early (settle failed).');
  });
});

describe('compose: multi-turn session', () => {
  it('derives display from session state and re-ranks the enriched subset', () => {
    const session: ComposeSessionView = {
      currentCandidates: [candidate0, candidate1],
      enrichedById: new Map<string, Flight>([['opt-0', enriched0]]),
      searchConstraints: CONSTRAINTS,
      ledgerCalls: [searchOk, enrichOk]
    };
    const res = composeStructuredResponse(baseParams([searchOk, enrichOk], { session }));
    expect(res.flights.map((f) => f.id)).toEqual(['opt-0', 'opt-1']);
    expect(res.flights.find((f) => f.id === 'opt-0')!.enriched).toBe(true);
    expect(res.recommendation.flightId).toBe('opt-0');
    // Ledger comes from the cumulative session, not this turn's calls.
    expect(res.payment.calls).toEqual([
      { tool: SEARCH_TOOL, price: '$0.01' },
      { tool: ENRICH_TOOL, count: 1, price: '$0.02' }
    ]);
    expect(res.payment.stoppedReason).toBe('completed');
    // Summary is recomputed (reason from pickRecommendation, not the enrich result).
    expect(res.summary.startsWith('Found 2 options DEN→BOS; enriched 1 within your $0.1 allowance; recommending JetBlue because ')).toBe(true);
    expect(res.summary.endsWith('Stopped: completed.')).toBe(true);
  });
});

describe('compose: unsupported route', () => {
  it('short-circuits to the not-supported message, no invented recommendation', () => {
    const unsupportedSearch: RecordedToolCall = {
      tool: SEARCH_TOOL,
      input: { ...CONSTRAINTS, destination: 'NRT' },
      result: {
        status: 'ok',
        paidMicroUsdc: '0',
        data: {
          searchIntentId: 'i1',
          constraints: { ...CONSTRAINTS, destination: 'NRT' },
          flights: [],
          unsupported: {
            codes: ['NRT'],
            supported: 'DEN, BOS',
            message: 'Route not supported: NRT. Supported airports: DEN, BOS.'
          }
        }
      }
    };
    const res = composeStructuredResponse(baseParams([unsupportedSearch]));
    expect(res.summary).toBe('Route not supported: NRT. Supported airports: DEN, BOS.');
    expect(res.flights).toEqual([]);
    expect(res.recommendation.flightId).toBe('none');
    expect(res.payment.stoppedReason).toBe('completed');
    expect(res.payment.calls).toEqual([]); // $0 guarded search filtered out
  });
});

describe('compose: no-search fallback', () => {
  it('uses the model text as the summary with placeholder constraints', () => {
    const res = composeStructuredResponse(
      baseParams([], { modelText: 'I can search flights between DEN, BOS, and a few others.' })
    );
    expect(res.summary).toBe('I can search flights between DEN, BOS, and a few others.');
    expect(res.constraints.origin).toBe('—');
    expect(res.flights).toEqual([]);
    expect(res.recommendation.flightId).toBe('none');
  });

  it('uses the retry hint when the model said nothing', () => {
    const res = composeStructuredResponse(baseParams([]));
    expect(res.summary).toBe(
      'I couldn\'t complete a flight search for that request. Please try again with ' +
        'a clear origin, destination, and date (e.g. "Toronto to Dublin on the 6th, cheapest").'
    );
  });
});

// Silence unused-type warnings if the import set shifts during refactor.
export type _Pin = StructuredResponse;
