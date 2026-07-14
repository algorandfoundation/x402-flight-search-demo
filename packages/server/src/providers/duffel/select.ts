/**
 * Offer selection for the Duffel path. A single route returns far more offers
 * than the demo should show (DEN→BOS = 7 distinct flights sold as ~21 codeshare
 * offers), so we:
 *   1. dedupe codeshares — keep the cheapest offer per physical flight;
 *   2. cap to a handful, spread across the day (not just cheapest-N, which would
 *      cluster on one departure);
 *   3. assign priceBand by terciles over the CHOSEN set (a single offer can't
 *      know its band — it's relative).
 *
 * Pure and deterministic given the input flights.
 */

import type { Flight, PriceBand } from '@x402-flight-scaffold/shared';

export const DEFAULT_CAP = 6;

/**
 * Physical-flight identity. Codeshares share schedule + routing but differ in
 * marketing carrier / flight number, so the signature deliberately excludes
 * those: same route, same times, same duration, same stop count = same flight.
 */
export function flightSignature(f: Flight): string {
  return `${f.departureAirport}-${f.arrivalAirport}|${f.departureTime}|${f.arrivalTime}|${f.durationMinutes}|${f.stops}`;
}

function priceNum(f: Flight): number {
  return Number(f.price?.amount ?? Number.POSITIVE_INFINITY);
}

/** Pick `k` items evenly spaced across `arr` (assumes arr already ordered). */
function pickEvenlySpaced<T>(arr: T[], k: number): T[] {
  if (k >= arr.length) return arr;
  const out: T[] = [];
  const seen = new Set<number>();
  for (let i = 0; i < k; i++) {
    const idx = Math.round((i * (arr.length - 1)) / (k - 1));
    if (!seen.has(idx)) {
      seen.add(idx);
      out.push(arr[idx]);
    }
  }
  return out;
}

/** Assign priceBand by rank terciles over the set (even low/medium/high split). */
function assignPriceBands(flights: Flight[]): Flight[] {
  const n = flights.length;
  const ranked = [...flights].sort((a, b) => priceNum(a) - priceNum(b));
  const bandByIndex = (rank: number): PriceBand =>
    rank < n / 3 ? 'low' : rank < (2 * n) / 3 ? 'medium' : 'high';
  const bandById = new Map<string, PriceBand>(ranked.map((f, i) => [f.id, bandByIndex(i)]));
  return flights.map((f) => ({ ...f, priceBand: bandById.get(f.id) ?? f.priceBand }));
}

/**
 * Dedupe codeshares, cap to `cap` flights spread across the day, and assign
 * relative priceBands. Returns new Flight objects (input not mutated), ordered
 * by departure time.
 */
export function selectOffers(flights: Flight[], cap: number = DEFAULT_CAP): Flight[] {
  if (flights.length === 0) return [];

  // 1. dedupe: cheapest offer per physical flight
  const bySig = new Map<string, Flight>();
  for (const f of flights) {
    const sig = flightSignature(f);
    const existing = bySig.get(sig);
    if (!existing || priceNum(f) < priceNum(existing)) bySig.set(sig, f);
  }

  // 2. order by departure time (tie-break cheaper first), then cap with spread
  const distinct = [...bySig.values()].sort(
    (a, b) => a.departureTime.localeCompare(b.departureTime) || priceNum(a) - priceNum(b)
  );
  const chosen = pickEvenlySpaced(distinct, cap);

  // 3. priceBand terciles over the chosen set
  return assignPriceBands(chosen);
}
