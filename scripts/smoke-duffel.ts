/**
 * MANUAL live smoke against the real Duffel API (test mode). NOT part of the
 * offline gate (`npm test`) — it makes real network calls. Confirms the full
 * DuffelProvider composition end-to-end: search -> cheap projection -> cache ->
 * enrich -> real price/carbon, plus the cache-miss path.
 *
 * Search-only; a Duffel TEST token cannot book and spends nothing.
 *
 * Setup: DUFFEL_TEST_TOKEN=duffel_test_... in .env (see scripts/duffel-probe.ts).
 * Run:
 *   npx tsx scripts/smoke-duffel.ts
 *   npx tsx scripts/smoke-duffel.ts --from LHR --to JFK
 */
import 'dotenv/config';
import { DuffelProvider, OffersExpiredError } from '../packages/server/src/providers/duffel/index.js';

function arg(flag: string, fallback: string): string {
  const i = process.argv.indexOf(flag);
  return i >= 0 ? process.argv[i + 1]!.toUpperCase() : fallback;
}

async function main(): Promise<void> {
  const token = process.env.DUFFEL_TEST_TOKEN?.trim();
  if (!token) {
    console.error('DUFFEL_TEST_TOKEN not set. Add a Duffel TEST token to .env (see scripts/duffel-probe.ts).');
    process.exit(1);
  }

  const from = arg('--from', 'DEN');
  const to = arg('--to', 'BOS');
  const d = new Date();
  d.setDate(d.getDate() + 30);
  const date = d.toISOString().slice(0, 10);

  const provider = new DuffelProvider({ token });
  const intent = 'smoke_duffel';

  console.log(`Duffel smoke → ${from}→${to} on ${date}\n`);

  const cheap = await provider.search(intent, {
    origin: from,
    destination: to,
    departureDate: date,
    tripType: 'one-way',
    maxStops: 1,
    priorities: []
  });
  console.log(`search → ${cheap.length} cheap candidates`);
  console.log(`  bands: ${cheap.map((f) => f.priceBand).join(', ')}`);
  console.log(`  carriers: ${[...new Set(cheap.map((f) => f.airline))].join(', ')}`);
  assert(cheap.length > 0, 'search returned no candidates');
  assert(cheap.every((f) => !f.enriched && f.price === null && f.carbon === null), 'cheap projection leaked price/carbon');

  const ids = cheap.slice(0, 2).map((f) => f.id);
  // Use a DIFFERENT intent than search — mirrors the agent (fresh id per call).
  const enriched = await provider.enrich('smoke_duffel_enrich_different', ids);
  console.log(`\nenrich(${ids.length}) →`);
  for (const f of enriched) {
    console.log(`  ${f.airline} ${f.flightNumbers.join('/')}  ${f.price?.amount} ${f.price?.currency}  ${f.carbon?.kgCo2e}kg (${f.carbon?.label})`);
  }
  assert(enriched.every((f) => f.enriched && f.price != null && f.carbon != null), 'enrich did not populate price/carbon');

  let missed = false;
  try {
    await provider.enrich(intent, ['off_bogus']);
  } catch (err) {
    missed = err instanceof OffersExpiredError;
  }
  assert(missed, 'cache miss did not raise OffersExpiredError');
  console.log('\ncache-miss → 409 OffersExpiredError ✓');
  console.log('\n✅ Duffel smoke passed.');
}

function assert(cond: boolean, msg: string): void {
  if (!cond) {
    console.error(`❌ ${msg}`);
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('Smoke failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
