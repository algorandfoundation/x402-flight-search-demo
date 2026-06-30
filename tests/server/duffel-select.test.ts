import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { offerToFlight } from '../../packages/server/src/providers/duffel/mapper.js';
import {
  selectOffers,
  flightSignature
} from '../../packages/server/src/providers/duffel/select.js';
import type { DuffelOffer } from '../../packages/server/src/providers/duffel/types.js';

const offers = JSON.parse(
  readFileSync(fileURLToPath(new URL('../fixtures/duffel-search-den-bos.json', import.meta.url)), 'utf8')
) as DuffelOffer[];

const flights = offers.map(offerToFlight);

// Distinct physical flights in the fixture, computed the same way select does.
const distinctSignatures = new Set(flights.map(flightSignature));

describe('selectOffers — dedupe', () => {
  it('the fixture actually contains codeshares (more offers than distinct flights)', () => {
    expect(flights.length).toBeGreaterThan(distinctSignatures.size);
  });

  it('collapses codeshares to one per physical flight', () => {
    const selected = selectOffers(flights, 100); // cap high so only dedupe applies
    expect(selected.length).toBe(distinctSignatures.size);
    // no two selected flights share a signature
    expect(new Set(selected.map(flightSignature)).size).toBe(selected.length);
  });

  it('keeps the CHEAPEST offer among a codeshare group', () => {
    // The nonstop appears as a codeshare pair; the cheaper fare must survive.
    const nonstops = flights.filter((f) => f.stops === 0);
    expect(nonstops.length).toBeGreaterThanOrEqual(2); // codeshare pair present
    const cheapest = nonstops.reduce((a, b) =>
      Number(a.price!.amount) <= Number(b.price!.amount) ? a : b
    );
    const selected = selectOffers(flights, 100);
    const selectedNonstop = selected.filter((f) => f.stops === 0);
    expect(selectedNonstop).toHaveLength(1);
    expect(selectedNonstop[0].id).toBe(cheapest.id);
  });
});

describe('selectOffers — cap & diversity', () => {
  it('never returns more than the cap', () => {
    const selected = selectOffers(flights, 3);
    expect(selected.length).toBeLessThanOrEqual(3);
  });

  it('returns flights ordered by departure time', () => {
    const selected = selectOffers(flights, 100);
    const times = selected.map((f) => f.departureTime);
    expect([...times].sort()).toEqual(times);
  });

  it('spans the day rather than clustering on the cheapest departure', () => {
    const selected = selectOffers(flights, 3);
    const distinctTimes = new Set(selected.map((f) => f.departureTime));
    expect(distinctTimes.size).toBeGreaterThan(1);
  });
});

describe('selectOffers — priceBand terciles', () => {
  it('assigns a spread of bands over the chosen set', () => {
    const selected = selectOffers(flights, 6);
    const bands = new Set(selected.map((f) => f.priceBand));
    // with ≥3 distinct flights and a wide price range, expect low and high both present
    expect(bands.has('low')).toBe(true);
    expect(bands.has('high')).toBe(true);
  });

  it('cheapest selected flight is "low", most expensive is "high"', () => {
    const selected = selectOffers(flights, 6);
    const byPrice = [...selected].sort((a, b) => Number(a.price!.amount) - Number(b.price!.amount));
    expect(byPrice[0].priceBand).toBe('low');
    expect(byPrice[byPrice.length - 1].priceBand).toBe('high');
  });
});
