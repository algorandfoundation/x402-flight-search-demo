/**
 * Great-circle distance over the shared airport network. Pure, no I/O.
 * Airport coordinates live in `@x402-flight-scaffold/shared` (the single source
 * of truth shared with the agent); this module only consumes them.
 */

import { AIRPORTS, type AirportInfo } from '@x402-flight-scaffold/shared';

export { AIRPORTS, type AirportInfo };

const EARTH_RADIUS_KM = 6371;

function toRad(deg: number): number {
  return (deg * Math.PI) / 180;
}

/**
 * Great-circle distance in kilometers between two IATA codes using the
 * haversine formula. Throws on an unknown airport code.
 */
export function haversineKm(a: string, b: string): number {
  const from = AIRPORTS[a];
  const to = AIRPORTS[b];
  if (!from) {
    throw new Error(`haversineKm: unknown airport code "${a}"`);
  }
  if (!to) {
    throw new Error(`haversineKm: unknown airport code "${b}"`);
  }
  const dLat = toRad(to.lat - from.lat);
  const dLon = toRad(to.lon - from.lon);
  const lat1 = toRad(from.lat);
  const lat2 = toRad(to.lat);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}
