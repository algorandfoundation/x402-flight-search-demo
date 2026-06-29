/**
 * Supported airports — the SINGLE source of truth for the demo network.
 *
 * Used by the server's generator (great-circle distance + candidate generation),
 * the agent's system prompt (so the model only ever searches supported routes),
 * and the agent's pre-payment route guard. Add a route in ONE place here and it
 * works end-to-end; the agent learns about it automatically.
 */

export interface AirportInfo {
  /** Decimal-degree latitude. */
  lat: number;
  /** Decimal-degree longitude. */
  lon: number;
  /** Human city name (shown to the user when listing supported routes). */
  city: string;
}

/** IATA code → coordinates + city. The only place routes are defined. */
export const AIRPORTS: Record<string, AirportInfo> = {
  // North America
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
  DCA: { lat: 38.8512, lon: -77.0402, city: 'Washington' },
  YYZ: { lat: 43.6777, lon: -79.6248, city: 'Toronto' },
  // Europe
  BER: { lat: 52.3667, lon: 13.5033, city: 'Berlin' },
  DUB: { lat: 53.4264, lon: -6.2499, city: 'Dublin' }
};

/** True if `code` is a supported IATA airport (case-sensitive, as stored). */
export function isSupportedAirport(code: string): boolean {
  return Object.prototype.hasOwnProperty.call(AIRPORTS, code);
}

/** All supported IATA codes. */
export function supportedAirportCodes(): string[] {
  return Object.keys(AIRPORTS);
}

/** `[{ code, city }]` for every supported airport — for prompts / UIs. */
export function supportedAirports(): Array<{ code: string; city: string }> {
  return Object.entries(AIRPORTS).map(([code, info]) => ({ code, city: info.city }));
}

/** Human list like `"Denver (DEN), Boston (BOS), …"` for messages/prompts. */
export function supportedAirportsList(): string {
  return supportedAirports()
    .map(({ code, city }) => `${city} (${code})`)
    .join(', ');
}
