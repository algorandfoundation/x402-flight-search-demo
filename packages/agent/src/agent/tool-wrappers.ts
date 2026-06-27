/**
 * Vercel AI SDK (`ai` v6) tool() wrappers around the Phase-4 flight tools.
 *
 * The model drives these; the AI SDK auto-executes them and feeds the returned
 * `ToolResult` back into the loop. Two safety properties live HERE, in code
 * (not in the advisory system prompt):
 *
 *   - `search_flights` RECORDS every candidate flight id it returns into a
 *     shared closure `Set`. That Set is the source of truth for which offer ids
 *     are real.
 *   - `enrich_offers` GUARDS before paying: every requested offerId must be a
 *     recorded candidate. A well-formed-but-hallucinated id would otherwise
 *     produce a coherent-looking but bogus offer server-side, so we reject the
 *     whole batch as `payment_failed` WITHOUT calling the paid tool.
 *
 * The wrapped tools never throw (Phase-4 folds all failure into ToolResult), so
 * the AI SDK never sees a tool error.
 */

import { tool } from 'ai';
import { z } from 'zod';
import {
  SearchConstraintsSchema,
  type Flight,
  type SearchConstraints
} from '@x402-flight-scaffold/shared';
import type { FlightTools, ToolResult } from '../tools/flight-tools.js';

/** Names the two tools are registered under (also the AI SDK toolName values). */
export const SEARCH_TOOL = 'search_flights';
export const ENRICH_TOOL = 'enrich_offers';

/** Input schema for the enrich tool: 1..4 offer ids per call. */
export const EnrichInputSchema = z.object({
  offerIds: z.array(z.string()).min(1).max(4)
});

/**
 * State the wrappers and the composer share for one `runFlightAgent` invocation.
 * Built fresh per run so there is no cross-request bleed.
 */
export interface ToolWrapperState {
  /** Every candidate offer id returned by search_flights so far. */
  candidateIds: Set<string>;
  /** The most recent search constraints, forwarded to enrich so the server
   *  ranks the enriched set by the user's priorities (carbon-first, etc.). */
  searchConstraints?: SearchConstraints;
}

export function createToolWrapperState(): ToolWrapperState {
  return { candidateIds: new Set<string>() };
}

/** Extract a flights array from an `ok` ToolResult's `data`, defensively. */
function flightsFromData(data: unknown): Flight[] {
  if (
    data &&
    typeof data === 'object' &&
    Array.isArray((data as { flights?: unknown }).flights)
  ) {
    return (data as { flights: Flight[] }).flights;
  }
  return [];
}

/**
 * Build the `{ search_flights, enrich_offers }` tool set. `state.candidateIds`
 * is mutated by search_flights and read by enrich_offers' guard.
 */
export function createToolWrappers(tools: FlightTools, state: ToolWrapperState) {
  const search_flights = tool({
    description:
      'Search for candidate flights for a parsed travel request. Returns ' +
      'un-priced candidates with relative scores and stable ids. Call once.',
    // Zod v4 schema passed DIRECTLY (field is `inputSchema`, not `parameters`).
    inputSchema: SearchConstraintsSchema,
    execute: async (constraints): Promise<ToolResult> => {
      const result = await tools.searchFlights(constraints);
      // Remember the constraints so enrich can forward them for priority-aware
      // ranking (e.g. carbon-first), and record candidate ids for the guard.
      state.searchConstraints = constraints;
      if (result.status === 'ok') {
        for (const f of flightsFromData(result.data)) {
          if (typeof f.id === 'string') {
            state.candidateIds.add(f.id);
          }
        }
      }
      return result;
    }
  });

  const enrich_offers = tool({
    description:
      'Pay to enrich 1..4 candidate offers, revealing confirmed price and ' +
      'carbon plus a recommendation. Use ONLY ids from the search results.',
    inputSchema: EnrichInputSchema,
    execute: async ({ offerIds }): Promise<ToolResult> => {
      // GUARD: every id must be a recorded search candidate. Reject the whole
      // batch BEFORE paying if any id is unknown (hallucinated / stale).
      const unknown = offerIds.filter((id) => !state.candidateIds.has(id));
      if (unknown.length > 0) {
        return {
          status: 'payment_failed',
          reason: `offerIds not in search results: ${unknown.join(', ')}`
        };
      }
      return tools.enrichOffers(offerIds, state.searchConstraints);
    }
  });

  return { search_flights, enrich_offers };
}
