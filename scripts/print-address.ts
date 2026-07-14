/**
 * Print the agent wallet address derived from AVM_PRIVATE_KEY.
 *
 * Thin I/O shell — no network. Run: `npx tsx scripts/print-address.ts`.
 */
import 'dotenv/config';
import { deriveAddress } from '@x402-flight-scaffold/agent';

function main(): void {
  const base64Key = process.env.AVM_PRIVATE_KEY;
  if (!base64Key) {
    console.error('AVM_PRIVATE_KEY is not set. Run `npx tsx scripts/gen-key.ts` and save it to .env.');
    process.exit(1);
  }

  const address = deriveAddress(base64Key);
  console.log(address);
  console.log('');
  console.log('Funding hint: fund with ~0.3 ALGO (covers 0.2 min-balance + the one-time');
  console.log('opt-in fee + headroom) and TestNet USDC (ASA USDC_TESTNET_ASA_ID), then run');
  console.log('  npx tsx scripts/optin.ts');
}

main();
