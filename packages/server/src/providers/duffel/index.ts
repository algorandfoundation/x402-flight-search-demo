/**
 * DuffelProvider — the live flight-data provider. Composes the leaf modules:
 *   search:  client.searchOffers -> mapper -> select -> cache(full) -> cheap view
 *   enrich:  cache lookup by (searchIntentId, offerId)
 *
 * Duffel prices offers in one call, so `search` does the single upstream call,
 * caches the fully-enriched selected offers, and returns the cheap projection
 * (price/carbon hidden). `enrich` never calls Duffel again — it reads the cache.
 * A miss (TTL/expiry/eviction/restart, or an unknown id) raises
 * OffersExpiredError, which the handler maps to a 409 "search again".
 */

import type { Flight, SearchConstraints } from '@x402-flight-scaffold/shared';
import type { FlightProvider } from '../types.js';
import { searchOffers, type DuffelClientOpts } from './client.js';
import { offerToFlight } from './mapper.js';
import { selectOffers, DEFAULT_CAP } from './select.js';
import { OfferCache } from './cache.js';
import type { DuffelOffer } from './types.js';

export class OffersExpiredError extends Error {
  readonly status = 409;
  constructor(message = 'offers expired or unknown for this search — please search again') {
    super(message);
    this.name = 'OffersExpiredError';
  }
}

export interface DuffelProviderOpts {
  token: string;
  baseUrl?: string;
  version?: string;
  cap?: number;
  cacheTtlMs?: number;
  /** Injectable for tests; defaults to global fetch (via the client). */
  fetchImpl?: typeof fetch;
}

/** Hide the expensive fields, keep the cheap view (incl. the relative priceBand). */
function toCheapView(f: Flight): Flight {
  return { ...f, enriched: false, price: null, carbon: null };
}

/** Map of offerId -> Duffel `expires_at` (ms), for the offers we're caching. */
function expiryById(offers: DuffelOffer[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const o of offers) {
    if (!o.expires_at) continue;
    const ms = Date.parse(o.expires_at);
    if (Number.isFinite(ms)) out.set(o.id, ms);
  }
  return out;
}

export class DuffelProvider implements FlightProvider {
  private readonly cache: OfferCache;
  private readonly cap: number;
  private readonly clientOpts: DuffelClientOpts;

  constructor(opts: DuffelProviderOpts) {
    this.cap = opts.cap ?? DEFAULT_CAP;
    this.cache = new OfferCache({ ttlMs: opts.cacheTtlMs });
    this.clientOpts = {
      token: opts.token,
      baseUrl: opts.baseUrl,
      version: opts.version,
      fetchImpl: opts.fetchImpl
    };
  }

  // searchIntentId is unused: the agent generates a fresh one per tool call, so
  // search and enrich never share it. The cache keys by globally-unique offer id.
  async search(_searchIntentId: string, constraints: SearchConstraints): Promise<Flight[]> {
    const offers = await searchOffers(
      {
        from: constraints.origin,
        to: constraints.destination,
        date: constraints.departureDate,
        maxConnections: constraints.maxStops
      },
      this.clientOpts
    );

    const selected = selectOffers(offers.map(offerToFlight), this.cap);
    this.cache.set(selected, expiryById(offers));
    return selected.map(toCheapView);
  }

  async enrich(_searchIntentId: string, offerIds: string[]): Promise<Flight[]> {
    const out: Flight[] = [];
    for (const id of offerIds) {
      const hit = this.cache.get(id);
      if (!hit) throw new OffersExpiredError();
      out.push(hit);
    }
    return out;
  }
}
