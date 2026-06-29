/**
 * Deterministic flight-candidate generation and enrichment.
 *
 * CRITICAL INVARIANT: a candidate's "cheap" fields (airline, flightNumbers,
 * departure/arrival times, stops, durationMinutes, priceBand) depend ONLY on
 * the seed plus origin + dest + departureDate + index. They never depend on any
 * other SearchConstraints field. This is what lets `enrichOffers` — which only
 * has the offer id — reproduce exactly the same cheap fields that
 * `generateCandidates` produced. Both paths funnel through `buildCandidate`.
 */

import type { Flight, PriceBand, CarbonLabel, SearchConstraints } from '@x402-flight-scaffold/shared';
import { microToFixed } from '@x402-flight-scaffold/shared';
import { haversineKm } from './geo.js';
import { hashSeed, seededRng } from './rng.js';
import { encodeOfferId, decodeOfferId } from './ids.js';

export interface GenerateOpts {
  seed?: string;
}

const DEFAULT_SEED = process.env.GLOBAL_SEED ?? 'x402-flight-demo';

function resolveSeed(opts?: GenerateOpts): string {
  return opts?.seed ?? DEFAULT_SEED;
}

// Plausible airline pool spanning the network's regions (US + Canada + Europe).
// Index chosen deterministically per candidate.
const AIRLINES: Array<{ name: string; code: string }> = [
  { name: 'United Airlines', code: 'UA' },
  { name: 'JetBlue Airways', code: 'B6' },
  { name: 'Air Canada', code: 'AC' },
  { name: 'Lufthansa', code: 'LH' },
  { name: 'Aer Lingus', code: 'EI' }
];

function pad2(n: number): string {
  return n.toString().padStart(2, '0');
}

function minutesToHHMM(totalMinutes: number): string {
  const m = ((totalMinutes % 1440) + 1440) % 1440;
  return `${pad2(Math.floor(m / 60))}:${pad2(m % 60)}`;
}

function priceBandFromScore(value: number): PriceBand {
  if (value < 0.34) return 'low';
  if (value < 0.67) return 'medium';
  return 'high';
}

/**
 * Build a single candidate's CHEAP fields. Deterministic from seed + o/d/date +
 * index only. `enriched`/price/carbon/score/badges/explanation are left at
 * their "cheap" defaults; enrichOffers layers the expensive fields on top.
 */
function buildCandidate(
  seed: string,
  origin: string,
  dest: string,
  date: string,
  index: number
): Flight {
  const rng = seededRng(hashSeed(seed, origin, dest, date, String(index)));

  const km = haversineKm(origin, dest);

  // Stops: ~30% chance of 1 stop, otherwise nonstop. Stateless per candidate.
  const stops = rng() < 0.3 ? 1 : 0;

  // Base flight time from distance: ~810 km/h cruise + 35 min fixed overhead.
  const baseMinutes = Math.round((km / 810) * 60) + 35;
  // Seeded jitter +/- 8%.
  const jitter = 1 + (rng() - 0.5) * 0.16;
  // A stop adds a layover (45-105 min) plus a small reroute penalty.
  const layover = stops === 1 ? 45 + Math.floor(rng() * 60) : 0;
  const reroute = stops === 1 ? Math.round(baseMinutes * 0.18) : 0;
  const durationMinutes = Math.max(
    40,
    Math.round(baseMinutes * jitter) + layover + reroute
  );

  // Departure time: spread across the day (05:00 - 21:00).
  const depMinute = 5 * 60 + Math.floor(rng() * 16 * 60);
  const arrMinute = depMinute + durationMinutes;
  const departureTime = minutesToHHMM(depMinute);
  const arrivalTime = minutesToHHMM(arrMinute);

  // Price band from normalized distance plus jitter (cheap proxy for price).
  // Normalize distance against a ~4500 km reference for the demo network.
  const distFactor = Math.min(1, km / 4500);
  const bandValue = Math.min(0.999, Math.max(0, distFactor * 0.7 + rng() * 0.3));
  const priceBand = priceBandFromScore(bandValue);

  const airline = AIRLINES[Math.floor(rng() * AIRLINES.length) % AIRLINES.length];
  const flightNumbers: string[] = [];
  const legs = stops + 1;
  for (let leg = 0; leg < legs; leg++) {
    const num = 100 + Math.floor(rng() * 8900);
    flightNumbers.push(`${airline.code}${num}`);
  }

  return {
    id: encodeOfferId(origin, dest, date, index),
    airline: airline.name,
    flightNumbers,
    departureAirport: origin,
    arrivalAirport: dest,
    departureTime,
    arrivalTime,
    durationMinutes,
    stops,
    priceBand,
    // Cheap-tier defaults.
    enriched: false,
    price: null,
    carbon: null,
    score: 0,
    badges: [],
    explanation: ''
  } satisfies Flight;
}

