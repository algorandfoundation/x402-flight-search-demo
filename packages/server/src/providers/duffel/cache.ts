/**
 * Offer cache bridging the cheap /search and expensive /enrich calls. Duffel
 * prices offers in one call, so search caches the full (enriched) offers; enrich
 * is a local lookup — no second upstream call, no double Duffel cost.
 *
 * Keyed by OFFER ID, not searchIntentId: Duffel offer ids (`off_…`) are globally
 * unique, and — critically — the agent generates a fresh searchIntentId for each
 * tool call, so search and enrich never share one. Keying by offer id makes
 * enrich independent of that (mirroring the mock, which needs only the id).
 *
 * In-memory only: a restart, TTL expiry, or eviction makes enrich a clean miss
 * → the provider raises "offers expired" → 409. Clock is injectable for tests.
 */

import type { Flight } from '@x402-flight-scaffold/shared';

export interface OfferCacheOpts {
  ttlMs?: number;
  maxEntries?: number;
  now?: () => number;
}

interface Entry {
  expiresAt: number;
  flight: Flight;
}

const DEFAULT_TTL_MS = 10 * 60_000; // 10 minutes
const DEFAULT_MAX_ENTRIES = 2000;

export class OfferCache {
  private readonly store = new Map<string, Entry>();
  private readonly ttlMs: number;
  private readonly maxEntries: number;
  private readonly now: () => number;

  constructor(opts: OfferCacheOpts = {}) {
    this.ttlMs = opts.ttlMs ?? DEFAULT_TTL_MS;
    this.maxEntries = opts.maxEntries ?? DEFAULT_MAX_ENTRIES;
    this.now = opts.now ?? Date.now;
  }

  /**
   * Cache a batch of enriched offers. `expiresAtById` (each offer's Duffel
   * `expires_at`, ms) caps that offer's TTL so we never serve one Duffel expired.
   */
  set(flights: Flight[], expiresAtById?: Map<string, number>): void {
    const base = this.now() + this.ttlMs;
    for (const flight of flights) {
      const offerExp = expiresAtById?.get(flight.id);
      const expiresAt = offerExp != null ? Math.min(base, offerExp) : base;
      // Re-insert at the tail so eviction order is insertion-recency.
      this.store.delete(flight.id);
      this.store.set(flight.id, { expiresAt, flight });
    }
    this.evictIfNeeded();
  }

  /** Look up one cached offer. Returns undefined on unknown/expired ids. */
  get(offerId: string): Flight | undefined {
    const entry = this.store.get(offerId);
    if (!entry) return undefined;
    if (entry.expiresAt <= this.now()) {
      this.store.delete(offerId);
      return undefined;
    }
    return entry.flight;
  }

  private evictIfNeeded(): void {
    while (this.store.size > this.maxEntries) {
      const oldest = this.store.keys().next().value as string | undefined;
      if (oldest === undefined) break;
      this.store.delete(oldest);
    }
  }
}
