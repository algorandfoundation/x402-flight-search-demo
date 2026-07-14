import { describe, expect, it } from 'vitest';
import type { SearchConstraints, Flight } from '@x402-flight-scaffold/shared';
import {
  generateCandidates,
  enrichOffers,
  decodeOfferId
} from '@x402-flight-scaffold/generator';

const SEED = 'seed-den-bos';

// Built against the shared SearchConstraints shape. `maxStops` is required by
// SearchConstraintsSchema (see packages/shared/src/index.ts), so it is included.
const constraints: SearchConstraints = {
  origin: 'DEN',
  destination: 'BOS',
  departureDate: '2026-07-12',
  tripType: 'one-way',
  maxStops: 2,
  priorities: ['carbon', 'price', 'departure_time']
};

// The seven "cheap" fields that must be identical between a candidate and its
// enriched form (stateless consistency).
const CHEAP_FIELDS = [
  'airline',
  'flightNumbers',
  'departureTime',
  'arrivalTime',
  'durationMinutes',
  'stops',
  'priceBand'
] as const;

describe('generate: generateCandidates purity', () => {
  it('is pure: same seed -> deep-equal arrays', () => {
    const a = generateCandidates(constraints, { seed: SEED });
    const b = generateCandidates(constraints, { seed: SEED });
    expect(a).toEqual(b);
  });

  it('a different seed changes the result', () => {
    const a = generateCandidates(constraints, { seed: SEED });
    const c = generateCandidates(constraints, { seed: 'other-seed' });
    expect(a).not.toEqual(c);
  });
});

describe('generate: realistic fares + airline pool', () => {
  it('enriched fares are 2-decimal strings in a realistic range', () => {
    const candidates = generateCandidates(constraints, { seed: SEED });
    const enriched = enrichOffers(
      candidates.map((c: Flight) => c.id),
      { seed: SEED }
    );
    for (const f of enriched) {
      expect(f.price).not.toBeNull();
      // Exactly two decimal places.
      expect(f.price!.amount).toMatch(/^\d+\.\d{2}$/);
      const usd = Number(f.price!.amount);
      // DEN→BOS economy one-way: plausibly tens-to-hundreds of dollars, never $8.
      expect(usd).toBeGreaterThan(120);
      expect(usd).toBeLessThan(900);
    }
  });

  it('draws airlines only from the updated pool (US + Canada + Europe)', () => {
    const allowed = new Set([
      'United Airlines',
      'JetBlue Airways',
      'Air Canada',
      'Lufthansa',
      'Aer Lingus'
    ]);
    const candidates = generateCandidates(constraints, { seed: SEED });
    for (const c of candidates) {
      expect(allowed.has(c.airline)).toBe(true);
    }
  });
});

describe('generate: candidate shape', () => {
  it('candidates are unenriched with null price/carbon and parseable ids', () => {
    const candidates = generateCandidates(constraints, { seed: SEED });
    expect(candidates.length).toBeGreaterThan(0);
    for (const c of candidates) {
      expect(c.enriched).toBe(false);
      expect(c.price).toBeNull();
      expect(c.carbon).toBeNull();
      // id parses cleanly via decodeOfferId
      expect(() => decodeOfferId(c.id)).not.toThrow();
    }
  });
});

describe('generate: stateless consistency (key invariant)', () => {
  it('enrichOffers([id]) preserves the cheap fields and fills the expensive ones', () => {
    const candidates = generateCandidates(constraints, { seed: SEED });
    const original = candidates[0];

    const enriched = enrichOffers([original.id], { seed: SEED });
    expect(enriched.length).toBe(1);
    const flight = enriched[0];

    // Same offer id.
    expect(flight.id).toBe(original.id);

    // The seven cheap fields are EXACTLY equal to the original candidate's.
    for (const field of CHEAP_FIELDS) {
      expect(flight[field]).toEqual(original[field]);
    }

    // Expensive fields are now populated.
    expect(flight.enriched).toBe(true);
    expect(flight.price).not.toBeNull();
    expect(flight.carbon).not.toBeNull();
    expect(flight.carbon?.estimated).toBe(true);
  });

  it('enrichOffers is pure: same seed -> deep-equal', () => {
    const candidates = generateCandidates(constraints, { seed: SEED });
    const id = candidates[0].id;
    const a = enrichOffers([id], { seed: SEED });
    const b = enrichOffers([id], { seed: SEED });
    expect(a).toEqual(b);
  });
});
