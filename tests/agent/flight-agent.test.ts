/**
 * T5.A — adversarial / degradation suite for the model-driven flight-search
 * loop (`runFlightAgent`). Fully OFFLINE: a scripted MockLanguageModelV3 drives
 * the REAL flight-tools against an in-process mock-facilitator server.
 *
 * The happy path lives in flight-agent.smoke.test.ts; this file proves the loop
 * DEGRADES gracefully — it always resolves a schema-valid StructuredResponse and
 * never throws on a non-ok tool result. Each test builds a FRESH
 * server+tools+model; afterEach closes the server.
 *
 * Covered (mirrors the T5.A packet):
 *   1. budget-stop degradation (enrich hits the per-call cap → budget_reached)
 *   2. payment_failed → insufficient_funds (settle fails for the enrich only)
 *   3. offerId guard (well-formed unknown id rejected WITHOUT spending)
 *   4. stopWhen step bound (model never stops → halts at maxSteps)
 *   5. spend-ceiling predicate (low spendCeiling halts after settled spend)
 *   6. SSE event sequencing (step* then exactly one done)
 *   7. recommendation∈flights invariant when no enrich ever succeeds
 */

import { afterEach, describe, expect, it } from 'vitest';
import { MockLanguageModelV3 } from 'ai/test';
import type { AgentEvent, StructuredResponse } from '@x402-flight-scaffold/shared';
import { AgentEventSchema, StructuredResponseSchema } from '@x402-flight-scaffold/shared';
import type { FacilitatorClient } from '@x402/core/server';
import { createFlightTools, runFlightAgent, createAgentTurnSession } from '@x402-flight-scaffold/agent';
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

// Deterministic candidate ids the seeded generator yields for DEN→BOS on this
// date that survive maxStops=1 (asserted by the smoke test against the live
// generator). `-7` is FORMAT-valid but NOT in the returned candidate set, so it
// trips the enrich guard.
const ID_0 = 'opt_DEN-BOS-20260712-0';
const ID_1 = 'opt_DEN-BOS-20260712-1';
const ID_UNKNOWN = 'opt_DEN-BOS-20260712-7';

const SEARCH_CONSTRAINTS = {
  origin: 'DEN',
  destination: 'BOS',
  departureDate: '2026-07-12',
  tripType: 'one-way',
  preferredDepartureWindow: 'early_morning',
  maxStops: 1,
  priorities: ['price', 'departure_time']
};

/** Full LanguageModelV3 usage shape (every token sub-field is required). */
function usage(inputTotal: number, outputTotal: number) {
  return {
    inputTokens: {
      total: inputTotal,
      noCache: inputTotal,
      cacheRead: 0,
      cacheWrite: 0
    },
    outputTokens: { total: outputTotal, text: outputTotal, reasoning: 0 }
  };
}

/** A scripted tool-call content part (input is a JSON STRING). */
function toolCall(toolCallId: string, toolName: string, input: unknown) {
  return {
    content: [
      {
        type: 'tool-call' as const,
        toolCallId,
        toolName,
        input: JSON.stringify(input)
      }
    ],
    finishReason: { unified: 'tool-calls' as const, raw: 'tool-calls' },
    usage: usage(120, 24),
    warnings: []
  };
}

/** A scripted final-text content part (unified:'stop'). */
function finalText(text: string) {
  return {
    content: [{ type: 'text' as const, text }],
    finishReason: { unified: 'stop' as const, raw: 'stop' },
    usage: usage(200, 25),
    warnings: []
  };
}

/**
 * Build a function-form MockLanguageModelV3 from an explicit list of per-step
 * results (array-form `doGenerate` has an off-by-one — use a counter). If the
 * model is asked for more steps than scripted, it repeats the LAST entry.
 */
function makeScriptedModel(
  steps: Array<ReturnType<typeof toolCall> | ReturnType<typeof finalText>>
): MockLanguageModelV3 {
  let step = 0;
  return new MockLanguageModelV3({
    doGenerate: async () => {
      const idx = Math.min(step, steps.length - 1);
      step += 1;
      return steps[idx];
    }
  });
}

/** search → enrich(ids) → final-text script (the common degraded shape). */
function searchThenEnrich(offerIds: string[]) {
  return [
    toolCall('call-search-1', 'search_flights', SEARCH_CONSTRAINTS),
    toolCall('call-enrich-1', 'enrich_offers', { offerIds }),
    finalText('Done.')
  ];
}

