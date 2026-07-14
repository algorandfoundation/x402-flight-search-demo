/**
 * Duffel free-tier probe — empirically measure what a Duffel TEST token allows.
 *
 * Why: Duffel documents rate limiting via response headers (ratelimit-limit /
 * ratelimit-remaining / ratelimit-reset) on a 60s window, but publishes no hard
 * test-mode number — the real ceiling is whatever the headers report for YOUR
 * token. This script reads those headers straight off a live offer-request, and
 * (optionally) bursts until 429 to confirm the limit and the reset window.
 *
 * It also prints one synthetic offer mapped onto our `Flight` shape, so we can
 * eyeball how Duffel test data (the "Duffel Airways" sandbox carrier) will look
 * once swapped in behind generateCandidates/enrichOffers.
 *
 * SEARCH-ONLY: this calls POST /air/offer_requests (shopping). It creates NO
 * orders and spends nothing — a test token cannot book.
 *
 * Setup:
 *   1. Create a free Duffel account → https://app.duffel.com (Sandbox/Test).
 *   2. Settings → Access tokens → create a TEST token (starts `duffel_test_`).
 *   3. Put it in .env as:  DUFFEL_TEST_TOKEN=duffel_test_xxx
 *
 * Run:
 *   npx tsx scripts/duffel-probe.ts                 # single call, prints headers + sample offer
 *   npx tsx scripts/duffel-probe.ts --burst 150     # fire up to 150 calls, stop at 429
 *   npx tsx scripts/duffel-probe.ts --from LHR --to JFK --date 2026-07-30
 *   npx tsx scripts/duffel-probe.ts --json 3 > tests/fixtures/duffel-search-den-bos.json
 *
 * Flags:
 *   --from <IATA>   origin (default DEN — a demo route)
 *   --to   <IATA>   destination (default BOS; use LHR→JFK for a richer carrier set)
 *   --date <YYYY-MM-DD>  departure date (default ~30 days out)
 *   --burst <N>     after the single probe, fire up to N sequential calls until 429
 *   --json <N>      capture mode: print the first N raw offers as JSON to stdout
 *                   (all diagnostics go to stderr) — use to snapshot a mapper fixture
 */
import 'dotenv/config';

const API = 'https://api.duffel.com/air/offer_requests';
const DUFFEL_VERSION = 'v2';

interface Args {
  from: string;
  to: string;
  date: string;
  burst: number;
  json: number;
}

function parseArgs(argv: string[]): Args {
  const get = (flag: string): string | undefined => {
    const i = argv.indexOf(flag);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const plus30 = () => {
    const d = new Date();
    d.setDate(d.getDate() + 30);
    return d.toISOString().slice(0, 10);
  };
  return {
    from: (get('--from') ?? 'DEN').toUpperCase(),
    to: (get('--to') ?? 'BOS').toUpperCase(),
    date: get('--date') ?? plus30(),
    burst: Number(get('--burst') ?? 0),
    json: Number(get('--json') ?? 0)
  };
}

function resolveToken(): string {
  const token = (process.env.DUFFEL_TEST_TOKEN ?? process.env.DUFFEL_ACCESS_TOKEN ?? '').trim();
  if (!token) {
    console.error(
      'DUFFEL_TEST_TOKEN is not set.\n' +
        'Create a free Duffel account at https://app.duffel.com, make a TEST access\n' +
        'token (Settings → Access tokens, starts `duffel_test_`), and add to .env:\n' +
        '  DUFFEL_TEST_TOKEN=duffel_test_xxx'
    );
    process.exit(1);
  }
  if (token.startsWith('duffel_live_')) {
    console.error(
      'Refusing to run: DUFFEL_TEST_TOKEN looks like a LIVE token (duffel_live_…).\n' +
        'Use a TEST token (duffel_test_…) for this probe.'
    );
    process.exit(1);
  }
  if (!token.startsWith('duffel_test_')) {
    console.warn('⚠ Token does not start with `duffel_test_` — proceeding, but confirm it is a test token.\n');
  }
  return token;
}

interface ProbeResult {
  status: number;
  limit: string | null;
  remaining: string | null;
  reset: string | null;
  body: any;
}

async function offerRequest(token: string, args: Args): Promise<ProbeResult> {
  const res = await fetch(API, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Duffel-Version': DUFFEL_VERSION,
      Accept: 'application/json',
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      data: {
        slices: [{ origin: args.from, destination: args.to, departure_date: args.date }],
        passengers: [{ type: 'adult' }],
        cabin_class: 'economy'
      }
    })
  });
  // Read headers regardless of status — they carry the rate-limit ceiling.
  const h = res.headers;
  let body: any = null;
  try {
    body = await res.json();
  } catch {
    /* non-JSON (rare) — leave null */
  }
  return {
    status: res.status,
    limit: h.get('ratelimit-limit'),
    remaining: h.get('ratelimit-remaining'),
    reset: h.get('ratelimit-reset'),
    body
  };
}

