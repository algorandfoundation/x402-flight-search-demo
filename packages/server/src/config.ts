import 'dotenv/config';

/**
 * Server configuration.
 *
 * The x402 / on-chain fields (`avmAddress`, `algorandTestnetCaip2`,
 * `usdcTestnetAsaId`, `facilitatorUrl`) are the canonical, forward-looking
 * settings used once payment lands. The `globalSeed` drives the deterministic
 * generator.
 *
 * NOTE (scaffolding debt): `network`, `asset`, `priceUsd`, and `merchantAddress`
 * are legacy fields kept ONLY because the throwaway `payment.ts` stub still
 * reads them and `tsconfig` compiles every file under `src/`. They are unused by
 * the live routes and should be removed together with `payment.ts` when the real
 * x402 payment phase replaces it.
 */
export const config = {
  // Live / forward-looking settings.
  port: Number(process.env.PORT ?? 8787),
  clientOrigin: process.env.CLIENT_ORIGIN ?? 'http://localhost:5173',
  facilitatorUrl: process.env.FACILITATOR_URL ?? 'http://localhost:8788',
  avmAddress: process.env.AVM_ADDRESS ?? 'TODO_ALGORAND_ADDRESS',
  algorandTestnetCaip2: process.env.ALGORAND_TESTNET_CAIP2 ?? 'algorand:testnet',
  usdcTestnetAsaId: process.env.USDC_TESTNET_ASA_ID ?? '10458941',
  globalSeed: process.env.GLOBAL_SEED ?? 'x402-flight-demo',

  // Legacy fields (see NOTE above) — only consumed by the throwaway payment.ts.
  network: process.env.NETWORK ?? 'algorand-testnet',
  asset: process.env.PAYMENT_ASSET ?? 'USDC_TESTNET',
  priceUsd: process.env.SEARCH_PRICE_USD ?? '0.005',
  merchantAddress: process.env.MERCHANT_ADDRESS ?? 'TODO_ALGORAND_ADDRESS'
};