describe('flight-agent adversarial / degradation (offline model-driven loop)', () => {
  it('1. budget-stop: enrich hits the cap → budget_reached, response still composed', async () => {
    running = await startServer();
    // cap 30000: search (10000) settles; enrich/2 (40000) would push to 50000 >
    // cap → the cap gate aborts payment creation → enrich returns budget_reached.
    const tools = createFlightTools({
      baseUrl: running.baseUrl,
      signer: makeMockClientSigner(),
      algorandClient: makeOfflineAlgorandClient(),
      budgetCapMicroUsdc: 30_000n
    });

    const events: AgentEvent[] = [];
    const response: StructuredResponse = await runFlightAgent({
      message: 'Find me a cheap one-way DEN→BOS morning flight.',
      model: makeScriptedModel(searchThenEnrich([ID_0, ID_1])),
      tools,
      budgetCapMicroUsdc: 30_000n,
      onEvent: (e) => events.push(e)
    });

    expect(() => StructuredResponseSchema.parse(response)).not.toThrow();
    expect(response.payment.stoppedReason).toBe('budget_reached');

    // Candidates retained even though no enrich settled.
    expect(response.flights.length).toBeGreaterThan(0);
    expect(response.flights.some((f) => f.enriched)).toBe(false);

    // Recommendation references a flight that exists (code fallback).
    expect(response.flights.some((f) => f.id === response.recommendation.flightId)).toBe(true);

    // Spend reflects ONLY the settled search (enrich never paid).
    expect(tools.getSpentMicroUsdc()).toBe(10_000n);
    expect(response.payment.spent).toBe('$0.01');

    // The loop did NOT throw: a terminal `done` was emitted.
    const last = events[events.length - 1];
    expect(last.type).toBe('done');
  });

  it('2. payment_failed → insufficient_funds when the enrich settle fails (search still settles)', async () => {
    // settle() succeeds for the FIRST call (search) and fails for the rest
    // (enrich) — search-first/enrich-second ordering. A blanket failure would
    // also kill search → empty flights → invariant break, so we gate on call #.
    let settleCount = 0;
    const settleFailFacilitator: FacilitatorClient = {
      ...makeMockFacilitator(),
      async settle() {
        settleCount += 1;
        if (settleCount === 1) {
          return { success: true, transaction: 'MOCK_SETTLED_TXID', network: NETWORK };
        }
        return {
          success: false,
          transaction: '',
          network: NETWORK,
          errorReason: 'mock',
          errorMessage: 'mock'
        };
      }
    };
    running = await startServer(settleFailFacilitator);

    const tools = createFlightTools({
      baseUrl: running.baseUrl,
      signer: makeMockClientSigner(),
      algorandClient: makeOfflineAlgorandClient(),
      budgetCapMicroUsdc: 1_000_000n
    });

    const response: StructuredResponse = await runFlightAgent({
      message: 'Find me a cheap one-way DEN→BOS morning flight.',
      model: makeScriptedModel(searchThenEnrich([ID_0, ID_1])),
      tools,
      budgetCapMicroUsdc: 1_000_000n
    });

    expect(() => StructuredResponseSchema.parse(response)).not.toThrow();
    expect(response.payment.stoppedReason).toBe('insufficient_funds');

    // Search settled; enrich did not — degraded but composed.
    expect(response.flights.length).toBeGreaterThan(0);
    expect(response.flights.some((f) => f.enriched)).toBe(false);
    expect(response.flights.some((f) => f.id === response.recommendation.flightId)).toBe(true);
    expect(tools.getSpentMicroUsdc()).toBe(10_000n);
  });

  it('3. offerId guard: well-formed UNKNOWN id is rejected WITHOUT spending', async () => {
    running = await startServer();
    const tools = createFlightTools({
      baseUrl: running.baseUrl,
      signer: makeMockClientSigner(),
      algorandClient: makeOfflineAlgorandClient(),
      budgetCapMicroUsdc: 1_000_000n
    });

    const response: StructuredResponse = await runFlightAgent({
      message: 'Find me a cheap one-way DEN→BOS morning flight.',
      // enrich with a format-valid id that was never a search candidate.
      model: makeScriptedModel(searchThenEnrich([ID_UNKNOWN])),
      tools,
      budgetCapMicroUsdc: 1_000_000n
    });

    expect(() => StructuredResponseSchema.parse(response)).not.toThrow();

    // Guard returns payment_failed (without paying) → mapped to insufficient_funds.
    expect(response.payment.stoppedReason).toBe('insufficient_funds');

    // Spend is unchanged after search only (guard never reached the paid tool).
    expect(tools.getSpentMicroUsdc()).toBe(10_000n);

    // No enriched flight, and certainly none for the bogus id.
    expect(response.flights.some((f) => f.enriched)).toBe(false);
    expect(response.flights.some((f) => f.id === ID_UNKNOWN)).toBe(false);

    // Recommendation still references a real flight.
    expect(response.flights.some((f) => f.id === response.recommendation.flightId)).toBe(true);
  });

  it('4. stopWhen step bound: a model that never stops halts at maxSteps', async () => {
    running = await startServer();
    const tools = createFlightTools({
      baseUrl: running.baseUrl,
      signer: makeMockClientSigner(),
      algorandClient: makeOfflineAlgorandClient(),
      budgetCapMicroUsdc: 1_000_000n
    });

    let calls = 0;
    // EVERY step emits another search_flights tool-call; never a final text. If
    // stepCountIs(maxSteps) is not enforced this would loop forever.
    const model = new MockLanguageModelV3({
      doGenerate: async () => {
        calls += 1;
        return toolCall(`call-search-${calls}`, 'search_flights', SEARCH_CONSTRAINTS);
      }
    });

    const events: AgentEvent[] = [];
    const maxSteps = 3;
    const response: StructuredResponse = await runFlightAgent({
      message: 'Loop forever, please.',
      model,
      tools,
      budgetCapMicroUsdc: 1_000_000n,
      maxSteps,
      onEvent: (e) => events.push(e)
    });

    expect(() => StructuredResponseSchema.parse(response)).not.toThrow();

    // The loop halted: doGenerate was invoked at most maxSteps times (proves the
    // stepCountIs(maxSteps) override — the AI SDK default would stop at 1).
    expect(calls).toBeGreaterThan(1);
    expect(calls).toBeLessThanOrEqual(maxSteps);

    const stepEvents = events.filter((e) => e.type === 'step');
    expect(stepEvents.length).toBe(maxSteps);
    expect(events[events.length - 1].type).toBe('done');
  });

  it('5. spend-ceiling predicate: low spendCeiling halts after settled spend reaches it', async () => {
    running = await startServer();
    // Generous HARD cap so no per-call abort; ceiling 40000 ∈ (10000, 50000].
    const tools = createFlightTools({
      baseUrl: running.baseUrl,
      signer: makeMockClientSigner(),
      algorandClient: makeOfflineAlgorandClient(),
      budgetCapMicroUsdc: 1_000_000n
    });

    // search (10000, < ceiling → continue) → enrich/2 (40000; cumulative 50000 ≥
    // ceiling → predicate halts) → a SECOND enrich that must NEVER execute.
    const steps = [
      toolCall('call-search-1', 'search_flights', SEARCH_CONSTRAINTS),
      toolCall('call-enrich-1', 'enrich_offers', { offerIds: [ID_0, ID_1] }),
      toolCall('call-enrich-2', 'enrich_offers', { offerIds: [ID_0, ID_1] }),
      finalText('Should not reach here.')
    ];

    const events: AgentEvent[] = [];
    const response: StructuredResponse = await runFlightAgent({
      message: 'Find me a cheap one-way DEN→BOS morning flight.',
      model: makeScriptedModel(steps),
      tools,
      budgetCapMicroUsdc: 1_000_000n,
      spendCeilingMicroUsdc: 40_000n,
      onEvent: (e) => events.push(e)
    });

    expect(() => StructuredResponseSchema.parse(response)).not.toThrow();

    // Only search + the FIRST enrich settled — the predicate halted before a
    // second enrich could push spend to 90000. All tool calls were `ok`, so the
    // composed reason is `completed`.
    expect(tools.getSpentMicroUsdc()).toBe(50_000n);
    expect(response.payment.stoppedReason).toBe('completed');

    const stepEvents = events.filter((e) => e.type === 'step');
    expect(stepEvents.length).toBe(2);
    expect(response.flights.some((f) => f.id === response.recommendation.flightId)).toBe(true);
  });

  it('6. SSE event sequencing: one-or-more step events, then exactly one terminal done', async () => {
    running = await startServer();
    const tools = createFlightTools({
      baseUrl: running.baseUrl,
      signer: makeMockClientSigner(),
      algorandClient: makeOfflineAlgorandClient(),
      budgetCapMicroUsdc: 1_000_000n
    });

    const events: AgentEvent[] = [];
    const response = await runFlightAgent({
      message: 'Find me a cheap one-way DEN→BOS morning flight.',
      model: makeScriptedModel(searchThenEnrich([ID_0, ID_1])),
      tools,
      budgetCapMicroUsdc: 1_000_000n,
      onEvent: (e) => events.push(e)
    });

    // Every event is schema-valid (covers step + done shapes).
    for (const e of events) {
      expect(() => AgentEventSchema.parse(e)).not.toThrow();
    }

    const doneEvents = events.filter((e) => e.type === 'done');
    expect(doneEvents.length).toBe(1);

    // Exactly one done, and it is the LAST event (no done precedes a step).
    const doneIdx = events.findIndex((e) => e.type === 'done');
    expect(doneIdx).toBe(events.length - 1);

    // At least one step precedes the done, and at least one step carries
    // populated toolCalls + toolResults (the terminal text step has neither,
    // which is expected — onStepFinish fires for it too).
    const stepEvents = events.filter((e) => e.type === 'step');
    expect(stepEvents.length).toBeGreaterThanOrEqual(1);
    const populated = stepEvents.filter(
      (s) => s.type === 'step' && s.toolCalls.length > 0 && s.toolResults.length > 0
    );
    expect(populated.length).toBeGreaterThanOrEqual(1);

    // The done carries the same schema-valid composed response.
    const done = events[doneIdx];
    if (done.type === 'done') {
      expect(done.response.payment.stoppedReason).toBe(response.payment.stoppedReason);
      expect(() => StructuredResponseSchema.parse(done.response)).not.toThrow();
    }
  });

  it('7. recommendation∈flights holds when no enrich ever succeeds (guard-rejected)', async () => {
    running = await startServer();
    const tools = createFlightTools({
      baseUrl: running.baseUrl,
      signer: makeMockClientSigner(),
      algorandClient: makeOfflineAlgorandClient(),
      budgetCapMicroUsdc: 1_000_000n
    });

    // Two enrich attempts, BOTH with the unknown id → both guard-rejected, so no
    // enrich ever settles. The code must still pick a recommendation ∈ flights.
    const steps = [
      toolCall('call-search-1', 'search_flights', SEARCH_CONSTRAINTS),
      toolCall('call-enrich-1', 'enrich_offers', { offerIds: [ID_UNKNOWN] }),
      toolCall('call-enrich-2', 'enrich_offers', { offerIds: [ID_UNKNOWN] }),
      finalText('Done.')
    ];

    const response: StructuredResponse = await runFlightAgent({
      message: 'Find me a cheap one-way DEN→BOS morning flight.',
      model: makeScriptedModel(steps),
      tools,
      budgetCapMicroUsdc: 1_000_000n
    });

    expect(() => StructuredResponseSchema.parse(response)).not.toThrow();
    expect(response.flights.length).toBeGreaterThan(0);
    expect(response.flights.some((f) => f.enriched)).toBe(false);

    // The invariant under test: recommendation references a real flight.
    const rec = response.recommendation;
    expect(response.flights.some((f) => f.id === rec.flightId)).toBe(true);
    expect(rec.flightId).not.toBe('none');
  });
});

