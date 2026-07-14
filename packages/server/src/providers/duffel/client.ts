/**
 * Thin Duffel offer-search client. ONE network call: POST /air/offer_requests
 * (offers returned inline). Reads the rate-limit headers and retries once on a
 * 429 after waiting for `ratelimit-reset`. Search-only — never creates orders.
 *
 * Failures surface as a typed `DuffelUpstreamError` whose `status` is the HTTP
 * code the resource server should return (502 upstream / 503 rate-limited), so
 * the handler's `sendError` maps it without inspecting the cause.
 */

import type { DuffelOffer, DuffelOfferRequestResponse } from './types.js';

const DEFAULT_BASE_URL = 'https://api.duffel.com';
const DEFAULT_VERSION = 'v2';
const MAX_RATE_LIMIT_WAIT_MS = 65_000;

export class DuffelUpstreamError extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message);
    this.name = 'DuffelUpstreamError';
  }
}

export interface DuffelSearchParams {
  from: string;
  to: string;
  date: string; // YYYY-MM-DD
  cabinClass?: string; // default 'economy'
  maxConnections?: number; // maps to slice max_connections (0 = nonstop only)
}

export interface DuffelClientOpts {
  token: string;
  baseUrl?: string;
  version?: string;
  /** Injectable for tests; defaults to global fetch. */
  fetchImpl?: typeof fetch;
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** ms to wait until `ratelimit-reset` (RFC-2616 date), bounded; 1s fallback. */
function waitMsFromResetHeader(reset: string | null): number {
  if (!reset) return 1000;
  const resetMs = Date.parse(reset) - Date.now();
  if (!Number.isFinite(resetMs) || resetMs <= 0) return 1000;
  return Math.min(resetMs + 250, MAX_RATE_LIMIT_WAIT_MS);
}

function buildBody(params: DuffelSearchParams): string {
  const slice: Record<string, unknown> = {
    origin: params.from,
    destination: params.to,
    departure_date: params.date
  };
  if (params.maxConnections != null) slice.max_connections = params.maxConnections;
  return JSON.stringify({
    data: {
      slices: [slice],
      passengers: [{ type: 'adult' }],
      cabin_class: params.cabinClass ?? 'economy'
    }
  });
}

/**
 * Fetch offers for a one-way search. Retries once on 429. Throws
 * DuffelUpstreamError on non-2xx or network failure.
 */
export async function searchOffers(
  params: DuffelSearchParams,
  opts: DuffelClientOpts
): Promise<DuffelOffer[]> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const url = `${opts.baseUrl ?? DEFAULT_BASE_URL}/air/offer_requests`;
  const body = buildBody(params);
  const headers = {
    Authorization: `Bearer ${opts.token}`,
    'Duffel-Version': opts.version ?? DEFAULT_VERSION,
    Accept: 'application/json',
    'Content-Type': 'application/json'
  };

  for (let attempt = 0; attempt < 2; attempt++) {
    let res: Response;
    try {
      res = await fetchImpl(url, { method: 'POST', headers, body });
    } catch (err) {
      throw new DuffelUpstreamError(502, `Duffel request failed: ${err instanceof Error ? err.message : err}`);
    }

    if (res.status === 429 && attempt === 0) {
      await sleep(waitMsFromResetHeader(res.headers.get('ratelimit-reset')));
      continue; // retry once
    }
    if (res.status === 429) {
      throw new DuffelUpstreamError(503, 'Duffel rate limit exceeded; retry shortly.');
    }
    if (!res.ok) {
      throw new DuffelUpstreamError(502, `Duffel returned HTTP ${res.status}.`);
    }

    const json = (await res.json()) as DuffelOfferRequestResponse;
    return json.data?.offers ?? [];
  }

  // Unreachable (loop returns or throws), but satisfies the type checker.
  throw new DuffelUpstreamError(502, 'Duffel request failed.');
}
