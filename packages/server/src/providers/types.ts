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
 * populated. `searchIntentId` ties an enrich call back to its originating search
 * — the mock ignores it (it re-derives offers from the id), but a live provider
 * uses it to look up the offers it cached at search time.
 */

import type { Flight, SearchConstraints } from '@x402-flight-scaffold/shared';

export interface FlightProvider {
  search(searchIntentId: string, constraints: SearchConstraints): Promise<Flight[]>;
  enrich(searchIntentId: string, offerIds: string[]): Promise<Flight[]>;
}
