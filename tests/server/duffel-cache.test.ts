import { describe, expect, it } from 'vitest';
import { OfferCache } from '../../packages/server/src/providers/duffel/cache.js';
import type { Flight } from '@x402-flight-scaffold/shared';

function flight(id: string): Flight {
  return {
    id,
    airline: 'Test Air',
    flightNumbers: ['TT 1'],
    departureAirport: 'DEN',
    arrivalAirport: 'BOS',
    departureTime: '08:00',
    arrivalTime: '11:00',
    durationMinutes: 180,
    stops: 0,
    priceBand: 'low',
    enriched: true,
    price: { amount: '199.00', currency: 'USD' },
    carbon: { kgCo2e: 180, label: 'low', estimated: true },
    score: 0,
    badges: [],
    explanation: ''
  };
}

describe('OfferCache', () => {
  it('returns a cached offer by id', () => {
    const cache = new OfferCache();
    cache.set([flight('off_1'), flight('off_2')]);
    expect(cache.get('off_1')?.id).toBe('off_1');
    expect(cache.get('off_2')?.id).toBe('off_2');
  });

  it('misses on an unknown offer id', () => {
    const cache = new OfferCache();
    cache.set([flight('off_1')]);
    expect(cache.get('off_x')).toBeUndefined();
  });

  it('is independent of searchIntentId — offers from different searches both resolve', () => {
    // Mirrors the real flow: the agent uses a fresh searchIntentId per call, so
    // enrich must work off the offer id alone, regardless of which search cached it.
    const cache = new OfferCache();
    cache.set([flight('off_a')]); // "search 1"
    cache.set([flight('off_b')]); // "search 2"
    expect(cache.get('off_a')?.id).toBe('off_a');
    expect(cache.get('off_b')?.id).toBe('off_b');
  });

  it('expires entries after the TTL (injected clock)', () => {
    let t = 0;
    const cache = new OfferCache({ ttlMs: 1000, now: () => t });
    cache.set([flight('off_1')]);
    t = 500;
    expect(cache.get('off_1')?.id).toBe('off_1'); // within TTL
    t = 1500;
    expect(cache.get('off_1')).toBeUndefined(); // expired
  });

  it("caps TTL at the offer's expires_at when sooner", () => {
    let t = 0;
    const cache = new OfferCache({ ttlMs: 10_000, now: () => t });
    cache.set([flight('off_1')], new Map([['off_1', 300]])); // Duffel expires at t=300
    t = 400;
    expect(cache.get('off_1')).toBeUndefined();
  });

  it('evicts the oldest entry past maxEntries', () => {
    const cache = new OfferCache({ maxEntries: 2 });
    cache.set([flight('off_1')]);
    cache.set([flight('off_2')]);
    cache.set([flight('off_3')]); // evicts off_1
    expect(cache.get('off_1')).toBeUndefined();
    expect(cache.get('off_2')?.id).toBe('off_2');
    expect(cache.get('off_3')?.id).toBe('off_3');
  });
});
