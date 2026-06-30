/**
 * Resource-server route handlers. These wire HTTP requests to the flight-data
 * provider (mock generator or live Duffel — see ../providers) and to the pure
 * scoring core. The provider is injected (createApp -> makeSearchHandler /
 * makeEnrichHandler) so the handlers stay agnostic to the data source and tests
 * can supply a stub. The x402 payment middleware wraps them unchanged.
 */

import type { Request, Response } from 'express';
import {
  SearchToolInputSchema,
  EnrichToolInputSchema,
  resolveAirport,
  supportedAirportsList
} from '@x402-flight-scaffold/shared';
import { scoreFlights, pickRecommendation } from '../generator/index.js';
import type { FlightProvider } from '../providers/index.js';

/**
 * Map an error to a JSON response. Honors a numeric `status` on the error
 * (providers throw typed errors, e.g. 502 upstream / 409 offers expired);
 * defaults to `fallback`.
 */
function sendError(res: Response, err: unknown, fallback: number): void {
  const status =
    typeof err === 'object' && err !== null && typeof (err as { status?: unknown }).status === 'number'
      ? (err as { status: number }).status
      : fallback;
  const message = err instanceof Error ? err.message : 'request failed';
  res.status(status).json({ error: message });
}

/**
 * Build the POST /api/search handler bound to a flight-data `provider`.
 * Resolves airports, fetches the (un-enriched) candidate set, filters by
 * maxStops, scores, and returns it.
 */
export function makeSearchHandler(provider: FlightProvider) {
  return async function searchHandler(req: Request, res: Response): Promise<void> {
    const parsed = SearchToolInputSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.flatten() });
      return;
    }

    const { searchIntentId, constraints: rawConstraints } = parsed.data;

    // Resolve codes to canonical supported airports (accepting metro aliases like
    // TOR→YYZ) BEFORE fetching, so an off-network code returns a clear 400 instead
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

    let candidates;
    try {
      candidates = await provider.search(searchIntentId, constraints);
    } catch (err) {
      // Live providers can fail upstream (network/429/5xx). 502 by default; the
      // mock never reaches here.
      sendError(res, err, 502);
      return;
    }

    // Filter out flights with more stops than allowed. `maxStops` is required by
    // the schema and 0 (nonstop-only) is meaningful, so guard on `!= null` rather
    // than truthiness to avoid silently dropping the maxStops === 0 case.
    const filtered =
      constraints.maxStops != null
        ? candidates.filter((f) => f.stops <= constraints.maxStops)
        : candidates;

    const flights = scoreFlights(filtered, constraints);

    res.status(200).json({ searchIntentId, constraints, flights });
  };
}

/**
 * Build a POST /api/enrich/:n handler bound to a `provider` for a fixed batch
 * size `n` (1..4). Validates the body, enforces `offerIds.length === n`,
 * enriches + scores the offers, and returns the enriched flights plus a
 * recommendation.
 */
export function makeEnrichHandler(provider: FlightProvider, n: number) {
  return async function enrichHandler(req: Request, res: Response): Promise<void> {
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

    // Mock: an offerId encodes its route; an off-network code throws in the
    // distance lookup -> clean 400 with the supported list. Live providers throw
    // typed errors instead (status 502 upstream / 409 offers expired), which
    // sendError maps via the error's `status`.
    let enriched;
    try {
      enriched = await provider.enrich(searchIntentId, offerIds);
    } catch (err) {
      if (typeof (err as { status?: unknown })?.status === 'number') {
        sendError(res, err, 500);
      } else {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'failed to enrich offers',
          supported: supportedAirportsList()
        });
      }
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
