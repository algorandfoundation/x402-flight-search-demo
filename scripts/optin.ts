/**
 * Idempotent USDC ASA opt-in for the agent wallet.
 *
 * Derives the address from AVM_PRIVATE_KEY, checks whether it already holds the
 * USDC ASA, and if so exits 0 with no transaction. Otherwise it builds, signs,
 * and sends a 0-amount self asset-transfer (the opt-in) and waits for
 * confirmation.
 *
 * Thin I/O shell — hits the live network. Run: `npx tsx scripts/optin.ts`.
 *
 * Env: AVM_PRIVATE_KEY (required), ALGOD_TESTNET_URL (default algonode),
 *      USDC_TESTNET_ASA_ID (default 10458941).
 */
import 'dotenv/config';
import algosdk from 'algosdk';
import { deriveAddress, secretKeyFromBase64 } from '@x402-flight-scaffold/agent';

const DEFAULT_ALGOD_URL = 'https://testnet-api.algonode.cloud';
const DEFAULT_USDC_ASA_ID = 10458941;

async function main(): Promise<void> {
  const base64Key = process.env.AVM_PRIVATE_KEY;
  if (!base64Key) {
    console.error('AVM_PRIVATE_KEY is not set. Run `npx tsx scripts/gen-key.ts` and save it to .env.');
    process.exit(1);
  }

  const algodUrl = process.env.ALGOD_TESTNET_URL || DEFAULT_ALGOD_URL;
  const assetIndex = Number(process.env.USDC_TESTNET_ASA_ID) || DEFAULT_USDC_ASA_ID;

  const sk = secretKeyFromBase64(base64Key);
  const address = deriveAddress(base64Key);
  const algodClient = new algosdk.Algodv2('', algodUrl, '');

  console.log(`Address: ${address}`);
  console.log(`USDC ASA: ${assetIndex}`);
  console.log(`Algod: ${algodUrl}`);

  // Check current holdings; handle never-funded (404) gracefully.
  let assets: Array<{ assetId: bigint | number; amount: bigint | number }> = [];
  try {
    const info = await algodClient.accountInformation(address).do();
    assets = (info.assets ?? []) as typeof assets;
  } catch (err: unknown) {
    if (isNotFound(err)) {
      console.error('Account not found on TestNet (never funded). Fund the account first:');
      console.error('  fund the address with ~0.3 ALGO via the TestNet dispenser, then re-run.');
      process.exit(1);
    }
    throw err;
  }

  const alreadyOptedIn = assets.some((a) => Number(a.assetId) === assetIndex);
  if (alreadyOptedIn) {
    console.log('Already opted in to USDC — nothing to do.');
    return;
  }

  // Build, sign, and send the 0-amount self asset-transfer (opt-in).
  const suggestedParams = await algodClient.getTransactionParams().do();
  const note = new TextEncoder().encode('x402-flight-demo:usdc-optin');
  const txn = algosdk.makeAssetTransferTxnWithSuggestedParamsFromObject({
    sender: address,
    receiver: address,
    amount: 0,
    assetIndex,
    suggestedParams,
    note
  });

  const signed = txn.signTxn(sk);
  const { txid } = await algodClient.sendRawTransaction(signed).do();
  console.log(`Opt-in submitted, txid: ${txid}. Waiting for confirmation...`);
  await algosdk.waitForConfirmation(algodClient, txid, 4);
  console.log(`Opted in to USDC. txid: ${txid}`);
}

function isNotFound(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false;
  const e = err as { status?: number; response?: { status?: number }; message?: string };
  if (e.status === 404 || e.response?.status === 404) return true;
  return typeof e.message === 'string' && e.message.includes('404');
}

main().catch((err) => {
  console.error('Opt-in failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
