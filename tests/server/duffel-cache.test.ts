import { describe, expect, it } from 'vitest';
import { SearchCache } from '../../packages/server/src/providers/duffel/cache.js';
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

describe('SearchCache', () => {
  it('returns a cached offer by (searchIntentId, offerId)', () => {
    const cache = new SearchCache();
    cache.set('intent_a', [flight('off_1'), flight('off_2')]);
    expect(cache.get('intent_a', 'off_1')?.id).toBe('off_1');
    expect(cache.get('intent_a', 'off_2')?.id).toBe('off_2');
  });

  it('misses on unknown searchIntentId or unknown offerId', () => {
    const cache = new SearchCache();
    cache.set('intent_a', [flight('off_1')]);
    expect(cache.get('intent_b', 'off_1')).toBeUndefined(); // wrong intent
    expect(cache.get('intent_a', 'off_x')).toBeUndefined(); // wrong id
  });

  it('scopes ids by searchIntentId (no cross-search collision)', () => {
    const cache = new SearchCache();
    cache.set('intent_a', [flight('off_1')]);
    cache.set('intent_b', [flight('off_1')]);
    // same id, different intents — each resolves within its own scope
    expect(cache.get('intent_a', 'off_1')?.id).toBe('off_1');
    expect(cache.get('intent_b', 'off_1')?.id).toBe('off_1');
  });

  it('expires entries after the TTL (injected clock)', () => {
    let t = 0;
    const cache = new SearchCache({ ttlMs: 1000, now: () => t });
    cache.set('intent_a', [flight('off_1')]);
    t = 500;
    expect(cache.get('intent_a', 'off_1')?.id).toBe('off_1'); // within TTL
    t = 1500;
    expect(cache.get('intent_a', 'off_1')).toBeUndefined(); // expired
  });

  it("caps TTL at the offer's expires_at when sooner", () => {
    let t = 0;
    const cache = new SearchCache({ ttlMs: 10_000, now: () => t });
    cache.set('intent_a', [flight('off_1')], 300); // Duffel offer expires at t=300
    t = 400;
    expect(cache.get('intent_a', 'off_1')).toBeUndefined();
  });

  it('evicts the oldest entry past maxEntries', () => {
    const cache = new SearchCache({ maxEntries: 2 });
    cache.set('intent_1', [flight('off_1')]);
    cache.set('intent_2', [flight('off_2')]);
    cache.set('intent_3', [flight('off_3')]); // evicts intent_1
    expect(cache.get('intent_1', 'off_1')).toBeUndefined();
    expect(cache.get('intent_2', 'off_2')?.id).toBe('off_2');
    expect(cache.get('intent_3', 'off_3')?.id).toBe('off_3');
  });
});
