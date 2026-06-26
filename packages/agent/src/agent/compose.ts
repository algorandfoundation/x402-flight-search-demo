/**
 * Compose the final `StructuredResponse` in CODE after the model-driven loop.
 *
 * The terminal model `text` is NEVER read for the summary — it is empty when the
 * loop halts on the budget gate. Instead we reconstruct everything from the
 * recorded tool results:
 *
 *   - flights:        enriched set if any enrich succeeded (enriched entries
 *                     replace their candidate twins by id), else the candidates.
 *   - constraints:    the search tool result's echoed constraints (fallback: the
 *                     search tool-call input).
 *   - recommendation: the server's pickRecommendation from a successful enrich;
 *                     if none, a scored-fallback over candidates.
 *   - payment:        currency / cap / spent / per-tool calls / stoppedReason.
 *   - stoppedReason:  the FIRST non-ok ToolResult status, mapped (LOSSY) onto the
 *                     3-value StoppedReason enum. The REAL reason text is kept in
 *                     the summary so a rehearsal settle-failure is not mislabeled.
 *   - summary:        a deterministic template (NOT model output).
 *
 * The composed object is validated with StructuredResponseSchema.parse before
 * return (fail-fast on shape drift).
 */

import {
  StructuredResponseSchema,
  formatUsd,
  type StructuredResponse,
  type SearchConstraints,
  type Flight,
  type Recommendation,
  type PaymentCall,
  type StoppedReason
} from '@x402-flight-scaffold/shared';
import type { ToolResult } from '../tools/flight-tools.js';
import { SEARCH_TOOL, ENRICH_TOOL } from './tool-wrappers.js';

/**
 * A single tool invocation observed during the loop: the tool name, its parsed
 * input, and the verbatim ToolResult it returned. Gathered from onStepFinish.
 */
export interface RecordedToolCall {
  tool: string;
  input: unknown;
  result: ToolResult;
}

export interface ComposeParams {
  /** Every tool call observed across all steps, in order. */
  calls: RecordedToolCall[];
  /** Total settled spend (atomic micro-USDC) reported by the tools. */
  spentMicroUsdc: bigint;
  /** HARD budget cap (atomic micro-USDC). */
  budgetCapMicroUsdc: bigint;
  /** Currency label. */
  currency: string;
  /** Per-offer enrich price (atomic micro-USDC), for the calls[].price field. */
  searchPriceMicroUsdc: bigint;
  enrichUnitPriceMicroUsdc: bigint;
}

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

function constraintsFromData(data: unknown): SearchConstraints | undefined {
  if (data && typeof data === 'object') {
    const c = (data as { constraints?: unknown }).constraints;
    if (c && typeof c === 'object') {
      return c as SearchConstraints;
    }
  }
  return undefined;
}

function recommendationFromData(data: unknown): Recommendation | undefined {
  if (data && typeof data === 'object') {
    const r = (data as { recommendation?: unknown }).recommendation;
    if (
      r &&
      typeof r === 'object' &&
      typeof (r as Recommendation).flightId === 'string' &&
      typeof (r as Recommendation).reason === 'string'
    ) {
      return r as Recommendation;
    }
  }
  return undefined;
}

/** Map the first non-ok ToolResult status onto the lossy StoppedReason enum. */
function deriveStoppedReason(calls: RecordedToolCall[]): {
  stoppedReason: StoppedReason;
  reasonText?: string;
} {
  for (const c of calls) {
    if (c.result.status === 'budget_reached') {
      return { stoppedReason: 'budget_reached', reasonText: c.result.reason };
    }
    if (c.result.status === 'payment_failed') {
      // LOSSY: payment_failed also covers settle/transport/bad-input — keep the
      // real reason text so the summary is not mislabeled "out of funds".
      return { stoppedReason: 'insufficient_funds', reasonText: c.result.reason };
    }
  }
  return { stoppedReason: 'completed' };
}

