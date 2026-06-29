/**
 * MOCK resource-server route handlers (NO payment — that arrives in a later
 * phase). These wire HTTP requests to the deterministic generator core.
 */

import type { Request, Response } from 'express';
import {
  SearchToolInputSchema,
  EnrichToolInputSchema,
  resolveAirport,
  supportedAirportsList
} from '@x402-flight-scaffold/shared';
import {
  generateCandidates,
  enrichOffers,
  scoreFlights,
  pickRecommendation
} from '../generator/index.js';
import { config } from '../config.js';

const seed = config.globalSeed;

/**
 * POST /api/search
 * Body: SearchToolInput. Generates candidates, filters by maxStops, scores them,
 * and returns the scored (un-enriched) candidate set.
 */
export function searchHandler(req: Request, res: Response): void {
  const parsed = SearchToolInputSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }

  const { searchIntentId, constraints: rawConstraints } = parsed.data;

  // Resolve codes to canonical supported airports (accepting metro aliases like
  // TOR→YYZ) BEFORE generating, so an off-network code returns a clear 400 instead
  // of a 500 from the distance lookup. (The agent also normalizes before paying;
  // this protects any other caller and keeps the resource server honest.)
  const origin = resolveAirport(rawConstraints.origin);
  const destination = resolveAirport(rawConstraints.destination);
  if (!origin || !destination) {
    const badCodes: string[] = [];
    if (!origin) badCodes.push(rawConstraints.origin);
    if (!destination) badCodes.push(rawConstraints.destination);
    res.status(400).json({
      error: `unsupported airport code(s): ${badCodes.join(', ')}`,
      supported: supportedAirportsList()
    });
    return;
  }
  const constraints = { ...rawConstraints, origin, destination };

  const candidates = generateCandidates(constraints, { seed });

  // Filter out flights with more stops than allowed. `maxStops` is required by
  // the schema and 0 (nonstop-only) is meaningful, so guard on `!= null` rather
  // than truthiness to avoid silently dropping the maxStops === 0 case.
  const filtered =
    constraints.maxStops != null
      ? candidates.filter((f) => f.stops <= constraints.maxStops)
      : candidates;

  const flights = scoreFlights(filtered, constraints);

  res.status(200).json({ searchIntentId, constraints, flights });
}

/**
 * Build a POST /api/enrich/:n handler for a fixed batch size `n` (1..4).
 * Validates the body, enforces `offerIds.length === n`, enriches + scores the
 * offers, and returns the enriched flights plus a recommendation.
 */
export function makeEnrichHandler(n: number) {
  return function enrichHandler(req: Request, res: Response): void {
    const parsed = EnrichToolInputSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.flatten() });
      return;
    }

    const { searchIntentId, offerIds, constraints: bodyConstraints } = parsed.data;

    if (offerIds.length !== n) {
      res.status(400).json({
        error: `expected exactly ${n} offerId(s), got ${offerIds.length}`
      });
      return;
    }

    // An offerId encodes its route; an off-network code would throw in the
    // distance lookup. Convert that to a clean 400 rather than a 500.
    let enriched;
    try {
      enriched = enrichOffers(offerIds, { seed });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'failed to enrich offers',
        supported: supportedAirportsList()
      });
      return;
    }
    // Rank the enriched set by the USER's priorities when the client forwards
    // them (e.g. carbon-first). Only `priorities` influences scoring; falling
    // back to neutral (price-first default) when absent keeps back-compat.
    const constraints = bodyConstraints ?? neutralConstraints(enriched);

    const flights = scoreFlights(enriched, constraints);
    const recommendation = pickRecommendation(flights, constraints);

    res.status(200).json({ searchIntentId, flights, recommendation });
  };
}

/**
 * Minimal constraints object for scoring enriched offers. scoreFlights only
 * reads `priorities` (an empty array triggers its default ordering); the other
 * fields are filled from the first flight purely to satisfy the type.
 */
function neutralConstraints(flights: { departureAirport: string; arrivalAirport: string }[]) {
  const first = flights[0];
  return {
    origin: first?.departureAirport ?? '',
    destination: first?.arrivalAirport ?? '',
    departureDate: '',
    tripType: 'one-way' as const,
    maxStops: Number.MAX_SAFE_INTEGER,
    priorities: [] as string[]
  };
}
