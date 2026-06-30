import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  offerToFlight,
  hhmm,
  iso8601DurationToMinutes
} from '../../packages/server/src/providers/duffel/mapper.js';
import type { DuffelOffer } from '../../packages/server/src/providers/duffel/types.js';

/**
 * Hermetic mapper tests. Pure-helper cases use literals (timezone trap, duration
 * parsing); offerToFlight is cross-checked against the REAL captured fixture
 * (tests/fixtures/duffel-search-den-bos.json) — a codeshare pair + distinct
 * flights, nonstop + connections, $124–$720, with null segment distances on the
 * connections (exercises the great-circle carbon fallback).
 */

const offers = JSON.parse(
  readFileSync(fileURLToPath(new URL('../fixtures/duffel-search-den-bos.json', import.meta.url)), 'utf8')
) as DuffelOffer[];

describe('hhmm', () => {
  it('slices HH:MM from an offset-less ISO timestamp (no timezone shift)', () => {
    expect(hhmm('2026-07-30T22:27:00')).toBe('22:27');
    // A pre-dawn time would shift to the previous/next day under `new Date()` in
    // many runner timezones — slicing must keep it exact.
    expect(hhmm('2026-01-01T00:30:00')).toBe('00:30');
  });

  it('returns "" for unexpected input', () => {
    expect(hhmm('garbage')).toBe('');
  });
});

describe('iso8601DurationToMinutes', () => {
  it('parses PT#H#M / PT#H / PT#M', () => {
    expect(iso8601DurationToMinutes('PT4H20M')).toBe(260);
    expect(iso8601DurationToMinutes('PT9H4M')).toBe(544);
    expect(iso8601DurationToMinutes('PT9H')).toBe(540);
    expect(iso8601DurationToMinutes('PT45M')).toBe(45);
  });

  it('returns 0 for malformed durations', () => {
    expect(iso8601DurationToMinutes('4h20m')).toBe(0);
    expect(iso8601DurationToMinutes('')).toBe(0);
  });
});

describe('offerToFlight (against real fixture)', () => {
  it('the fixture has the variety the tests rely on', () => {
    expect(offers.length).toBeGreaterThanOrEqual(4);
    expect(offers.some((o) => o.slices[0].segments.length === 1)).toBe(true); // a nonstop
    expect(offers.some((o) => o.slices[0].segments.length > 1)).toBe(true); // a connection
    // at least one connection has null segment distances (carbon fallback path)
    expect(
      offers.some(
        (o) => o.slices[0].segments.length > 1 && o.slices[0].segments.every((s) => s.distance == null)
      )
    ).toBe(true);
  });

  it('maps every offer to a well-formed Flight', () => {
    for (const offer of offers) {
      const f = offerToFlight(offer);
      const segs = offer.slices[0].segments;

      expect(f.id).toBe(offer.id);
      expect(f.airline).toBe(offer.owner.name);
      expect(f.departureAirport).toBe(offer.slices[0].origin.iata_code);
      expect(f.arrivalAirport).toBe(offer.slices[0].destination.iata_code);

      // flight numbers: one per leg, "IATA number"
      expect(f.flightNumbers).toHaveLength(segs.length);
      expect(f.flightNumbers[0]).toMatch(/^[A-Z0-9]{2} \S+$/);

      // times are HH:MM and consistent with the raw segments (no TZ shift)
      expect(f.departureTime).toMatch(/^\d{2}:\d{2}$/);
      expect(f.arrivalTime).toMatch(/^\d{2}:\d{2}$/);
      expect(f.departureTime).toBe(hhmm(segs[0].departing_at));
      expect(f.arrivalTime).toBe(hhmm(segs[segs.length - 1].arriving_at));

      expect(f.durationMinutes).toBeGreaterThan(0);
      expect(f.stops).toBe(segs.length - 1);

      // price passes through verbatim
      expect(f.price).toEqual({ amount: offer.total_amount, currency: offer.total_currency });

      // carbon is always computed locally (estimated), finite and positive —
      // including connections whose segment distances are null.
      expect(f.carbon).not.toBeNull();
      expect(f.carbon?.estimated).toBe(true);
      expect(Number.isFinite(f.carbon?.kgCo2e)).toBe(true);
      expect(f.carbon!.kgCo2e).toBeGreaterThan(0);

      expect(f.enriched).toBe(true);
    }
  });

  it('carbon stays finite on a connection with null segment distances (haversine fallback)', () => {
    const connection = offers.find(
      (o) => o.slices[0].segments.length > 1 && o.slices[0].segments.every((s) => s.distance == null)
    )!;
    const f = offerToFlight(connection);
    expect(Number.isFinite(f.carbon?.kgCo2e)).toBe(true);
    expect(f.carbon!.kgCo2e).toBeGreaterThan(0);
  });
});
