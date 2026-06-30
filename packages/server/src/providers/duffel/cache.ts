/**
 * Per-search offer cache. Duffel prices offers in one call, but the demo splits
 * payment into a cheap /search and an expensive /enrich. So search caches the
 * full (enriched) offers under its `searchIntentId`; enrich is a local lookup —
 * no second upstream call, no double Duffel cost.
 *
 * Scoped by searchIntentId so two searches for the same route/date don't collide
 * on offer ids. In-memory only: a server restart (or TTL/expiry/eviction) makes
 * enrich a clean cache miss → the provider raises an "offers expired" error that
 * the handler turns into a 409. The clock is injectable for deterministic tests.
 */

import type { Flight } from '@x402-flight-scaffold/shared';

export interface SearchCacheOpts {
  ttlMs?: number;
  maxEntries?: number;
  now?: () => number;
}

interface Entry {
  expiresAt: number;
  byId: Map<string, Flight>;
}

const DEFAULT_TTL_MS = 10 * 60_000; // 10 minutes
const DEFAULT_MAX_ENTRIES = 500;

export class SearchCache {
  private readonly store = new Map<string, Entry>();
  private readonly ttlMs: number;
  private readonly maxEntries: number;
  private readonly now: () => number;

  constructor(opts: SearchCacheOpts = {}) {
    this.ttlMs = opts.ttlMs ?? DEFAULT_TTL_MS;
    this.maxEntries = opts.maxEntries ?? DEFAULT_MAX_ENTRIES;
    this.now = opts.now ?? Date.now;
  }

  /**
   * Cache a search's offers. `offerExpiresAtMs` (the earliest Duffel
   * `expires_at`) caps the TTL so we never serve an offer Duffel has expired.
   */
  set(searchIntentId: string, flights: Flight[], offerExpiresAtMs?: number): void {
    const expiresAt =
      offerExpiresAtMs != null
        ? Math.min(this.now() + this.ttlMs, offerExpiresAtMs)
        : this.now() + this.ttlMs;
    const byId = new Map(flights.map((f) => [f.id, f]));
    // Re-insert at the tail so eviction order is insertion-recency.
    this.store.delete(searchIntentId);
    this.store.set(searchIntentId, { expiresAt, byId });
    this.evictIfNeeded();
  }

  /** Look up one cached offer. Returns undefined on unknown/expired entries. */
  get(searchIntentId: string, offerId: string): Flight | undefined {
    const entry = this.store.get(searchIntentId);
    if (!entry) return undefined;
    if (entry.expiresAt <= this.now()) {
      this.store.delete(searchIntentId);
      return undefined;
    }
    return entry.byId.get(offerId);
  }

  private evictIfNeeded(): void {
    while (this.store.size > this.maxEntries) {
      const oldest = this.store.keys().next().value as string | undefined;
      if (oldest === undefined) break;
      this.store.delete(oldest);
    }
  }
}
