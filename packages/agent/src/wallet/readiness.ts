/**
 * Pure, offline readiness logic for the buyer wallet.
 *
 * The agent pays per call in TestNet USDC. Critically, under x402 the
 * facilitator's `feePayer` covers the Algorand transaction fees, so the wallet
 * needs NO ALGO to make payments. The ONLY ALGO the wallet ever spends is the
 * one-time USDC ASA opt-in fee. It still must hold enough ALGO to satisfy the
 * account minimum balance (base account + one ASA).
 *
 * All functions here are pure (no network, no I/O) so they can be unit-tested
 * as the offline gate. Scripts feed in already-fetched on-chain numbers.
 */

/**
 * Minimum ALGO (µALGO) the wallet must hold to be viable: 0.1 ALGO base account
 * minimum + 0.1 ALGO for holding one ASA (USDC). = 0.2 ALGO.
 */
export const MIN_BALANCE_MICRO_ALGO = 200_000;

/** Flat fee (µALGO) for the one-time USDC opt-in transaction. */
export const OPT_IN_FEE_MICRO_ALGO = 1_000;

/**
 * Suggested minimum to fund a fresh wallet so it can both meet the min balance
 * AND afford the one-time opt-in fee. = 0.201 ALGO. (Fund with headroom in
 * practice — see the funding hint in scripts.)
 */
export const FUNDABLE_MICRO_ALGO = MIN_BALANCE_MICRO_ALGO + OPT_IN_FEE_MICRO_ALGO;

const MICRO_ALGO_PER_ALGO = 1_000_000;
const MICRO_USDC_PER_USDC = 1_000_000;

function formatAlgo(microAlgo: number): string {
  return `${(microAlgo / MICRO_ALGO_PER_ALGO).toFixed(6)} ALGO`;
}

function formatUsdc(microUsdc: number): string {
  return `${(microUsdc / MICRO_USDC_PER_USDC).toFixed(6)} USDC`;
}

export interface ReadinessInput {
  /** Wallet ALGO balance in µALGO (microAlgos). */
  algoMicroAlgo: number;
  /** Whether the wallet is opted in to the USDC ASA. */
  usdcOptedIn: boolean;
  /** Wallet USDC holding in µUSDC (6-decimal base units). */
  usdcMicroUsdc: number;
  /** Required USDC (µUSDC) for the run — typically the budget cap. */
  usdcThresholdMicroUsdc: number;
  /** Override the ALGO min-balance check (defaults to MIN_BALANCE_MICRO_ALGO). */
  minBalanceMicroAlgo?: number;
}

export interface ReadinessCheck {
  name: string;
  ok: boolean;
  /** Human-readable detail (read live at the demo) with actual-vs-required. */
  detail: string;
}

export interface ReadinessReport {
  ready: boolean;
  checks: ReadinessCheck[];
  summary: string;
}

/**
 * Evaluate whether the wallet is ready to operate. Three independent checks:
 *   1. ALGO min balance  — covers account + ASA minimum (for the opt-in).
 *   2. USDC opted-in      — wallet holds the USDC ASA.
 *   3. USDC funded        — holding >= threshold (budget cap).
 *
 * `ready` is true iff all three pass. Pure; safe to call on the common
 * unfunded/un-opted-in state (just yields failing checks).
 */
export function evaluateReadiness(input: ReadinessInput): ReadinessReport {
  const minBalance = input.minBalanceMicroAlgo ?? MIN_BALANCE_MICRO_ALGO;

  const algoOk = input.algoMicroAlgo >= minBalance;
  const algoCheck: ReadinessCheck = {
    name: 'ALGO minimum balance',
    ok: algoOk,
    detail: algoOk
      ? `holds ${formatAlgo(input.algoMicroAlgo)} (>= required ${formatAlgo(minBalance)})`
      : `short by ${formatAlgo(minBalance - input.algoMicroAlgo)}: ` +
        `holds ${formatAlgo(input.algoMicroAlgo)}, requires ${formatAlgo(minBalance)} ` +
        `(fund the account)`
  };

  const optInCheck: ReadinessCheck = {
    name: 'USDC opt-in',
    ok: input.usdcOptedIn,
    detail: input.usdcOptedIn
      ? 'opted in to the USDC ASA'
      : 'not opted in to the USDC ASA (run the optin script)'
  };

  const usdcOk = input.usdcMicroUsdc >= input.usdcThresholdMicroUsdc;
  const usdcCheck: ReadinessCheck = {
    name: 'USDC balance',
    ok: usdcOk,
    detail: usdcOk
      ? `holds ${formatUsdc(input.usdcMicroUsdc)} (>= required ${formatUsdc(input.usdcThresholdMicroUsdc)})`
      : `short by ${formatUsdc(input.usdcThresholdMicroUsdc - input.usdcMicroUsdc)}: ` +
        `holds ${formatUsdc(input.usdcMicroUsdc)}, requires ${formatUsdc(input.usdcThresholdMicroUsdc)} ` +
        `(get TestNet USDC)`
  };

  const checks = [algoCheck, optInCheck, usdcCheck];
  const ready = checks.every((c) => c.ok);

  const feeNote =
    'Note: payments need NO ALGO for fees — the facilitator feePayer covers them. ' +
    'The only ALGO this wallet spends is the one-time USDC opt-in fee.';
  const summary = ready
    ? `READY: all checks pass. ${feeNote}`
    : `NOT READY: ${checks.filter((c) => !c.ok).map((c) => c.name).join(', ')} failing. ${feeNote}`;

  return { ready, checks, summary };
}
