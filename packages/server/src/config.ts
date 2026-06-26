import { ALGORAND_TESTNET_CAIP2, USDC_TESTNET_ASA_ID } from '@x402/avm';

/**
 * Server configuration.
 *
 * NOTE: this module does NOT load `.env` — that is the executable entrypoint's
 * job (`index.ts` does `import 'dotenv/config'` before importing the app).
 * Keeping library code free of the dotenv side-effect makes `createApp`
 * hermetic in tests: it reads pure defaults, not the developer's `.env`.
 *
 * All fields are forward-looking x402 / on-chain settings. Prices are
 * config-driven so they can be tuned in a later phase without touching route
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

export const config = {
  port: Number(process.env.PORT ?? 8787),
  clientOrigin: process.env.CLIENT_ORIGIN ?? 'http://localhost:5173',

  // x402 facilitator (GoPlausible testnet facilitator by default).
  facilitatorUrl: process.env.FACILITATOR_URL ?? 'https://facilitator.goplausible.xyz',

  // Merchant (resource server) receive address. PLACEHOLDER: a syntactically
  // valid, checksummed 58-char Algorand testnet address. The real funded
  // merchant address lands in Phase 3 via AVM_ADDRESS.
  avmAddress:
    process.env.AVM_ADDRESS ?? 'ZMFK2OI7ZBD2U27ISERZC4S6LKM6WMFJPZQ4MYNJDZ2VNBNMBA67RA22AA',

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

  globalSeed: process.env.GLOBAL_SEED ?? 'x402-flight-demo'
};