/** Map one Duffel offer onto our `Flight`-ish shape so we can eyeball test data. */
function summarizeOffer(offer: any): Record<string, unknown> {
  const slice = offer?.slices?.[0];
  const segs = slice?.segments ?? [];
  return {
    airline: offer?.owner?.name ?? segs[0]?.marketing_carrier?.name,
    flightNumbers: segs.map(
      (s: any) =>
        `${s?.marketing_carrier?.iata_code ?? '??'} ${s?.marketing_carrier_flight_number ?? s?.operating_carrier_flight_number ?? '?'}`
    ),
    departure: segs[0]?.departing_at,
    arrival: segs[segs.length - 1]?.arriving_at,
    durationISO: slice?.duration,
    stops: Math.max(0, segs.length - 1),
    price: offer?.total_amount,
    currency: offer?.total_currency
  };
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const token = resolveToken();

  // Capture mode: emit raw offers as JSON on stdout (diagnostics → stderr) so the
  // output can be redirected straight into a hermetic mapper-test fixture.
  if (args.json > 0) {
    const r = await offerRequest(token, args);
    if (r.status >= 400) {
      console.error(`HTTP ${r.status}`, JSON.stringify(r.body?.errors ?? r.body));
      process.exit(1);
    }
    const offers = r.body?.data?.offers ?? [];
    console.error(`Captured ${Math.min(args.json, offers.length)} of ${offers.length} offers → stdout`);
    console.log(JSON.stringify(offers.slice(0, args.json), null, 2));
    return;
  }

  console.log(`Duffel probe → ${args.from}→${args.to} on ${args.date}  (test mode, search only)\n`);

  // --- Stage 1: single call. ratelimit-limit alone answers "what's the ceiling". ---
  const first = await offerRequest(token, args);
  console.log('── Single offer request ──');
  console.log(`HTTP ${first.status}`);
  console.log(`ratelimit-limit:     ${first.limit ?? '(absent)'}`);
  console.log(`ratelimit-remaining: ${first.remaining ?? '(absent)'}`);
  console.log(`ratelimit-reset:     ${first.reset ?? '(absent)'}`);

  if (first.status >= 400) {
    console.log('\nError body:', JSON.stringify(first.body?.errors ?? first.body, null, 2));
    if (first.status === 429) console.log('\nAlready rate-limited — wait for the reset above and retry.');
    process.exit(first.status === 429 ? 0 : 1);
  }

  const offers = first.body?.data?.offers ?? [];
  console.log(`\nOffers returned: ${offers.length}`);
  if (offers.length > 0) {
    console.log('Sample offer (mapped to our Flight shape):');
    console.log(JSON.stringify(summarizeOffer(offers[0]), null, 2));
    const carriers = new Set(offers.map((o: any) => o?.owner?.name).filter(Boolean));
    console.log(`\nDistinct carriers in result: ${[...carriers].join(', ') || '(none)'}`);
  } else {
    console.log('(No offers for this route in test mode — try --from LHR --to JFK, or another date.)');
  }
  console.log(
    `\n→ Ceiling for /air/offer_requests on this token: ${first.limit ?? '?'} requests per 60s window.`
  );

  // --- Stage 2 (opt-in): burst until 429 to confirm the limit empirically. ---
  if (args.burst > 0) {
    console.log(`\n── Burst: up to ${args.burst} sequential calls until 429 ──`);
    let ok = 0;
    for (let i = 1; i <= args.burst; i++) {
      const r = await offerRequest(token, args);
      if (r.status === 429) {
        console.log(`#${i}: HTTP 429 — limit hit. Succeeded before 429: ${ok}.`);
        console.log(`ratelimit-limit=${r.limit} reset=${r.reset}`);
        break;
      }
      ok++;
      if (i % 10 === 0 || r.remaining === '0') {
        console.log(`#${i}: HTTP ${r.status}  remaining=${r.remaining}`);
      }
      if (i === args.burst) {
        console.log(`Sent all ${args.burst} without a 429. remaining=${r.remaining}, limit=${r.limit}.`);
      }
    }
  }

  console.log('\nDone.');
}

main().catch((err) => {
  console.error('Probe failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
