/**
 * Provider selection. Today this always returns the deterministic MockProvider;
 * Phase 4 adds the DuffelProvider, selected when a Duffel token is configured.
 */

import { config } from '../config.js';
import { MockProvider } from './mock.js';
import type { FlightProvider } from './types.js';

export * from './types.js';
export { MockProvider } from './mock.js';

export function resolveProvider(): FlightProvider {
  return new MockProvider({ seed: config.globalSeed });
}