describe('flight-agent multi-turn session (accumulation + per-turn cap top-up)', () => {
  it('accumulates enriched offers across turns and tops up the cap each turn', async () => {
    running = await startServer();
    const base = 30_000n; // search (10000) + one enrich (20000) = exactly one turn's worth
    const tools = createFlightTools({
      baseUrl: running.baseUrl,
      signer: makeMockClientSigner(),
      algorandClient: makeOfflineAlgorandClient(),
      budgetCapMicroUsdc: base
    });
    const session = createAgentTurnSession();

    // Turn 1: search + enrich ID_0. turnCap = 0 + base = 30000 (spends exactly to it).
    tools.setCapMicroUsdc(0n + base);
    const r1 = await runFlightAgent({
      message: 'Find me a one-way DEN→BOS flight and confirm the first option.',
      model: makeScriptedModel(searchThenEnrich([ID_0])),
      tools,
      budgetCapMicroUsdc: base,
      displayCapMicroUsdc: base,
      spendCeilingMicroUsdc: base,
      session
    });
    expect(r1.payment.stoppedReason).toBe('completed');
    expect(tools.getSpentMicroUsdc()).toBe(30_000n);
    expect(r1.flights.filter((f) => f.enriched).length).toBe(1);
    const turn1HistoryLen = session.history.length;
    expect(turn1HistoryLen).toBeGreaterThan(0);

    // Turn 2 (SAME session): enrich ID_1. Without top-up this would budget_reach
    // (already at cap). Top up: turnCap = spent + base = 60000.
    tools.setCapMicroUsdc(tools.getSpentMicroUsdc() + base);
    const r2 = await runFlightAgent({
      message: 'Also confirm the second option.',
      model: makeScriptedModel([
        toolCall('call-enrich-2', 'enrich_offers', { offerIds: [ID_1] }),
        finalText('Done.')
      ]),
      tools,
      budgetCapMicroUsdc: base,
      displayCapMicroUsdc: tools.getSpentMicroUsdc() + base,
      spendCeilingMicroUsdc: base,
      session
    });

    expect(r2.payment.stoppedReason).toBe('completed');
    // Cumulative spend across both turns: 30000 + 20000 = 50000.
    expect(tools.getSpentMicroUsdc()).toBe(50_000n);
    expect(r2.payment.spent).toBe('$0.05');
    // BOTH offers now show enriched (enrichedById accumulated across turns).
    expect(r2.flights.filter((f) => f.enriched).length).toBe(2);
    // Cumulative payment ledger: search + 2 enrich calls.
    expect(r2.payment.calls.length).toBe(3);
    // History threaded forward (turn 2 sees turn 1).
    expect(session.history.length).toBeGreaterThan(turn1HistoryLen);
    expect(r2.flights.some((f) => f.id === r2.recommendation.flightId)).toBe(true);
  });

  it('per-turn cap is enforced: a second enrich in the SAME turn beyond base is refused', async () => {
    running = await startServer();
    const base = 30_000n;
    const tools = createFlightTools({
      baseUrl: running.baseUrl,
      signer: makeMockClientSigner(),
      algorandClient: makeOfflineAlgorandClient(),
      budgetCapMicroUsdc: base
    });
    const session = createAgentTurnSession();
    tools.setCapMicroUsdc(0n + base); // turnCap = 30000

    // search (10000) + enrich/2 (40000) would be 50000 > 30000 turnCap → the
    // enrich is refused (budget_reached), proving per-turn headroom = base.
    const r = await runFlightAgent({
      message: 'Find DEN→BOS and confirm both nonstops.',
      model: makeScriptedModel(searchThenEnrich([ID_0, ID_1])),
      tools,
      budgetCapMicroUsdc: base,
      displayCapMicroUsdc: base,
      spendCeilingMicroUsdc: base,
      session
    });
    expect(r.payment.stoppedReason).toBe('budget_reached');
    expect(tools.getSpentMicroUsdc()).toBe(10_000n); // only the search settled
  });
});

