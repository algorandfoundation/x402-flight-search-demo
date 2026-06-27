/**
 * Deterministic scoring, badging, and recommendation selection.
 *
 * Lives in `shared` (not the server generator) because it is pure — it depends
 * only on shared types + money math — and BOTH sides need it: the server scores
 * search/enrich results, and the agent re-ranks an already-enriched set when the
 * user changes a constraint mid-conversation (no new payment needed).
 *
 * Scores are 0-100, derived from `constraints.priorities` (earlier priorities
 * weigh more). Each criterion is scored as a normalized [0,1] "goodness" across
 * the candidate set, then combined with priority weights. When an offer is not
 * enriched we fall back to its priceBand / distance proxies; when enriched we
 * use the confirmed price and estimated carbon.
 */

import type { Flight, SearchConstraints, PriceBand } from './index.js';
import { usdToMicro } from './money.js';

type Criterion = 'carbon' | 'price' | 'departure_time' | 'stops';

const KNOWN_CRITERIA: Criterion[] = ['carbon', 'price', 'departure_time', 'stops'];

const PRICE_BAND_PROXY: Record<PriceBand, number> = {
  low: 1,
  medium: 2,
  high: 3
};

function departureMinutes(time: string): number {
  const [h, m] = time.split(':').map(Number);
  return h * 60 + m;
}

/** Lower raw value is better; map across [min,max] to [1,0] goodness. */
function lowerIsBetter(value: number, min: number, max: number): number {
  if (max <= min) return 1;
  return 1 - (value - min) / (max - min);
}

/** Cost proxy for price: confirmed micro-USD when enriched, else band proxy. */
function priceCost(f: Flight): number {
  if (f.enriched && f.price) {
    return Number(usdToMicro(f.price.amount));
  }
  // Scale band proxy into a comparable-ish range so mixed sets still order.
  return PRICE_BAND_PROXY[f.priceBand] * 10_000_000;
}

/** Carbon cost: confirmed kg when enriched, else a band/stops proxy. */
function carbonCost(f: Flight): number {
  if (f.enriched && f.carbon) {
    return f.carbon.kgCo2e;
  }
  // Proxy from duration + stops when not enriched (longer/connecting = more).
  return f.durationMinutes + f.stops * 120;
}

/**
 * Build the ordered, weighted list of active criteria. Earlier priorities get
 * higher weight (geometric falloff). Unknown priority strings are ignored.
 */
function weightedCriteria(constraints: SearchConstraints): Array<{ c: Criterion; w: number }> {
  const seen = new Set<Criterion>();
  const ordered: Criterion[] = [];
  for (const p of constraints.priorities) {
    const c = p as Criterion;
    if (KNOWN_CRITERIA.includes(c) && !seen.has(c)) {
      seen.add(c);
      ordered.push(c);
    }
  }
  // Fall back to a sensible default ordering if none were recognized.
  if (ordered.length === 0) {
    ordered.push('price', 'departure_time', 'stops', 'carbon');
  }
  // Geometric weights: 1, 0.5, 0.25, ... earlier priorities dominate.
  const weights = ordered.map((_, i) => 1 / 2 ** i);
  const total = weights.reduce((a, b) => a + b, 0);
  return ordered.map((c, i) => ({ c, w: weights[i] / total }));
}

function range(values: number[]): { min: number; max: number } {
  return { min: Math.min(...values), max: Math.max(...values) };
}

/**
 * Score and badge a set of flights. Returns NEW Flight objects (input not
 * mutated). Deterministic for a given input set + constraints.
 */
export function scoreFlights(flights: Flight[], constraints: SearchConstraints): Flight[] {
  if (flights.length === 0) return [];

  const criteria = weightedCriteria(constraints);

  const priceCosts = flights.map(priceCost);
  const carbonCosts = flights.map(carbonCost);
  const depMins = flights.map((f) => departureMinutes(f.departureTime));
  const stopCounts = flights.map((f) => f.stops);

  const priceR = range(priceCosts);
  const carbonR = range(carbonCosts);
  const depR = range(depMins);
  const stopR = range(stopCounts);

  // Badge precomputation.
  const earliestDep = Math.min(...depMins);
  const enrichedCarbons = flights
    .filter((f) => f.enriched && f.carbon)
    .map((f) => f.carbon!.kgCo2e);
  const lowestEnrichedCarbon = enrichedCarbons.length ? Math.min(...enrichedCarbons) : null;

  return flights.map((f, i) => {
    const goodness: Record<Criterion, number> = {
      price: lowerIsBetter(priceCosts[i], priceR.min, priceR.max),
      carbon: lowerIsBetter(carbonCosts[i], carbonR.min, carbonR.max),
      departure_time: lowerIsBetter(depMins[i], depR.min, depR.max),
      stops: lowerIsBetter(stopCounts[i], stopR.min, stopR.max)
    };

    let acc = 0;
    for (const { c, w } of criteria) {
      acc += goodness[c] * w;
    }
    const score = Math.round(acc * 100);

    const badges: string[] = [];
    if (f.stops === 0) badges.push('nonstop');
    if (depMins[i] === earliestDep) badges.push('earliest');
    if (
      f.enriched &&
      f.carbon &&
      lowestEnrichedCarbon !== null &&
      f.carbon.kgCo2e === lowestEnrichedCarbon
    ) {
      badges.push('lower_carbon');
    }

    const explanation = buildExplanation(f, criteria, goodness, badges);

    return { ...f, score, badges, explanation } satisfies Flight;
  });
}

function buildExplanation(
  f: Flight,
  criteria: Array<{ c: Criterion; w: number }>,
  goodness: Record<Criterion, number>,
  badges: string[]
): string {
  const top = criteria[0]?.c ?? 'price';
  const phrase: Record<Criterion, string> = {
    price: f.enriched && f.price ? `priced at $${f.price.amount}` : `${f.priceBand} price band`,
    carbon:
      f.enriched && f.carbon ? `~${f.carbon.kgCo2e} kg CO2e` : `${f.stops === 0 ? 'direct' : 'connecting'} routing`,
    departure_time: `departs ${f.departureTime}`,
    stops: f.stops === 0 ? 'nonstop' : `${f.stops} stop`
  };
  const lead = goodness[top] >= 0.66 ? 'Strong on' : goodness[top] >= 0.33 ? 'Decent on' : 'Weaker on';
  const badgeNote = badges.length ? ` (${badges.join(', ')})` : '';
  return `${lead} ${top.replace('_', ' ')}: ${phrase[top]}${badgeNote}.`;
}

/**
 * Pick the recommended flight: highest score, preferring enriched offers on a
 * tie, then a deterministic tiebreak by lexicographic id (independent of input
 * order). Throws on empty input.
 */
export function pickRecommendation(
  flights: Flight[],
  constraints: SearchConstraints
): { flightId: string; reason: string } {
  if (flights.length === 0) {
    throw new Error('pickRecommendation: no flights to choose from');
  }
  // Ensure scores are present/consistent with the given constraints.
  const scored = scoreFlights(flights, constraints);

  const best = scored.reduce((a, b) => {
    if (b.score !== a.score) return b.score > a.score ? b : a;
    if (b.enriched !== a.enriched) return b.enriched ? b : a;
    return b.id < a.id ? b : a;
  });

  const reason = best.badges.length
    ? `Best overall (${best.badges.join(', ')}); ${best.explanation}`
    : `Best overall by your priorities; ${best.explanation}`;

  return { flightId: best.id, reason };
}
