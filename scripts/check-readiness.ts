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
 */
import 'dotenv/config';
import algosdk from 'algosdk';
import { deriveAddress, evaluateReadiness } from '@x402-flight-scaffold/agent';

const DEFAULT_ALGOD_URL = 'https://testnet-api.algonode.cloud';
const DEFAULT_USDC_ASA_ID = 10458941;
const FALLBACK_USDC_THRESHOLD_MICRO = 100_000; // $0.10

async function main(): Promise<void> {
  const base64Key = process.env.AVM_PRIVATE_KEY;
  if (!base64Key) {
    console.error('AVM_PRIVATE_KEY is not set. Run `npx tsx scripts/gen-key.ts` and save it to .env.');
    process.exit(1);
  }

  const algodUrl = process.env.ALGOD_TESTNET_URL || DEFAULT_ALGOD_URL;
  const assetIndex = Number(process.env.USDC_TESTNET_ASA_ID) || DEFAULT_USDC_ASA_ID;

  const usdcThreshold = Number(process.env.BUDGET_CAP_MICRO_USDC) || FALLBACK_USDC_THRESHOLD_MICRO;
  if (!process.env.BUDGET_CAP_MICRO_USDC) {
    console.log(
      `(BUDGET_CAP_MICRO_USDC not set — using fallback threshold ${FALLBACK_USDC_THRESHOLD_MICRO} µUSDC = $0.10)`
    );
  }

  const address = deriveAddress(base64Key);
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
