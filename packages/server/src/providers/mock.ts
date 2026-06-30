/**
 * MockProvider — the deterministic local generator behind the provider seam.
 *
 * A thin adapter over the existing pure generator (`generateCandidates` /
 * `enrichOffers`), whose signatures are deliberately left untouched. Because the
 * generator re-derives every field from the offer id alone, the mock is
 * stateless: it ignores `searchIntentId` entirely.
 */

import type { Flight, SearchConstraints } from '@x402-flight-scaffold/shared';
import { generateCandidates, enrichOffers } from '../generator/index.js';
import type { FlightProvider } from './types.js';

export interface MockProviderOpts {
  seed?: string;
}

export class MockProvider implements FlightProvider {
  constructor(private readonly opts: MockProviderOpts = {}) {}

  async search(_searchIntentId: string, constraints: SearchConstraints): Promise<Flight[]> {
    return generateCandidates(constraints, { seed: this.opts.seed });
  }

  async enrich(_searchIntentId: string, offerIds: string[]): Promise<Flight[]> {
    return enrichOffers(offerIds, { seed: this.opts.seed });
  }
}
