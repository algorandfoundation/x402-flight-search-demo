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
  scoreFlights,
  pickRecommendation,
  type StructuredResponse,
  type SearchConstraints,
  type Flight,
  type Recommendation,
  type PaymentCall,
  type StoppedReason
} from '@x402-flight-scaffold/shared';
import type { ToolResult } from '../tools/flight-tools.js';
import {
  SEARCH_TOOL,
  ENRICH_TOOL,
  unsupportedFromData,
  type UnsupportedSearchData
} from './tool-wrappers.js';

/**
 * Session-accumulated view used by the MULTI-TURN compose path (the three
 * structures the wrappers maintain across turns). When present, flights /
 * constraints / recommendation are derived from this cumulative state instead of
 * the single turn's `calls`. Single-shot omits it and the legacy calls-based
 * path runs unchanged.
 */
export interface ComposeSessionView {
  /** Candidates from the most recent search — the display focus. */
  currentCandidates: Flight[];
  /** Enriched-flight memory accumulated across the whole session (by id). */
  enrichedById: Map<string, Flight>;
  /** The latest search constraints (drives ranking + the re-rank-for-free path). */
  searchConstraints?: SearchConstraints;
  /** Cumulative paid-call ledger across the session (for payment.calls). */
  ledgerCalls: RecordedToolCall[];
}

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
  /** MULTI-TURN: cumulative session state. When present, the display set,
   *  constraints, recommendation, and payment ledger come from here; `calls`
   *  still drives the per-turn stoppedReason. */
  session?: ComposeSessionView;
  /** The model's terminal reply. Used as the summary ONLY when no search ran this
   *  turn (direct answer / unsupported refusal) so we render a message, not throw. */
  modelText?: string;
}

