/**
 * T7.2 — MANUAL live end-to-end smoke against real Gemini + real Algorand TestNet
 * + the hosted GoPlausible facilitator. This is NOT part of the offline gate
 * (`npm test`) — it spends real TestNet USDC and calls the real model.
 *
 * What it does (single command, self-contained):
 *   1. Validates env and derives buyer (AVM_PRIVATE_KEY) + merchant (payTo) addrs.
 *   2. Reads buyer + merchant USDC balances BEFORE.
 *   3. Boots the x402-gated resource server in-process (real facilitator).
 *   4. Builds the live agent deps and runs `runFlightAgent` on the hero prompt
 *      (override by passing a prompt as args), printing the streamed events.
 *   5. Reads balances AFTER and prints the deltas — with a DISTINCT merchant you
 *      should see buyer −spent / merchant +spent (real on-chain fund movement);
 *      with self-pay (merchant == buyer) the net is ~zero and only the in-memory
 *      cap gate tells the allowance story.
 *
 * Run (after the rehearsal checklist provisioning):
 *   npx tsx scripts/smoke-testnet.ts
 *   npx tsx scripts/smoke-testnet.ts "Cheapest one-way SFO to JFK on August 3rd."
 *
 * Env: GOOGLE_GENERATIVE_AI_API_KEY, AVM_PRIVATE_KEY (required); MERCHANT_ADDRESS
 *      (recommended, distinct merchant); ALGOD_TESTNET_URL, USDC_TESTNET_ASA_ID,
 *      BUDGET_CAP_MICRO_USDC, SEARCH_PRICE_USD, ENRICH_UNIT_PRICE_USD, GEMINI_MODEL.
 */
import 'dotenv/config';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import algosdk from 'algosdk';
import { deriveAddress } from '@x402-flight-scaffold/agent';
import { microToUsd } from '@x402-flight-scaffold/shared';

const DEFAULT_ALGOD_URL = 'https://testnet-api.algonode.cloud';
const DEFAULT_USDC_ASA_ID = 10458941;

const HERO_PROMPT =
  'Find me a one-way flight from Denver to Boston on July 12th, leaving early morning, ' +
  'nonstop if you can. I care most about low carbon emissions, then price, then departure time.';

function requireEnv(key: string): string {
  const v = process.env[key];
  if (!v || v.trim() === '') {
    console.error(`Missing required env var ${key} (see .env.example / the rehearsal checklist).`);
    process.exit(1);
  }
  return v.trim();
}

/** Read an account's USDC (ASA) balance in micro-USDC; 0 if unfunded / not opted in. */
async function usdcMicro(
  client: algosdk.Algodv2,
  address: string,
  asaId: number
): Promise<bigint> {
  try {
    const info = await client.accountInformation(address).do();
    const assets = (info.assets ?? []) as Array<{ assetId: bigint | number; amount: bigint | number }>;
    const holding = assets.find((a) => Number(a.assetId) === asaId);
    return holding ? BigInt(holding.amount) : 0n;
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes('404')) return 0n; // never funded
    throw err;
  }
}

function explorer(address: string): string {
  return `https://lora.algokit.io/testnet/account/${address}`;
}

/**
 * Poll an account's USDC balance until it has risen by at least `targetDelta`
 * (the full settled spend) or timeout. Waiting for the FULL delta — not just the
 * first change — avoids reading mid-propagation when several calls settle in
 * sequence (the first settlement lands before the rest reach the read node).
 */
async function pollUsdcUntilDelta(
  client: algosdk.Algodv2,
  address: string,
  asaId: number,
  before: bigint,
  targetDelta: bigint,
  timeoutMs: number
): Promise<bigint> {
  const start = Date.now();
  let current = before;
  while (Date.now() - start < timeoutMs) {
    current = await usdcMicro(client, address, asaId);
    if (current - before >= targetDelta) return current;
    await new Promise((r) => setTimeout(r, 1500));
  }
  return current;
}

