/**
 * Smoke test for the model-driven flight-search loop (T5.1).
 *
 * ONE happy-path integration, fully OFFLINE:
 *   startServer (mock facilitator) → real createFlightTools (mock signer +
 *   offline AlgorandClient) → a scripted MockLanguageModelV3 that calls
 *   search_flights (DEN→BOS), then enrich_offers with two REAL candidate ids
 *   (the seeded generator produces opt_DEN-BOS-20260712-0/-1, both surviving the
 *   maxStops=1 filter), then emits a final text → runFlightAgent.
 *
 * Asserts: schema-valid StructuredResponse, stoppedReason 'completed', ≥2
 * enriched flights, recommendation.flightId ∈ flights, and onEvent fired step
 * events followed by a done event. The full adversarial T5.A suite is a separate
 * author — this just proves the harness.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { MockLanguageModelV3 } from 'ai/test';
import type { AgentEvent, StructuredResponse } from '@x402-flight-scaffold/shared';
import { StructuredResponseSchema } from '@x402-flight-scaffold/shared';
import { createFlightTools, runFlightAgent } from '@x402-flight-scaffold/agent';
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

// Deterministic candidate ids the seeded generator yields for DEN→BOS on this
// date that survive maxStops=1 (verified against the live generator output).
const ID_0 = 'opt_DEN-BOS-20260712-0';
const ID_1 = 'opt_DEN-BOS-20260712-1';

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

/**
 * Function-form doGenerate with an explicit step counter (the array form has an
 * off-by-one). Step 1 → search_flights tool-call; step 2 → enrich_offers with
 * two real ids; step 3 → final text (unified:'stop').
 */
function makeScriptedModel(): MockLanguageModelV3 {
  let step = 0;
  return new MockLanguageModelV3({
    doGenerate: async () => {
      step += 1;
      if (step === 1) {
        return {
          content: [
            {
              type: 'tool-call' as const,
              toolCallId: 'call-search-1',
              toolName: 'search_flights',
              input: JSON.stringify(SEARCH_CONSTRAINTS)
            }
          ],
          finishReason: { unified: 'tool-calls' as const, raw: 'tool-calls' },
          usage: usage(100, 20),
          warnings: []
        };
      }
      if (step === 2) {
        return {
          content: [
            {
              type: 'tool-call' as const,
              toolCallId: 'call-enrich-1',
              toolName: 'enrich_offers',
              input: JSON.stringify({ offerIds: [ID_0, ID_1] })
            }
          ],
          finishReason: { unified: 'tool-calls' as const, raw: 'tool-calls' },
          usage: usage(150, 30),
          warnings: []
        };
      }
      return {
        content: [
          {
            type: 'text' as const,
            text: 'Done — enriched the two strongest DEN→BOS options.'
          }
        ],
        finishReason: { unified: 'stop' as const, raw: 'stop' },
        usage: usage(200, 25),
        warnings: []
      };
    }
  });
}

describe('flight-agent smoke (offline model-driven loop)', () => {
  it('runs search → enrich → compose and emits step + done events', async () => {
    running = await startServer();
    const tools = createFlightTools({
      baseUrl: running.baseUrl,
      signer: makeMockClientSigner(),
      algorandClient: makeOfflineAlgorandClient(),
      // Generous cap: search 10000 + enrich/2 40000 = 50000; never pre-empts.
      budgetCapMicroUsdc: 1_000_000n
    });

    const events: AgentEvent[] = [];
    const response: StructuredResponse = await runFlightAgent({
      message: 'Find me a one-way morning flight from Denver to Boston, cheap.',
      model: makeScriptedModel(),
      tools,
      budgetCapMicroUsdc: 1_000_000n,
      onEvent: (e) => events.push(e)
    });

    // Schema-valid response.
    expect(() => StructuredResponseSchema.parse(response)).not.toThrow();

    // Completed cleanly (no non-ok tool result).
    expect(response.payment.stoppedReason).toBe('completed');

    // Flights non-empty with ≥2 enriched.
    expect(response.flights.length).toBeGreaterThan(0);
    const enriched = response.flights.filter((f) => f.enriched);
    expect(enriched.length).toBeGreaterThanOrEqual(2);

    // Recommendation references a flight that exists in the set.
    expect(response.flights.some((f) => f.id === response.recommendation.flightId)).toBe(
      true
    );

    // Settled spend = search 10000 + enrich/2 40000 = 50000 micro-USDC.
    expect(tools.getSpentMicroUsdc()).toBe(50_000n);
    expect(response.payment.spent).toBe('$0.05');

    // payment.calls is reconstructed from the StepResult tool inputs — assert it
    // carried the enrich batch size (count: 2), proving input plumbing works.
    expect(response.payment.calls).toContainEqual(
      expect.objectContaining({ tool: 'enrich_offers', count: 2 })
    );
    expect(response.payment.calls.some((c) => c.tool === 'search_flights')).toBe(true);

    // Events: at least two step events (search + enrich) then a done.
    const stepEvents = events.filter((e) => e.type === 'step');
    expect(stepEvents.length).toBeGreaterThanOrEqual(2);
    const last = events[events.length - 1];
    expect(last.type).toBe('done');
    if (last.type === 'done') {
      expect(last.response.payment.stoppedReason).toBe('completed');
    }
  });
});
