/**
 * Check whether the agent wallet is ready to operate (ALGO min balance, USDC
 * opted-in, USDC funded). Pretty-prints the readiness report.
 *
 * Thin I/O shell — hits the live network for account state, then delegates to
 * the pure `evaluateReadiness`. Exit 0 if ready, 1 if not (scriptable). Never
 * crashes on the common unfunded / un-opted-in state.
 *
 * Run: `npx tsx scripts/check-readiness.ts`.
 *
 * Env: AVM_PRIVATE_KEY (required), ALGOD_TESTNET_URL (default algonode),
 *      USDC_TESTNET_ASA_ID (default 10458941),
 *      BUDGET_CAP_MICRO_USDC (USDC threshold; default 100_000 = $0.10).
 *
 * Pass `--merchant` to check the DISTINCT merchant wallet (MERCHANT_PRIVATE_KEY)
 * instead — it needs ALGO min-balance + USDC opt-in to RECEIVE, but no USDC
 * balance of its own, so the USDC-funded gate is informational for it.
 */
import 'dotenv/config';
import algosdk from 'algosdk';
import { deriveAddress, evaluateReadiness } from '@x402-flight-scaffold/agent';

const DEFAULT_ALGOD_URL = 'https://testnet-api.algonode.cloud';
const DEFAULT_USDC_ASA_ID = 10458941;
const FALLBACK_USDC_THRESHOLD_MICRO = 100_000; // $0.10

async function main(): Promise<void> {
  const useMerchant = process.argv.includes('--merchant');
  // Resolve the account to inspect. Readiness is READ-ONLY, so for --merchant a
  // public MERCHANT_ADDRESS is enough — MERCHANT_PRIVATE_KEY is optional and,
  // when present, must derive the same address (guards the .env paste error).
  const address = resolveCheckAddress(useMerchant);

  const algodUrl = process.env.ALGOD_TESTNET_URL || DEFAULT_ALGOD_URL;
  const assetIndex = Number(process.env.USDC_TESTNET_ASA_ID) || DEFAULT_USDC_ASA_ID;

  const usdcThreshold = Number(process.env.BUDGET_CAP_MICRO_USDC) || FALLBACK_USDC_THRESHOLD_MICRO;
  if (!process.env.BUDGET_CAP_MICRO_USDC) {
    console.log(
      `(BUDGET_CAP_MICRO_USDC not set — using fallback threshold ${FALLBACK_USDC_THRESHOLD_MICRO} µUSDC = $0.10)`
    );
  }

  const algodClient = new algosdk.Algodv2('', algodUrl, '');

  console.log(`Address: ${address}`);
  console.log(`Algod: ${algodUrl}`);
  console.log('');

  // Fetch on-chain state. A never-funded account 404s — treat as all zeros /
  // not opted in rather than crashing.
  let algoMicroAlgo = 0;
  let usdcOptedIn = false;
  let usdcMicroUsdc = 0;

  try {
    const info = await algodClient.accountInformation(address).do();
    // algosdk v3 returns bigint amounts; values are well under 2^53 on TestNet.
    algoMicroAlgo = Number(info.amount ?? 0);
    const assets = (info.assets ?? []) as Array<{ assetId: bigint | number; amount: bigint | number }>;
    const holding = assets.find((a) => Number(a.assetId) === assetIndex);
    if (holding) {
      usdcOptedIn = true;
      usdcMicroUsdc = Number(holding.amount ?? 0);
    }
  } catch (err: unknown) {
    if (!isNotFound(err)) throw err;
    console.log('(Account not found on TestNet — never funded. Treating balances as zero.)');
    console.log('');
  }

  const report = evaluateReadiness({
    algoMicroAlgo,
    usdcOptedIn,
    usdcMicroUsdc,
    usdcThresholdMicroUsdc: usdcThreshold
  });

  for (const check of report.checks) {
    console.log(`${check.ok ? '✓' : '✗'} ${check.name}: ${check.detail}`);
  }
  console.log('');
  console.log(report.summary);

  process.exit(report.ready ? 0 : 1);
}

/**
 * Resolve which account to inspect. Buyer = AVM_PRIVATE_KEY (required). Merchant
 * (--merchant) = MERCHANT_ADDRESS (public address is sufficient for a read-only
 * check); MERCHANT_PRIVATE_KEY is optional and must match if both are set.
 */
function resolveCheckAddress(useMerchant: boolean): string {
  if (useMerchant) {
    const key = process.env.MERCHANT_PRIVATE_KEY?.trim();
    const addr = process.env.MERCHANT_ADDRESS?.trim();
    if (key) {
      const derived = deriveAddress(key);
      if (addr && addr !== derived) {
        console.error(
          `MERCHANT_ADDRESS (${addr}) != address derived from MERCHANT_PRIVATE_KEY (${derived}). ` +
            'Paste the matching pair from one `gen-key` run into .env.'
        );
        process.exit(1);
      }
      return derived;
    }
    if (addr) return addr; // address-only: read-only readiness check, no key needed
    console.error(
      'Set MERCHANT_ADDRESS to check the merchant (the public address is enough; ' +
        'MERCHANT_PRIVATE_KEY is optional and only needed to opt it in via scripts/optin.ts).'
    );
    process.exit(1);
  }
  const key = process.env.AVM_PRIVATE_KEY;
  if (!key) {
    console.error('AVM_PRIVATE_KEY is not set. Run `npx tsx scripts/gen-key.ts` and save it to .env.');
    process.exit(1);
  }
  return deriveAddress(key);
}

function isNotFound(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false;
  const e = err as { status?: number; response?: { status?: number }; message?: string };
  if (e.status === 404 || e.response?.status === 404) return true;
  return typeof e.message === 'string' && e.message.includes('404');
}

main().catch((err) => {
  console.error('Readiness check failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
