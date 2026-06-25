/**
 * Airport coordinates + great-circle distance. Pure, no I/O.
 */

export interface AirportInfo {
  lat: number;
  lon: number;
  city: string;
}

/** A small set of US airports with real coordinates (decimal degrees). */
export const AIRPORTS: Record<string, AirportInfo> = {
  DEN: { lat: 39.8617, lon: -104.6731, city: 'Denver' },
  BOS: { lat: 42.3656, lon: -71.0096, city: 'Boston' },
  JFK: { lat: 40.6413, lon: -73.7781, city: 'New York' },
  LAX: { lat: 33.9416, lon: -118.4085, city: 'Los Angeles' },
  SFO: { lat: 37.6213, lon: -122.379, city: 'San Francisco' },
  ORD: { lat: 41.9742, lon: -87.9073, city: 'Chicago' },
  ATL: { lat: 33.6407, lon: -84.4277, city: 'Atlanta' },
  SEA: { lat: 47.4502, lon: -122.3088, city: 'Seattle' },
  MIA: { lat: 25.7959, lon: -80.287, city: 'Miami' },
  DFW: { lat: 32.8998, lon: -97.0403, city: 'Dallas-Fort Worth' },
  EWR: { lat: 40.6895, lon: -74.1745, city: 'Newark' },
  DCA: { lat: 38.8512, lon: -77.0402, city: 'Washington' }
};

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
