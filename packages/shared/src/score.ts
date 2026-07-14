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

/** A criterion plus the direction the user prefers (`desc` = higher is better). */
interface DirectedCriterion {
  c: Criterion;
  /** When true, HIGHER raw values score better (e.g. "most expensive" = price desc). */
  desc: boolean;
}

/**
 * Natural-language priority aliases → a directed criterion. Lets the agent express
 * "most expensive" / "latest" without inventing a parser. The generic `<criterion>_desc`
 * / `<criterion>_asc` suffix (handled in parseCriterion) covers everything else.
 */
const CRITERION_ALIASES: Record<string, DirectedCriterion> = {
  // price
  cheapest: { c: 'price', desc: false },
  cheap: { c: 'price', desc: false },
  lowest_price: { c: 'price', desc: false },
  expensive: { c: 'price', desc: true },
  most_expensive: { c: 'price', desc: true },
  highest_price: { c: 'price', desc: true },
  premium: { c: 'price', desc: true },
  // departure time
  earliest: { c: 'departure_time', desc: false },
  latest: { c: 'departure_time', desc: true },
  // stops
  nonstop: { c: 'stops', desc: false },
  fewest_stops: { c: 'stops', desc: false },
  // carbon
  greenest: { c: 'carbon', desc: false },
  low_carbon: { c: 'carbon', desc: false }
};

/**
 * Parse one priority string into a directed criterion, or null if unrecognized.
 * Accepts a known criterion (ascending/lower-is-better by default), an alias from
 * the table above, or a `<criterion>_desc` / `<criterion>_asc` suffix.
 */
function parseCriterion(raw: string): DirectedCriterion | null {
  const p = raw.trim().toLowerCase();
  if (p in CRITERION_ALIASES) return CRITERION_ALIASES[p];
  let desc = false;
  let base = p;
  if (p.endsWith('_desc')) {
    desc = true;
    base = p.slice(0, -'_desc'.length);
  } else if (p.endsWith('_asc')) {
    base = p.slice(0, -'_asc'.length);
  }
  return KNOWN_CRITERIA.includes(base as Criterion) ? { c: base as Criterion, desc } : null;
}

const PRICE_BAND_PROXY: Record<PriceBand, number> = {
  low: 1,
  medium: 2,
  high: 3
};

function departureMinutes(time: string): number {
  const [h, m] = time.split(':').map(Number);
  return h * 60 + m;
}

/**
 * Map a raw value across [min,max] to a [0,1] "goodness". `desc=false` (default)
 * means lower-is-better; `desc=true` means higher-is-better ("most expensive",
 * "latest"). When all values are equal, every option is equally good (1).
 */
function directedGoodness(value: number, min: number, max: number, desc: boolean): number {
  if (max <= min) return 1;
  const frac = (value - min) / (max - min); // 0 at min … 1 at max
  return desc ? frac : 1 - frac;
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
function weightedCriteria(
  constraints: SearchConstraints
): Array<{ c: Criterion; w: number; desc: boolean }> {
  const seen = new Set<Criterion>();
  const ordered: DirectedCriterion[] = [];
  for (const p of constraints.priorities) {
    const parsed = parseCriterion(p);
    if (parsed && !seen.has(parsed.c)) {
      seen.add(parsed.c);
      ordered.push(parsed);
    }
  }
  // Fall back to a sensible default ordering if none were recognized.
  if (ordered.length === 0) {
    for (const c of ['price', 'departure_time', 'stops', 'carbon'] as Criterion[]) {
      ordered.push({ c, desc: false });
    }
  }
  // Geometric weights: 1, 0.5, 0.25, ... earlier priorities dominate.
  const weights = ordered.map((_, i) => 1 / 2 ** i);
  const total = weights.reduce((a, b) => a + b, 0);
  return ordered.map((dc, i) => ({ c: dc.c, w: weights[i] / total, desc: dc.desc }));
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

  const rawByCriterion: Record<Criterion, number[]> = {
    price: priceCosts,
    carbon: carbonCosts,
    departure_time: depMins,
    stops: stopCounts
  };
  const rangeByCriterion: Record<Criterion, { min: number; max: number }> = {
    price: priceR,
    carbon: carbonR,
    departure_time: depR,
    stops: stopR
  };

  return flights.map((f, i) => {
    // Goodness per ACTIVE criterion, honoring each one's preferred direction.
    const goodness = (dc: { c: Criterion; desc: boolean }): number =>
      directedGoodness(rawByCriterion[dc.c][i], rangeByCriterion[dc.c].min, rangeByCriterion[dc.c].max, dc.desc);

    let acc = 0;
    for (const dc of criteria) {
      acc += goodness(dc) * dc.w;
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

    const topDc = criteria[0] ?? { c: 'price' as Criterion, w: 1, desc: false };
    const explanation = buildExplanation(f, topDc, goodness(topDc), badges);

    return { ...f, score, badges, explanation } satisfies Flight;
  });
}

/**
 * How each criterion is presented in an explanation: a direction-aware LABEL
 * (asc vs desc, so a "most expensive" pick is never described as cheap) and a
 * function that PHRASES this flight's value for the criterion. One table keyed
 * by criterion — replaces the two parallel Records that had to be kept in sync.
 */
const CRITERION_PRESENTATION: Record<
  Criterion,
  { label: { asc: string; desc: string }; phrase: (f: Flight) => string }
> = {
  price: {
    label: { asc: 'price', desc: 'price (highest)' },
    phrase: (f) => (f.enriched && f.price ? `priced at $${f.price.amount}` : `${f.priceBand} price band`)
  },
  carbon: {
    label: { asc: 'carbon', desc: 'carbon (highest)' },
    phrase: (f) =>
      f.enriched && f.carbon ? `~${f.carbon.kgCo2e} kg CO2e` : `${f.stops === 0 ? 'direct' : 'connecting'} routing`
  },
  departure_time: {
    label: { asc: 'departure time', desc: 'latest departure' },
    phrase: (f) => `departs ${f.departureTime}`
  },
  stops: {
    label: { asc: 'stops', desc: 'most stops' },
    phrase: (f) => (f.stops === 0 ? 'nonstop' : `${f.stops} stop`)
  }
};

function buildExplanation(
  f: Flight,
  top: { c: Criterion; desc: boolean },
  topGoodness: number,
  badges: string[]
): string {
  const { label, phrase } = CRITERION_PRESENTATION[top.c];
  const lead = topGoodness >= 0.66 ? 'Strong on' : topGoodness >= 0.33 ? 'Decent on' : 'Weaker on';
  const badgeNote = badges.length ? ` (${badges.join(', ')})` : '';
  return `${lead} ${top.desc ? label.desc : label.asc}: ${phrase(f)}${badgeNote}.`;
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
