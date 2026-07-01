/**
 * The flight-data provider seam.
 *
 * The resource-server handlers don't care WHERE flight offers come from — a
 * deterministic local generator (MockProvider) or a live API (DuffelProvider).
 * Both implement this interface; `resolveProvider` picks one from config. This
 * is what lets the x402 payment flow stay identical regardless of data source.
 *
 * `search` returns the CHEAP view (price/carbon null, enriched=false, but a
 * meaningful priceBand). `enrich` returns the same offers with price + carbon
 * populated. `searchIntentId` is passed for context/logging but is NOT used to
 * correlate enrich with search: the agent generates a fresh id per tool call, so
 * both providers key on the offer id alone (the mock re-derives from it; Duffel
 * looks it up in an offer-id cache).
 */

import type { Flight, SearchConstraints } from '@x402-flight-scaffold/shared';

// ═══ DEMO POINT 7 — the payment-agnostic seam (see DEMO_WALKTHROUGH.md §6) ═══
// The whole x402 payment flow is IDENTICAL whether flights come from the
// deterministic mock or the live Duffel API — both implement this interface.
// Payments and the data source stay cleanly separated: swap real inventory in
// without touching a line of payment code.
export interface FlightProvider {
  search(searchIntentId: string, constraints: SearchConstraints): Promise<Flight[]>;
  enrich(searchIntentId: string, offerIds: string[]): Promise<Flight[]>;
}
