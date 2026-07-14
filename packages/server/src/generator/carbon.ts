/**
 * Shared carbon-estimation model, used by BOTH the deterministic mock generator
 * and the Duffel mapper. No flight API reliably reports per-passenger CO2e
 * (Duffel exposes `total_emissions_kg`, but its test values are implausible), so
 * carbon is always computed locally and flagged `estimated: true`.
 */

import type { CarbonLabel } from '@x402-flight-scaffold/shared';

/** kg CO2e per km per passenger for a narrow/medium jet (pre-efficiency). */
export const CARBON_KG_PER_KM = 0.12;

/**
 * Relative fleet fuel-efficiency per airline (newer/denser fleets emit less per
 * seat-km). Anchors the variability to the carrier so it reads as a real signal
 * ("Alaska's newer fleet is greener") rather than noise. < 1 = greener.
 *
 * The first five are the mock generator's carrier pool (unchanged — do not edit
 * their values or mock carbon output shifts). The rest cover carriers observed
 * in Duffel test data so Duffel offers get carrier-varied carbon too; unknown
 * carriers fall back to 1.0.
 */
export const FLEET_EFFICIENCY: Record<string, number> = {
  // Mock pool (frozen).
  'Aer Lingus': 0.9, // A321neo / A330 — newer, efficient
  'JetBlue Airways': 0.91,
  'Air Canada': 0.96,
  Lufthansa: 0.99,
  'United Airlines': 1.0,
  // Duffel-observed carriers (demo-plausible estimates).
  'Alaska Airlines': 0.9,
  'Finnair': 0.92,
  'Virgin Atlantic': 0.93,
  'TAP Air Portugal': 0.93,
  'Iberia': 0.95,
  'ITA Airways': 0.95,
  'British Airways': 0.97,
  'American Airlines': 0.98,
  'SAS': 0.98,
  'LOT Polish Airlines': 0.99,
  'Avianca': 0.99,
  'Copa Airlines': 1.0,
  'Icelandair': 1.0,
  'Azores Airlines': 1.02,
  'Royal Air Maroc': 1.03,
  'Duffel Airways': 1.0 // synthetic test carrier — neutral
};

export function carbonLabel(kgCo2e: number): CarbonLabel {
  if (kgCo2e < 250) return 'low';
  if (kgCo2e < 600) return 'medium';
  return 'high';
}

export interface EstimateCarbonOpts {
  distanceKm: number;
  airline: string;
  stops: number;
  /**
   * Per-offer multiplier on fleet efficiency (the mock seeds a ±6% jitter so
   * emissions vary per offer). Defaults to 1 (no jitter) — the Duffel path wants
   * a stable estimate straight from real distance.
   */
  efficiencyJitter?: number;
}

/**
 * Estimate per-passenger kg CO2e: distance x base factor x carrier fleet factor
 * x jitter, with a penalty for the extra distance + taxi of a connection.
 */
export function estimateCarbonKg(opts: EstimateCarbonOpts): number {
  const { distanceKm, airline, stops, efficiencyJitter = 1 } = opts;
  const fleetFactor = FLEET_EFFICIENCY[airline] ?? 1;
  const stopsPenalty = stops === 0 ? 1 : 1.12;
  return Math.round(distanceKm * CARBON_KG_PER_KM * fleetFactor * efficiencyJitter * stopsPenalty);
}