describe('flight-agent: unsupported route (offline, no payment)', () => {
  it('a search for an off-network city composes a clear "not supported" answer', async () => {
    // Unreachable baseUrl — the guard short-circuits BEFORE any network/payment.
    const tools = createFlightTools({
      baseUrl: 'http://127.0.0.1:1',
      signer: makeMockClientSigner(),
      algorandClient: makeOfflineAlgorandClient(),
      budgetCapMicroUsdc: 1_000_000n
    });

    const events: AgentEvent[] = [];
    const response: StructuredResponse = await runFlightAgent({
      message: 'Find me a flight from Denver to Tokyo on July 12th.',
      model: makeScriptedModel([
        toolCall('call-search-1', 'search_flights', {
          origin: 'DEN',
          destination: 'HND',
          departureDate: '2026-07-12',
          tripType: 'one-way',
          maxStops: 1,
          priorities: ['price']
        }),
        finalText('Tokyo is not in the supported network.')
      ]),
      tools,
      budgetCapMicroUsdc: 1_000_000n,
      onEvent: (e) => events.push(e)
    });

    expect(() => StructuredResponseSchema.parse(response)).not.toThrow();
    expect(response.summary).toMatch(/not supported/i);
    expect(response.flights).toEqual([]);
    expect(response.payment.stoppedReason).toBe('completed');
    expect(response.payment.calls).toEqual([]); // no $0 ledger entry
    expect(tools.getSpentMicroUsdc()).toBe(0n); // nothing paid
  });
});

describe('flight-agent: no-search turn composes gracefully (no throw)', () => {
  it('a direct model reply (no tool call) yields the reply as summary, not an error', async () => {
    const tools = createFlightTools({
      baseUrl: 'http://127.0.0.1:1',
      signer: makeMockClientSigner(),
      algorandClient: makeOfflineAlgorandClient(),
      budgetCapMicroUsdc: 1_000_000n
    });

    const events: AgentEvent[] = [];
    const response: StructuredResponse = await runFlightAgent({
      message: 'Hello, what can you do?',
      model: makeScriptedModel([finalText('I search flights between supported cities.')]),
      tools,
      budgetCapMicroUsdc: 1_000_000n,
      onEvent: (e) => events.push(e)
    });

    expect(() => StructuredResponseSchema.parse(response)).not.toThrow();
    expect(response.summary).toMatch(/search flights/i);
    expect(response.flights).toEqual([]);
    expect(events.some((e) => e.type === 'error')).toBe(false);
    expect(events.at(-1)?.type).toBe('done');
  });
});
