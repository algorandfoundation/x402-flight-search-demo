/**
 * Provider selection: the deterministic MockProvider by default, or the
 * DuffelProvider when a Duffel token is configured.
 */

import { config } from '../config.js';
import { MockProvider } from './mock.js';
import { DuffelProvider } from './duffel/index.js';
import type { FlightProvider } from './types.js';

export * from './types.js';
export { MockProvider } from './mock.js';
export { DuffelProvider, OffersExpiredError } from './duffel/index.js';

/**
 * Pick the flight-data provider from config: Duffel when `flightProvider` is
 * 'duffel' AND a token is present, else the deterministic mock. Constructed once
 * per app so the DuffelProvider's per-search cache persists across requests.
 */
export function resolveProvider(): FlightProvider {
  if (config.flightProvider === 'duffel' && config.duffelToken) {
    return new DuffelProvider({ token: config.duffelToken });
  }
  return new MockProvider({ seed: config.globalSeed });
}
