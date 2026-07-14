import { describe, expect, it } from 'vitest';
import {
  agentReducer,
  initialState,
  conversationReducer,
  initialConversation
} from '@x402-flight-scaffold/client';
import type { AgentEvent, StructuredResponse } from '@x402-flight-scaffold/shared';

// A minimal step event with one paid tool result.
function step(stepNumber: number, tool: string, paidMicroUsdc: string, count?: number): AgentEvent {
  return {
    type: 'step',
    stepNumber,
    toolCalls: [tool],
    toolResults: [{ tool, status: 'ok', paidMicroUsdc, ...(count ? { count } : {}) }]
  };
}

// A tiny but schema-valid StructuredResponse for the `done` units.
const RESPONSE: StructuredResponse = {
  summary: 'A summary.',
  constraints: {
    origin: 'DEN',
    destination: 'BOS',
    departureDate: '2025-07-12',
    tripType: 'one-way',
    maxStops: 0,
    priorities: ['carbon']
  },
  recommendation: { flightId: 'f1', reason: 'because' },
  payment: {
    currency: 'USDC',
    cap: '$0.10',
    spent: '$0.05',
    calls: [{ tool: 'search_flights', price: '$0.01' }],
    stoppedReason: 'completed'
  },
  flights: [
    {
      id: 'f1',
      airline: 'JetBlue Airways',
      flightNumbers: ['B6 1'],
      departureAirport: 'DEN',
      arrivalAirport: 'BOS',
      departureTime: '11:16',
      arrivalTime: '15:35',
      durationMinutes: 259,
      stops: 0,
      priceBand: 'medium',
      enriched: true,
      price: { amount: '214', currency: 'USD' },
      carbon: { kgCo2e: 182, label: 'low', estimated: true },
      score: 98,
      badges: ['Nonstop'],
      explanation: 'because'
    }
  ]
};

describe('agentReducer — step', () => {
  it('appends a trace entry and accumulates atomic micro spend', () => {
    const s0 = initialState('find a flight');
    const s1 = agentReducer(s0, step(1, 'search_flights', '10000'));

    expect(s1.phase).toBe('running');
    expect(s1.trace.length).toBe(1);
    expect(s1.trace[0]?.stepNumber).toBe(1);
    expect(s1.trace[0]?.toolCalls).toEqual(['search_flights']);
    expect(s1.liveSpentMicro).toBe(10000n);
    // Formatted paid label is derived from the atomic micro.
    expect(s1.trace[0]?.paidLabel).toBe('$0.01');
  });

  it('accumulates across two steps (10000 + 40000 = 50000n)', () => {
    let s = initialState('find a flight');
    s = agentReducer(s, step(1, 'search_flights', '10000'));
    s = agentReducer(s, step(2, 'enrich_offers', '40000', 2));

    expect(s.trace.length).toBe(2);
    expect(s.liveSpentMicro).toBe(50000n);
    expect(s.response).toBeNull();
  });

  it('treats a step with no paid results as zero spend and no paidLabel', () => {
    const s0 = initialState('x');
    const s1 = agentReducer(s0, {
      type: 'step',
      stepNumber: 1,
      toolCalls: ['search_flights'],
      toolResults: [{ tool: 'search_flights', status: 'budget_reached' }]
    });
    expect(s1.liveSpentMicro).toBe(0n);
    expect(s1.trace[0]?.paidLabel).toBeUndefined();
  });
});

describe('agentReducer — done', () => {
  it('sets the response and leaves liveSpentMicro untouched (REPLACE, not add)', () => {
    let s = initialState('find a flight');
    s = agentReducer(s, step(1, 'search_flights', '10000'));
    s = agentReducer(s, step(2, 'enrich_offers', '40000', 2));
    expect(s.liveSpentMicro).toBe(50000n);

    const done = agentReducer(s, { type: 'done', response: RESPONSE });
    expect(done.phase).toBe('done');
    expect(done.response).toBe(RESPONSE);
    expect(done.error).toBeNull();
    // The accumulator is NOT mutated by done; the meter switches to payment.
    expect(done.liveSpentMicro).toBe(50000n);
  });
});

describe('agentReducer — error', () => {
  it("sets phase 'error' and the reason", () => {
    const s0 = initialState('find a flight');
    const s1 = agentReducer(s0, { type: 'error', reason: 'facilitator unreachable' });
    expect(s1.phase).toBe('error');
    expect(s1.error).toBe('facilitator unreachable');
    expect(s1.response).toBeNull();
  });
});

describe('agentReducer — start action', () => {
  it("reseeds a fresh running state for a new turn", () => {
    let s = initialState('first');
    s = agentReducer(s, step(1, 'search_flights', '10000'));
    const reseeded = agentReducer(s, { type: 'start', message: 'second' });
    expect(reseeded.phase).toBe('running');
    expect(reseeded.message).toBe('second');
    expect(reseeded.trace.length).toBe(0);
    expect(reseeded.liveSpentMicro).toBe(0n);
    expect(reseeded.response).toBeNull();
  });
});

describe('conversationReducer — multi-turn chat log', () => {
  it('start appends a running turn; prior turns stay in the log', () => {
    let c = initialConversation();
    expect(c.turns.length).toBe(0);
    c = conversationReducer(c, { type: 'start', message: 'first' });
    c = conversationReducer(c, { type: 'done', response: RESPONSE });
    c = conversationReducer(c, { type: 'start', message: 'second' });
    expect(c.turns.length).toBe(2);
    expect(c.turns[0]?.message).toBe('first');
    expect(c.turns[0]?.phase).toBe('done'); // earlier turn preserved
    expect(c.turns[1]?.message).toBe('second');
    expect(c.turns[1]?.phase).toBe('running');
  });

  it('routes step/done to the LAST turn only', () => {
    let c = initialConversation();
    c = conversationReducer(c, { type: 'start', message: 'first' });
    c = conversationReducer(c, { type: 'done', response: RESPONSE });
    c = conversationReducer(c, { type: 'start', message: 'second' });
    c = conversationReducer(c, step(1, 'search_flights', '10000'));

    // First turn untouched; second turn got the step.
    expect(c.turns[0]?.trace.length).toBe(0);
    expect(c.turns[1]?.trace.length).toBe(1);
    expect(c.turns[1]?.liveSpentMicro).toBe(10000n);
  });

  it('reset clears the whole conversation', () => {
    let c = initialConversation();
    c = conversationReducer(c, { type: 'start', message: 'first' });
    c = conversationReducer(c, { type: 'done', response: RESPONSE });
    c = conversationReducer(c, { type: 'reset' });
    expect(c.turns.length).toBe(0);
  });
});
