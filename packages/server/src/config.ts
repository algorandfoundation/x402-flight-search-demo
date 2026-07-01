import { ALGORAND_TESTNET_CAIP2, USDC_TESTNET_ASA_ID } from '@x402/avm';

/**
 * Server configuration.
 *
 * NOTE: this module does NOT load `.env` — that is the executable entrypoint's
 * job (`index.ts` loads the monorepo-root `.env` before importing the app).
 * Keeping library code free of the dotenv side-effect makes `createApp`
 * hermetic in tests: it reads pure defaults, not the developer's `.env`.
 *
 * Prices are config-driven so they can be tuned without touching the route
 * wiring. `globalSeed` drives the deterministic flight generator.
 */

/**
 * Read a numeric env var, falling back to `fallback` when it is unset, empty,
 * or non-numeric. `Number(process.env.X ?? d)` is NOT enough: an empty-string
 * env var (e.g. `SEARCH_PRICE_USD=` in `.env`) is not nullish, so `??` keeps
 * it and `Number('') === 0` — silently advertising a $0.00 price.
 */
function numEnv(raw: string | undefined, fallback: number): number {
  if (raw == null || raw.trim() === '') return fallback;
  const n = Number(raw);
  return Number.isFinite(n) ? n : fallback;
}

/** Syntactically valid placeholder address (also the testnet facilitator feePayer). */
export const PLACEHOLDER_ADDRESS = 'ZMFK2OI7ZBD2U27ISERZC4S6LKM6WMFJPZQ4MYNJDZ2VNBNMBA67RA22AA';

/**
 * Pick the flight-data source. Default: Duffel when a `DUFFEL_TEST_TOKEN` is
 * present, else the deterministic mock generator. `FLIGHT_PROVIDER` forces a
 * choice ('mock' keeps the zero-setup demo even with a token; 'duffel' still
 * needs a token, else falls back to mock). Pure (env passed in) for testability.
 */
export function resolveFlightProvider(env: NodeJS.ProcessEnv = process.env): 'mock' | 'duffel' {
  const override = env.FLIGHT_PROVIDER?.trim().toLowerCase();
  const hasToken = !!env.DUFFEL_TEST_TOKEN?.trim();
  if (override === 'mock') return 'mock';
  if (override === 'duffel') return hasToken ? 'duffel' : 'mock';
  return hasToken ? 'duffel' : 'mock';
}

/**
 * Resolve the resource-server receive address (`payTo`). Precedence:
 *   MERCHANT_ADDRESS  → a DISTINCT merchant so a live settlement actually moves
 *                       USDC buyer→merchant;
 *   AVM_ADDRESS       → self-pay (merchant == buyer wallet);
 *   placeholder       → hermetic default (tests advertise this payTo).
 * Pure (env passed in) so the precedence is unit-testable without module resets.
 */
export function resolveMerchantAddress(env: NodeJS.ProcessEnv = process.env): string {
  const merchant = env.MERCHANT_ADDRESS?.trim();
  if (merchant) return merchant;
  const buyer = env.AVM_ADDRESS?.trim();
  if (buyer) return buyer;
  return PLACEHOLDER_ADDRESS;
}

export const config = {
  port: Number(process.env.PORT ?? 8787),
  clientOrigin: process.env.CLIENT_ORIGIN ?? 'http://localhost:5173',

  // ═══ DEMO POINT 6 — the facilitator + fee abstraction (see DEMO_WALKTHROUGH.md §5) ═══
  // The resource server does NO chain work: it forwards payments to this hosted
  // facilitator to verify + settle. And feePayerAddress (below) is the
  // facilitator's wallet — it pays the network fee, so the AGENT needs USDC to
  // spend but no ALGO to transact ("fee abstraction").
  //
  // x402 facilitator (GoPlausible testnet facilitator by default).
  facilitatorUrl: process.env.FACILITATOR_URL ?? 'https://facilitator.goplausible.xyz',

  // Merchant (resource server) receive address = `payTo`. Distinct MERCHANT_ADDRESS
  // when set (real buyer→merchant USDC movement), else the buyer wallet
  // (AVM_ADDRESS, self-pay), else the hermetic placeholder. See resolveMerchantAddress.
  merchantAddress: resolveMerchantAddress(),

  // Facilitator testnet fee payer (covers group fees via fee pooling). Echoed
  // into each route's PaymentRequirements `extra.feePayer` by ExactAvmScheme.
  feePayerAddress:
    process.env.FEE_PAYER_ADDRESS ?? 'ZMFK2OI7ZBD2U27ISERZC4S6LKM6WMFJPZQ4MYNJDZ2VNBNMBA67RA22AA',

  // CAIP-2 network id; defaults to the real Algorand testnet identifier.
  algorandTestnetCaip2: process.env.ALGORAND_TESTNET_CAIP2 ?? ALGORAND_TESTNET_CAIP2,

  // USDC testnet ASA id (decimals = 6).
  usdcTestnetAsaId: process.env.USDC_TESTNET_ASA_ID ?? USDC_TESTNET_ASA_ID,

  // Prices in USD (numeric dollars). search is a flat fee; enrich is N x the
  // unit price, where N is the batch size (/api/enrich/N for N in 1..4). The
  // app formats these into "$X.XX" PaymentRequirements price strings.
  searchPriceUsd: numEnv(process.env.SEARCH_PRICE_USD, 0.01),
  enrichUnitPriceUsd: numEnv(process.env.ENRICH_UNIT_PRICE_USD, 0.02),

  globalSeed: process.env.GLOBAL_SEED ?? 'x402-flight-demo',

  // Flight-data source. `duffelToken` (Duffel TEST token) enables live offers;
  // `flightProvider` is the resolved choice (see resolveFlightProvider).
  duffelToken: process.env.DUFFEL_TEST_TOKEN?.trim() || undefined,
  flightProvider: resolveFlightProvider()
};