/** Placeholder constraints for a turn where no search ran (direct answer). */
const NO_SEARCH_CONSTRAINTS: SearchConstraints = {
  origin: '—',
  destination: '—',
  departureDate: '',
  tripType: 'one-way',
  maxStops: 0,
  priorities: []
};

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
    // Skip zero-cost "ok" results (the unsupported-route guard pays nothing) so
    // the ledger never shows a $0 call.
    if (c.result.paidMicroUsdc === '0') {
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

/** Find the first search call whose ok result is the off-network guard sentinel. */
function findUnsupportedSearch(
  calls: RecordedToolCall[]
): { marker: UnsupportedSearchData; constraints?: SearchConstraints } | undefined {
  for (const c of calls) {
    if (c.tool !== SEARCH_TOOL || c.result.status !== 'ok') continue;
    const marker = unsupportedFromData(c.result.data);
    if (marker) {
      return { marker, constraints: constraintsFromData(c.result.data) };
    }
  }
  return undefined;
}

/**
 * Build the response for an unsupported-route turn. Preserves the prior display
 * (multi-turn session candidates) so the screen does not blank; single-shot
 * shows no flights. No recommendation is invented when there is nothing to show.
 */
function composeUnsupportedResponse(args: {
  unsupported: UnsupportedSearchData;
  fallbackConstraints?: SearchConstraints;
  params: ComposeParams;
}): StructuredResponse {
  const { unsupported, fallbackConstraints, params } = args;
  const { spentMicroUsdc, budgetCapMicroUsdc, currency, session } = params;

  const flights = session?.currentCandidates ?? [];
  const constraints = session?.searchConstraints ?? fallbackConstraints;
  if (!constraints) {
    throw new Error(
      'composeUnsupportedResponse: no constraints available for the unsupported route'
    );
  }
  const recommendation = fallbackRecommendation(flights);
  const ledgerCalls = session?.ledgerCalls ?? params.calls;

  const response: StructuredResponse = {
    summary: unsupported.message,
    constraints,
    recommendation,
    payment: {
      currency,
      cap: formatUsd(budgetCapMicroUsdc),
      spent: formatUsd(spentMicroUsdc),
      calls: buildPaymentCalls(ledgerCalls, params.enrichUnitPriceMicroUsdc),
      stoppedReason: 'completed'
    },
    flights
  };
  return StructuredResponseSchema.parse(response);
}

/**
 * The display pieces both compose paths produce: the constraints to echo, the
 * flights to show, how many of them are enriched, and the recommendation. The
 * single-shot and multi-turn paths derive these differently but converge here,
 * so the rest of compose (payment, summary, validation) is shared.
 */
interface DerivedDisplay {
  constraints: SearchConstraints | undefined;
  flights: Flight[];
  enrichedCount: number;
  recommendation: Recommendation;
}

/**
 * MULTI-TURN derivation. Display = the current search's candidates overlaid with
 * enriched memory by id (only ids in the current candidates show enriched data;
 * prior-route enriched flights stay remembered but off-screen). The enriched
 * subset is re-ranked by the LATEST constraints — this is the "change a
 * constraint → new recommendation for free" path (data already bought, no re-pay).
 */
function deriveFromSession(session: ComposeSessionView): DerivedDisplay {
  const constraints = session.searchConstraints;
  const enrichedScored = constraints
    ? scoreFlights([...session.enrichedById.values()], constraints)
    : [...session.enrichedById.values()];
  const enrichedScoredById = new Map(enrichedScored.map((f) => [f.id, f]));
  const flights = session.currentCandidates.map((c) => enrichedScoredById.get(c.id) ?? c);
  const displayedEnriched = flights.filter((f) => f.enriched);
  const recommendation =
    displayedEnriched.length > 0 && constraints
      ? pickRecommendation(displayedEnriched, constraints)
      : fallbackRecommendation(flights);
  return { constraints, flights, enrichedCount: displayedEnriched.length, recommendation };
}

/**
 * SINGLE-SHOT (legacy) derivation: everything from this run's recorded calls.
 * Enriched flights replace their candidate twins by id; the recommendation comes
 * from the last successful enrich's server pick if it is still on screen, else a
 * scored fallback over the candidates.
 */
function deriveFromCalls(calls: RecordedToolCall[]): DerivedDisplay {
  const searchOk = calls.find((c) => c.tool === SEARCH_TOOL && c.result.status === 'ok');
  const enrichOks = calls.filter((c) => c.tool === ENRICH_TOOL && c.result.status === 'ok');

  const searchCall = calls.find((c) => c.tool === SEARCH_TOOL);
  const constraints =
    (searchOk && searchOk.result.status === 'ok'
      ? constraintsFromData(searchOk.result.data)
      : undefined) ??
    (searchCall && isSearchConstraints(searchCall.input)
      ? (searchCall.input as SearchConstraints)
      : undefined);

  const candidates =
    searchOk && searchOk.result.status === 'ok' ? flightsFromData(searchOk.result.data) : [];

  const enrichedById = new Map<string, Flight>();
  let lastEnrichRecommendation: Recommendation | undefined;
  for (const c of enrichOks) {
    if (c.result.status !== 'ok') continue;
    for (const f of flightsFromData(c.result.data)) {
      enrichedById.set(f.id, f);
    }
    const rec = recommendationFromData(c.result.data);
    if (rec) lastEnrichRecommendation = rec;
  }
  const enriched = [...enrichedById.values()];
  const flights = mergeFlights(candidates, enriched);

  const recommendation =
    lastEnrichRecommendation && flights.some((f) => f.id === lastEnrichRecommendation!.flightId)
      ? lastEnrichRecommendation
      : fallbackRecommendation(flights);

  return { constraints, flights, enrichedCount: enriched.length, recommendation };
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
    enrichUnitPriceMicroUsdc,
    session
  } = params;

  // UNSUPPORTED ROUTE (rare safety net): the search guard short-circuited before
  // paying. Surface a clear "not supported" message and keep any prior-turn
  // display intact (multi-turn), without inventing a recommendation.
  const unsupported = findUnsupportedSearch(calls);
  if (unsupported) {
    return composeUnsupportedResponse({
      unsupported: unsupported.marker,
      fallbackConstraints: unsupported.constraints,
      params
    });
  }

  // Both paths produce the same display pieces; only the derivation differs.
  const derived = session ? deriveFromSession(session) : deriveFromCalls(calls);
  const { flights, enrichedCount, recommendation } = derived;
  let constraints = derived.constraints;

  const recAirline = flights.find((f) => f.id === recommendation.flightId)?.airline;

  // stoppedReason always reflects THIS turn's calls; the payment ledger is the
  // cumulative session ledger when multi-turn, else this turn's calls.
  const { stoppedReason, reasonText } = deriveStoppedReason(calls);
  const ledgerCalls = session?.ledgerCalls ?? calls;

  const payment = {
    currency,
    cap: formatUsd(budgetCapMicroUsdc),
    spent: formatUsd(spentMicroUsdc),
    calls: buildPaymentCalls(ledgerCalls, enrichUnitPriceMicroUsdc),
    stoppedReason
  };

  let summary = buildSummary({
    constraints,
    flightCount: flights.length,
    enrichedCount,
    cap: budgetCapMicroUsdc,
    recommendation,
    recAirline,
    stoppedReason,
    reasonText
  });

  // No search ran this turn (the model answered directly, refused an unsupported
  // route, or failed to emit a usable search call). Don't throw — return the
  // model's reply as the summary, or a clear retry hint if it said nothing, with
  // placeholder constraints so the UI shows a message instead of "0 options".
  if (!constraints) {
    constraints = NO_SEARCH_CONSTRAINTS;
    summary =
      params.modelText && params.modelText.trim() !== ''
        ? params.modelText.trim()
        : "I couldn't complete a flight search for that request. Please try again with " +
          'a clear origin, destination, and date (e.g. "Toronto to Dublin on the 6th, cheapest").';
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