async function main(): Promise<void> {
  const buyerKey = requireEnv('AVM_PRIVATE_KEY');
  requireEnv('GOOGLE_GENERATIVE_AI_API_KEY');

  const algodUrl = process.env.ALGOD_TESTNET_URL || DEFAULT_ALGOD_URL;
  const asaId = Number(process.env.USDC_TESTNET_ASA_ID) || DEFAULT_USDC_ASA_ID;
  const algod = new algosdk.Algodv2('', algodUrl, '');

  const buyer = deriveAddress(buyerKey);
  const { resolveMerchantAddress } = await import('../packages/server/src/config.js');
  const merchant = resolveMerchantAddress(process.env);
  const selfPay = merchant === buyer;

  // Guard the easy .env paste error: if MERCHANT_PRIVATE_KEY is set alongside
  // MERCHANT_ADDRESS, they MUST be the same account — otherwise readiness/opt-in
  // greens one account while payments settle to another (un-opted-in) → live
  // payment_failed despite a ✓ readiness check.
  const merchantKey = process.env.MERCHANT_PRIVATE_KEY?.trim();
  if (merchantKey && process.env.MERCHANT_ADDRESS?.trim()) {
    const derived = deriveAddress(merchantKey);
    if (derived !== merchant) {
      console.error(
        `MERCHANT_ADDRESS (${merchant}) != address derived from MERCHANT_PRIVATE_KEY (${derived}).\n` +
          'Paste the matching address/key pair from a single `gen-key` run into .env.'
      );
      process.exit(1);
    }
  }

  console.log('=== x402 flight-search — LIVE TestNet smoke ===');
  console.log(`buyer (agent wallet): ${buyer}`);
  console.log(`merchant (payTo):     ${merchant}${selfPay ? '  ⚠ SELF-PAY (same as buyer)' : ''}`);
  console.log(`algod:                ${algodUrl}`);
  console.log(`USDC ASA:             ${asaId}`);
  if (selfPay) {
    console.log(
      '⚠ merchant == buyer → settlements are USDC self-transfers; balances net ~zero.\n' +
        '  Set MERCHANT_ADDRESS to a distinct, USDC-opted-in wallet to see real movement.'
    );
  }
  console.log('');

  const buyerBefore = await usdcMicro(algod, buyer, asaId);
  const merchantBefore = selfPay ? buyerBefore : await usdcMicro(algod, merchant, asaId);
  console.log(`buyer USDC before:    $${microToUsd(buyerBefore)}`);
  console.log(`merchant USDC before: $${microToUsd(merchantBefore)}`);
  console.log('');

  // Boot the gated resource server in-process (real GoPlausible facilitator).
  const { createApp } = await import('../packages/server/src/app.js');
  const app = createApp();
  const server: Server = app.listen(0);
  await new Promise<void>((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  const port = (server.address() as AddressInfo).port;
  process.env.RESOURCE_SERVER_URL = `http://127.0.0.1:${port}`;
  console.log(`resource server:      ${process.env.RESOURCE_SERVER_URL} (in-process)`);

  // Build the live deps AFTER RESOURCE_SERVER_URL is set so tools target it.
  const { buildLiveAgentDeps, runFlightAgent } = await import('@x402-flight-scaffold/agent');
  const deps = buildLiveAgentDeps();
  console.log(`model:                ${deps.meta.modelId}`);
  console.log(`budget cap:           $${microToUsd(deps.budgetCapMicroUsdc)}`);
  console.log('');

  const prompt = process.argv.slice(2).filter((a) => !a.startsWith('--')).join(' ') || HERO_PROMPT;
  console.log(`prompt: ${prompt}\n`);
  console.log('--- streamed events ---');

  const tools = deps.makeTools();
  let response;
  try {
    response = await runFlightAgent({
      message: prompt,
      model: deps.model,
      tools,
      budgetCapMicroUsdc: deps.budgetCapMicroUsdc,
      searchPriceMicroUsdc: deps.searchPriceMicroUsdc,
      enrichUnitPriceMicroUsdc: deps.enrichUnitPriceMicroUsdc,
      currency: deps.currency,
      onEvent: (e) => {
        if (e.type === 'step') {
          const calls = e.toolResults
            .map((r) => `${r.tool}:${r.status}${r.paidMicroUsdc ? ` ($${microToUsd(BigInt(r.paidMicroUsdc))})` : ''}`)
            .join(', ');
          console.log(`  step ${e.stepNumber}: ${calls || '(no tool calls)'}`);
        } else if (e.type === 'error') {
          console.log(`  ERROR: ${e.reason}`);
        }
      }
    });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  console.log('\n--- composed response ---');
  console.log(`summary: ${response.summary}`);
  console.log(`recommendation: ${response.recommendation.flightId} — ${response.recommendation.reason}`);
  console.log(
    `payment: spent ${response.payment.spent} of ${response.payment.cap} ` +
      `(stoppedReason: ${response.payment.stoppedReason}); calls:`
  );
  for (const c of response.payment.calls) {
    console.log(`  - ${c.tool}${c.count ? `/${c.count}` : ''} ${c.price}`);
  }

  // Settlement + the read node lag the response; poll the merchant balance to
  // move (don't trust a single immediate read — it can show a stale $0 on a
  // successful settlement). Skip polling when nothing settled or on self-pay.
  console.log('\n--- on-chain USDC delta ---');
  const settledMicro = tools.getSpentMicroUsdc();
  let merchantAfter: bigint;
  if (selfPay) {
    merchantAfter = await usdcMicro(algod, merchant, asaId);
  } else if (settledMicro === 0n) {
    merchantAfter = merchantBefore; // nothing paid → no movement expected
  } else {
    merchantAfter = await pollUsdcUntilDelta(algod, merchant, asaId, merchantBefore, settledMicro, 30_000);
    if (merchantAfter - merchantBefore < settledMicro) {
      console.log('  (merchant delta below settled spend after 30s — settlement may still be propagating; check the explorer)');
    }
  }
  const buyerAfter = selfPay ? merchantAfter : await usdcMicro(algod, buyer, asaId);
  const buyerDelta = buyerAfter - buyerBefore;
  const merchantDelta = merchantAfter - merchantBefore;
  console.log(`buyer USDC after:     $${microToUsd(buyerAfter)}  (delta ${signed(buyerDelta)})`);
  console.log(`merchant USDC after:  $${microToUsd(merchantAfter)}  (delta ${signed(merchantDelta)})`);
  // Reconcile the headline delta with the settled spend the tools reported.
  if (!selfPay) {
    const reconciles = merchantDelta === settledMicro;
    console.log(
      `reconcile: merchant +${signed(merchantDelta)} vs settled spend $${microToUsd(settledMicro)} → ` +
        (reconciles ? 'MATCH ✓' : 'MISMATCH (propagation lag or partial settle — recheck explorer)')
    );
  }
  console.log('');
  console.log(`buyer explorer:    ${explorer(buyer)}`);
  if (!selfPay) console.log(`merchant explorer: ${explorer(merchant)}`);
}

/** Format a signed micro-USDC delta as "+$0.05" / "-$0.05" / "$0". */
function signed(microDelta: bigint): string {
  if (microDelta === 0n) return '$0';
  const sign = microDelta > 0n ? '+' : '-';
  const abs = microDelta < 0n ? -microDelta : microDelta;
  return `${sign}$${microToUsd(abs)}`;
}

main().catch((err) => {
  console.error('\nSmoke failed:', err instanceof Error ? err.stack ?? err.message : err);
  process.exit(1);
});
