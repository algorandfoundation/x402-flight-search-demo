/**
 * Vercel AI SDK (`ai` v6) tool() wrappers around the paid flight tools.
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
 * The wrapped tools never throw (the underlying tools fold all failure into a
 * ToolResult), so the AI SDK never sees a tool error.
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
/**
 * Per-session state the wrappers maintain — three structures with three distinct
 * lifecycles (so multi-turn "enrich more", "change a constraint", and "change
 * cities" all compose cleanly):
 *   - candidateIds:      ACCUMULATES, never cleared — the enrichable universe (guard).
 *   - currentCandidates: REPLACED on each search — the display focus.
 *   - enrichedById:      ACCUMULATES, never cleared — price/carbon memory.
 *   - searchConstraints: the LATEST search constraints.
 * Built fresh per single-shot run; reused across turns in a multi-turn session.
 */
export interface ToolWrapperState {
  candidateIds: Set<string>;
  currentCandidates: Flight[];
  enrichedById: Map<string, Flight>;
  searchConstraints?: SearchConstraints;
}

export function createToolWrapperState(): ToolWrapperState {
  return {
    candidateIds: new Set<string>(),
    currentCandidates: [],
    enrichedById: new Map<string, Flight>()
  };
}

/** The `unsupported` marker the search guard attaches when a route is off-network. */
export interface UnsupportedSearchData {
  codes: string[];
  supported: string;
  message: string;
}

/** Read the `unsupported` marker from a guarded search result's `data`, if present. */
export function unsupportedFromData(data: unknown): UnsupportedSearchData | undefined {
  if (data && typeof data === 'object') {
    const u = (data as { unsupported?: unknown }).unsupported;
    if (
      u &&
      typeof u === 'object' &&
      typeof (u as UnsupportedSearchData).message === 'string'
    ) {
      return u as UnsupportedSearchData;
    }
  }
  return undefined;
}

/** True when an `ok` search result is actually the off-network guard sentinel. */
function isUnsupportedData(data: unknown): boolean {
  return unsupportedFromData(data) !== undefined;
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
      // Unsupported route (guarded, never paid): leave session state untouched so
      // a prior turn's candidates/constraints stay on screen. compose surfaces the
      // "not supported" message from the result data.
      if (result.status === 'ok' && isUnsupportedData(result.data)) {
        return result;
      }
      // Remember the constraints so enrich forwards them and compose ranks by
      // them. On success: REPLACE the display candidates with this search's set,
      // and UNION their ids into the never-cleared guard set.
      state.searchConstraints = constraints;
      if (result.status === 'ok') {
        const flights = flightsFromData(result.data);
        state.currentCandidates = flights;
        for (const f of flights) {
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
      const result = await tools.enrichOffers(offerIds, state.searchConstraints);
      // On success: layer the enriched flights into the accumulating memory by id
      // (never cleared — a prior-route enriched flight stays remembered).
      if (result.status === 'ok') {
        for (const f of flightsFromData(result.data)) {
          if (typeof f.id === 'string') {
            state.enrichedById.set(f.id, f);
          }
        }
      }
      return result;
    }
  });

  return { search_flights, enrich_offers };
}
