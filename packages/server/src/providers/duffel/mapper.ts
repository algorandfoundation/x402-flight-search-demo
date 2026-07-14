/**
 * Pure mapping from a Duffel offer onto our `Flight` shape. No I/O, no clock —
 * fully deterministic given an offer, so it is fixture-testable.
 *
 * Two correctness traps handled here:
 *  - Duffel timestamps are naive-local with NO offset ("2026-07-30T22:27:00").
 *    We slice the "HH:MM" substring rather than `new Date()`, which would
 *    reinterpret the time in the runner's timezone and shift the hour.
 *  - `segment.distance` is frequently null in test data, so carbon distance
 *    falls back to the great-circle origin→destination distance.
 */

import type { Flight } from '@x402-flight-scaffold/shared';
import { haversineKm } from '../../generator/geo.js';
import { carbonLabel, estimateCarbonKg } from '../../generator/carbon.js';
import type { DuffelOffer, DuffelSlice } from './types.js';

/** "2026-07-30T22:27:00" -> "22:27". Returns "" for anything unexpected. */
export function hhmm(iso: string): string {
  const m = /T(\d{2}:\d{2})/.exec(iso);
  return m ? m[1] : '';
}

/** ISO 8601 duration "PT4H20M" / "PT45M" / "PT9H" -> minutes. */
export function iso8601DurationToMinutes(duration: string): number {
  const m = /^PT(?:(\d+)H)?(?:(\d+)M)?$/.exec(duration);
  if (!m) return 0;
  const hours = m[1] ? Number(m[1]) : 0;
  const mins = m[2] ? Number(m[2]) : 0;
  return hours * 60 + mins;
}

/** Great-circle distance, or null if either airport is outside our geo table. */
function greatCircleOrNull(a: string, b: string): number | null {
  try {
    return haversineKm(a, b);
  } catch {
    return null;
  }
}

/**
 * Carbon distance for an offer, never throws:
 *   1. sum of per-segment `distance` when ALL segments report it;
 *   2. else great-circle between the slice endpoints;
 *   3. else (an airport Duffel returned isn't in our small geo table, e.g. PAE
 *      for a Seattle search) estimate from block time (~700 km/h effective).
 * The connection penalty lives in estimateCarbonKg's stops factor.
 */
function carbonDistanceKm(slice: DuffelSlice, durationMinutes: number): number {
  const segs = slice.segments;
  const parsed = segs.map((s) => (s.distance != null ? Number(s.distance) : NaN));
  if (parsed.length > 0 && parsed.every((d) => Number.isFinite(d) && d > 0)) {
    return parsed.reduce((a, b) => a + b, 0);
  }
  const greatCircle = greatCircleOrNull(slice.origin.iata_code, slice.destination.iata_code);
  if (greatCircle != null) return greatCircle;
  return Math.max(150, Math.round((durationMinutes / 60) * 700));
}

/**
 * Map one Duffel offer to a fully-populated `Flight` (price + carbon present,
 * `enriched: true`). `priceBand` is a neutral placeholder here; the selection
 * step assigns the real band by ranking the chosen set (it can't be known from a
 * single offer). Scoring fields (score/badges/explanation) are left to the
 * scoring core in the handler.
 */
export function offerToFlight(offer: DuffelOffer): Flight {
  const slice = offer.slices[0];
  const segs = slice.segments;
  const lastSeg = segs[segs.length - 1];
  const stops = segs.length - 1;
  const durationMinutes = iso8601DurationToMinutes(slice.duration);

  const kgCo2e = estimateCarbonKg({
    distanceKm: carbonDistanceKm(slice, durationMinutes),
    airline: offer.owner.name,
    stops
  });

  return {
    id: offer.id,
    airline: offer.owner.name,
    flightNumbers: segs.map(
      (s) => `${s.marketing_carrier.iata_code} ${s.marketing_carrier_flight_number}`
    ),
    departureAirport: slice.origin.iata_code,
    arrivalAirport: slice.destination.iata_code,
    departureTime: hhmm(segs[0].departing_at),
    arrivalTime: hhmm(lastSeg.arriving_at),
    durationMinutes,
    stops,
    priceBand: 'medium', // placeholder; selection assigns the real band per set
    enriched: true,
    price: { amount: offer.total_amount, currency: offer.total_currency },
    carbon: { kgCo2e, label: carbonLabel(kgCo2e), estimated: true },
    score: 0,
    badges: [],
    explanation: ''
  } satisfies Flight;
}