/** Build the payment `calls[]` array from the successful paid tool results. */
function buildPaymentCalls(
  calls: RecordedToolCall[],
  enrichUnitPriceMicroUsdc: bigint
): PaymentCall[] {
  const out: PaymentCall[] = [];
  for (const c of calls) {
    if (c.result.status !== 'ok') {
      continue;
    }
    if (c.tool === SEARCH_TOOL) {
      out.push({ tool: SEARCH_TOOL, price: formatUsd(BigInt(c.result.paidMicroUsdc)) });
    } else if (c.tool === ENRICH_TOOL) {
      const count = enrichBatchSize(c.input);
      out.push({
        tool: ENRICH_TOOL,
        count,
        price: formatUsd(BigInt(c.result.paidMicroUsdc))
      });
    }
  }
  return out;
}

function enrichBatchSize(input: unknown): number {
  if (
    input &&
    typeof input === 'object' &&
    Array.isArray((input as { offerIds?: unknown }).offerIds)
  ) {
    const n = (input as { offerIds: unknown[] }).offerIds.length;
    if (n >= 1) {
      return n;
    }
  }
  return 1;
}

/**
 * Merge enriched flights over candidates: enriched entries replace their
 * candidate twin by id; remaining candidates are retained; new enriched ids are
 * appended. Order follows the candidate order, with any extra enriched flights
 * after.
 */
function mergeFlights(candidates: Flight[], enriched: Flight[]): Flight[] {
  if (enriched.length === 0) {
    return candidates;
  }
  const enrichedById = new Map(enriched.map((f) => [f.id, f]));
  const merged: Flight[] = [];
  const seen = new Set<string>();
  for (const c of candidates) {
    const e = enrichedById.get(c.id);
    merged.push(e ?? c);
    seen.add(c.id);
  }
  for (const e of enriched) {
    if (!seen.has(e.id)) {
      merged.push(e);
    }
  }
  return merged;
}

/** Pick a sensible fallback recommendation from candidates (top score). */
function fallbackRecommendation(flights: Flight[]): Recommendation {
  if (flights.length === 0) {
    // Should not happen given the loop always runs a search first, but the
    // schema requires a recommendation. Surface the degradation explicitly.
    return {
      flightId: 'none',
      reason: 'No flights were available to recommend.'
    };
  }
  const best = flights.reduce((a, b) => (b.score > a.score ? b : a));
  return {
    flightId: best.id,
    reason:
      `Top-scored candidate ${best.airline} (${best.id}); no offers were ` +
      'enriched, so this is based on the un-priced ranking.'
  };
}

function routeLabel(c: SearchConstraints | undefined): string {
  if (!c) {
    return 'your route';
  }
  return `${c.origin}→${c.destination}`;
}

/** Deterministic, templated summary built from the composed pieces. */
function buildSummary(args: {
  constraints: SearchConstraints | undefined;
  flightCount: number;
  enrichedCount: number;
  cap: bigint;
  recommendation: Recommendation;
  recAirline: string | undefined;
  stoppedReason: StoppedReason;
  reasonText?: string;
}): string {
  const {
    constraints,
    flightCount,
    enrichedCount,
    cap,
    recommendation,
    recAirline,
    stoppedReason,
    reasonText
  } = args;

  const who = recAirline ?? recommendation.flightId;
  const parts: string[] = [];
  parts.push(
    `Found ${flightCount} option${flightCount === 1 ? '' : 's'} ${routeLabel(constraints)};`
  );
  parts.push(
    `enriched ${enrichedCount} within your ${formatUsd(cap)} allowance;`
  );
  parts.push(`recommending ${who} because ${recommendation.reason}`);

  let stopText: string;
  switch (stoppedReason) {
    case 'completed':
      stopText = 'Stopped: completed.';
      break;
    case 'budget_reached':
      stopText = `Stopped: budget reached${reasonText ? ` (${reasonText})` : ''}.`;
      break;
    case 'insufficient_funds':
      // LOSSY enum value — preserve the REAL reason text here.
      stopText = `Stopped early${reasonText ? ` (${reasonText})` : ' (a paid call failed)'}.`;
      break;
  }
  parts.push(stopText);
  return parts.join(' ');
}