/** Deterministic count of candidates (4..6) for an o/d/date/seed. */
function candidateCount(seed: string, origin: string, dest: string, date: string): number {
  const rng = seededRng(hashSeed(seed, origin, dest, date, 'count'));
  return 4 + Math.floor(rng() * 3); // 4, 5, or 6
}

/**
 * Generate 4-6 cheap candidate flights for the given constraints. Only
 * origin/destination/departureDate (plus seed) influence the candidates; other
 * constraint fields (maxStops, priorities, ...) are intentionally NOT used here
 * so that enrichOffers can reproduce these fields from the id alone.
 */
export function generateCandidates(
  constraints: SearchConstraints,
  opts?: GenerateOpts
): Flight[] {
  const seed = resolveSeed(opts);
  const { origin, destination: dest, departureDate: date } = constraints;
  const count = candidateCount(seed, origin, dest, date);
  const out: Flight[] = [];
  for (let i = 0; i < count; i++) {
    out.push(buildCandidate(seed, origin, dest, date, i));
  }
  return out;
}

// Carbon model: kg CO2e per km per passenger for a narrow/medium jet, with a
// penalty for the extra distance + taxi of a connecting itinerary, scaled by a
// per-flight efficiency factor so emissions vary realistically instead of being
// identical for every flight on the same route.
const CARBON_KG_PER_KM = 0.12;

// Realistic fare model: flat base (booking + taxes/fees) plus a per-km component,
// then scaled by the price band and a per-offer jitter (in enrichOffers).
const FARE_BASE_USD = 40;
const FARE_PER_KM_USD = 0.085;

// Relative fleet fuel-efficiency per airline (newer/denser fleets emit less per
// seat-km). Anchors the variability to the carrier so it reads as a real signal
// ("Alaska's newer fleet is greener") rather than pure noise. Deterministic.
const FLEET_EFFICIENCY: Record<string, number> = {
  'Aer Lingus': 0.9, // A321neo / A330 — newer, efficient
  'JetBlue Airways': 0.91,
  'Air Canada': 0.96,
  'Lufthansa': 0.99,
  'United Airlines': 1.0
};

function carbonLabel(kgCo2e: number): CarbonLabel {
  if (kgCo2e < 250) return 'low';
  if (kgCo2e < 600) return 'medium';
  return 'high';
}

/**
 * Re-derive and enrich specific offers by id. For each id we decode
 * origin/dest/date/index, rebuild the exact same candidate via buildCandidate,
 * then attach confirmed price + estimated carbon. Cheap fields are guaranteed
 * identical to generateCandidates output for the same id.
 */
export function enrichOffers(ids: string[], opts?: GenerateOpts): Flight[] {
  const seed = resolveSeed(opts);
  return ids.map((id) => {
    const { origin, dest, date, index } = decodeOfferId(id);
    const base = buildCandidate(seed, origin, dest, date, index);

    const km = haversineKm(origin, dest);

    // Realistic one-way economy fare: a flat booking/taxes base, a per-km
    // distance component, a price-band multiplier, and a stable per-offer jitter
    // (±8%). Rounded to whole cents so the amount renders at exactly 2 decimals
    // and round-trips through usdToMicro. e.g. SFO→LAX ≈ $75–140, DEN→BOS ≈
    // $230–420, JFK→DUB ≈ $390–720.
    const priceRng = seededRng(hashSeed(seed, 'price', id));
    const bandMult =
      base.priceBand === 'low' ? 0.8 : base.priceBand === 'medium' ? 1.0 : 1.5;
    const jitter = 0.92 + priceRng() * 0.16; // 0.92 .. 1.08
    const fareUsd = (FARE_BASE_USD + km * FARE_PER_KM_USD) * bandMult * jitter;
    const cents = Math.max(1, Math.round(fareUsd * 100));
    const priceMicro = BigInt(cents) * 10_000n; // cents → micro-USD (6 decimals)

    // Carbon: distance * factor * per-flight efficiency, with a stop penalty for
    // reroute + extra taxi. Efficiency = the carrier's fleet factor times a
    // stable per-offer jitter (±6%), seeded by id so it's deterministic and
    // reproduces identically on re-enrichment of the same offer.
    const carbonRng = seededRng(hashSeed(seed, 'carbon', id));
    const fleetFactor = FLEET_EFFICIENCY[base.airline] ?? 1;
    const efficiency = fleetFactor * (0.94 + carbonRng() * 0.12);
    const stopsPenalty = base.stops === 0 ? 1 : 1.12;
    const kgCo2e = Math.round(km * CARBON_KG_PER_KM * efficiency * stopsPenalty);

    return {
      ...base,
      enriched: true,
      price: { amount: microToFixed(priceMicro, 2), currency: 'USD' },
      carbon: { kgCo2e, label: carbonLabel(kgCo2e), estimated: true }
    } satisfies Flight;
  });
}
