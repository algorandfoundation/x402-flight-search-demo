/**
 * Scoring/ranking now lives in `@x402-flight-scaffold/shared` (it is pure and
 * the agent needs it too — see shared/src/score.ts). Re-exported here so the
 * generator barrel and its existing consumers keep importing it unchanged.
 */
export { scoreFlights, pickRecommendation } from '@x402-flight-scaffold/shared';