/**
 * Compose and validate the StructuredResponse. Throws (via zod) only on genuine
 * shape drift — every field is reconstructed defensively from tool results.
 */
export function composeStructuredResponse(params: ComposeParams): StructuredResponse {
  const {
    calls,
    spentMicroUsdc,
    budgetCapMicroUsdc,
    currency,
    enrichUnitPriceMicroUsdc
  } = params;

  const searchOk = calls.find((c) => c.tool === SEARCH_TOOL && c.result.status === 'ok');
  const enrichOks = calls.filter(
    (c) => c.tool === ENRICH_TOOL && c.result.status === 'ok'
  );

  // Constraints: prefer the echoed constraints from the search result, fall back
  // to the search tool-call input.
  const searchCall = calls.find((c) => c.tool === SEARCH_TOOL);
  const constraints: SearchConstraints | undefined =
    (searchOk && searchOk.result.status === 'ok'
      ? constraintsFromData(searchOk.result.data)
      : undefined) ??
    (searchCall && isSearchConstraints(searchCall.input)
      ? (searchCall.input as SearchConstraints)
      : undefined);

  // Candidate flights from the (first) successful search.
  const candidates =
    searchOk && searchOk.result.status === 'ok'
      ? flightsFromData(searchOk.result.data)
      : [];

  // Enriched flights: union across successful enrich calls (later wins by id).
  const enrichedById = new Map<string, Flight>();
  let lastEnrichRecommendation: Recommendation | undefined;
  for (const c of enrichOks) {
    if (c.result.status !== 'ok') {
      continue;
    }
    for (const f of flightsFromData(c.result.data)) {
      enrichedById.set(f.id, f);
    }
    const rec = recommendationFromData(c.result.data);
    if (rec) {
      lastEnrichRecommendation = rec;
    }
  }
  const enriched = [...enrichedById.values()];
  const flights = mergeFlights(candidates, enriched);

  // Recommendation: prefer the server's pick from the last successful enrich;
  // otherwise a scored fallback over the available flights. Ensure flightId ∈ flights.
  let recommendation: Recommendation;
  if (lastEnrichRecommendation && flights.some((f) => f.id === lastEnrichRecommendation!.flightId)) {
    recommendation = lastEnrichRecommendation;
  } else {
    recommendation = fallbackRecommendation(flights);
  }
  const recAirline = flights.find((f) => f.id === recommendation.flightId)?.airline;

  const { stoppedReason, reasonText } = deriveStoppedReason(calls);

  const payment = {
    currency,
    cap: formatUsd(budgetCapMicroUsdc),
    spent: formatUsd(spentMicroUsdc),
    calls: buildPaymentCalls(calls, enrichUnitPriceMicroUsdc),
    stoppedReason
  };

  const summary = buildSummary({
    constraints,
    flightCount: flights.length,
    enrichedCount: enriched.length,
    cap: budgetCapMicroUsdc,
    recommendation,
    recAirline,
    stoppedReason,
    reasonText
  });

  // Constraints are required by the schema. If the search never echoed them and
  // the input was unusable, we cannot proceed — surface a clear error.
  if (!constraints) {
    throw new Error(
      'composeStructuredResponse: no usable search constraints (search never ran or returned no constraints)'
    );
  }

  const response: StructuredResponse = {
    summary,
    constraints,
    recommendation,
    payment,
    flights
  };

  return StructuredResponseSchema.parse(response);
}

/** Structural check that an unknown tool input matches SearchConstraints enough to use. */
function isSearchConstraints(input: unknown): input is SearchConstraints {
  return (
    !!input &&
    typeof input === 'object' &&
    typeof (input as SearchConstraints).origin === 'string' &&
    typeof (input as SearchConstraints).destination === 'string'
  );
}
