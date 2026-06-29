import { describe, expect, it } from 'vitest';
import type { Flight, SearchConstraints } from '@x402-flight-scaffold/shared';
import { usdToMicro } from '@x402-flight-scaffold/shared';
import {
  generateCandidates,
  enrichOffers,
  scoreFlights,
  pickRecommendation
} from '@x402-flight-scaffold/generator';

const SEED = 'seed-den-bos';

const constraints: SearchConstraints = {
  origin: 'DEN',
  destination: 'BOS',
  departureDate: '2026-07-12',
  tripType: 'one-way',
  maxStops: 2,
  priorities: ['carbon', 'price', 'departure_time']
};

// Build a realistic enriched Flight[] to score: generate candidates, then
// enrich them all so scoring runs against real data.
function buildEnriched(): Flight[] {
  const candidates = generateCandidates(constraints, { seed: SEED });
  const ids = candidates.map((c) => c.id);
  return enrichOffers(ids, { seed: SEED });
}

describe('score: scoreFlights', () => {
  it('gives every nonstop (stops===0) flight the "nonstop" badge', () => {
    const scored = scoreFlights(buildEnriched(), constraints);
    const nonstops = scored.filter((f) => f.stops === 0);
    // Guard against a vacuous pass: the SEED fixture must contain >=1 nonstop so
    // the badge rule is actually exercised. If a seed change drops all nonstops,
    // this fails meaningfully (pick a seed with a nonstop) rather than passing on
    // an empty loop.
    expect(nonstops.length).toBeGreaterThan(0);
    for (const f of nonstops) {
      expect(f.badges).toContain('nonstop');
    }
  });

  it('produces scores within [0, 100]', () => {
    const scored = scoreFlights(buildEnriched(), constraints);
    expect(scored.length).toBeGreaterThan(0);
    for (const f of scored) {
      expect(f.score).toBeGreaterThanOrEqual(0);
      expect(f.score).toBeLessThanOrEqual(100);
    }
  });

  it('is deterministic: scoring the same input twice yields identical scores', () => {
    const input = buildEnriched();
    const a = scoreFlights(input, constraints).map((f) => f.score);
    const b = scoreFlights(input, constraints).map((f) => f.score);
    expect(a).toEqual(b);
  });
});

describe('score: directional priorities (e.g. "most expensive")', () => {
  const priceUsd = (f: Flight): number => Number(usdToMicro(f.price!.amount));

  it("price_desc recommends the MOST expensive; price recommends the cheapest", () => {
    const enriched = buildEnriched();
    const prices = enriched.map(priceUsd);

    const asc = pickRecommendation(enriched, { ...constraints, priorities: ['price'] });
    const desc = pickRecommendation(enriched, { ...constraints, priorities: ['price_desc'] });

    expect(priceUsd(enriched.find((f) => f.id === asc.flightId)!)).toBe(Math.min(...prices));
    expect(priceUsd(enriched.find((f) => f.id === desc.flightId)!)).toBe(Math.max(...prices));
    expect(asc.flightId).not.toBe(desc.flightId);
  });

  it("the most-expensive pick's explanation reflects the direction, not 'cheap'", () => {
    const scored = scoreFlights(buildEnriched(), { ...constraints, priorities: ['price_desc'] });
    const dearest = scored.reduce((a, b) => (priceUsd(b) > priceUsd(a) ? b : a));
    expect(dearest.score).toBe(100); // top by the sole desc-price criterion
    expect(dearest.explanation).toMatch(/price \(highest\)/);
  });

  it("the 'most_expensive' alias works too", () => {
    const enriched = buildEnriched();
    const rec = pickRecommendation(enriched, { ...constraints, priorities: ['most_expensive'] });
    expect(priceUsd(enriched.find((f) => f.id === rec.flightId)!)).toBe(
      Math.max(...enriched.map(priceUsd))
    );
  });
});

describe('score: pickRecommendation', () => {
  it('returns a {flightId, reason} whose flightId is in the input and has the max score', () => {
    const scored = scoreFlights(buildEnriched(), constraints);
    const rec = pickRecommendation(scored, constraints);

    expect(typeof rec.flightId).toBe('string');
    expect(typeof rec.reason).toBe('string');

    const ids = scored.map((f) => f.id);
    expect(ids).toContain(rec.flightId);

    const maxScore = Math.max(...scored.map((f) => f.score));
    const picked = scored.find((f) => f.id === rec.flightId)!;
    expect(picked.score).toBe(maxScore);
  });

  it('prefers the enriched flight on a score tie', () => {
    // Hand-construct two flights that score IDENTICALLY (a genuine tie) and
    // differ only in `enriched`. The recommendation must then prefer the
    // enriched one. The two flights share every score-affecting cheap field;
    // the enriched flight's confirmed price/carbon are chosen so they yield the
    // same goodness as the unenriched flight's proxy (i.e. all costs equal ->
    // every criterion is a tie -> identical score), making this robust whether
    // pickRecommendation reads `.score` or recomputes from raw fields.
    const base: Omit<Flight, 'id' | 'enriched' | 'price' | 'carbon'> = {
      airline: 'UA',
      flightNumbers: ['UA100'],
      departureAirport: 'DEN',
      arrivalAirport: 'BOS',
      // "HH:MM" departure form (the scorer parses on ':').
      departureTime: '08:00',
      arrivalTime: '13:30',
      durationMinutes: 210,
      stops: 0,
      priceBand: 'medium',
      score: 80,
      badges: ['nonstop'],
      explanation: ''
    };
    const unenriched: Flight = {
      ...base,
      id: 'opt_DEN-BOS-20260712-0',
      enriched: false,
      price: null,
      carbon: null
    };
    const enriched: Flight = {
      ...base,
      id: 'opt_DEN-BOS-20260712-1',
      enriched: true,
      // Mirror the unenriched proxies so neither flight wins on any criterion.
      price: { amount: '20', currency: 'USD' },
      carbon: { kgCo2e: 210, label: 'medium', estimated: true }
    };

    const rec = pickRecommendation([unenriched, enriched], constraints);
    expect(rec.flightId).toBe(enriched.id);
  });
});
