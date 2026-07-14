/**
 * Generate a fresh Algorand TestNet account for the agent buyer wallet.
 *
 * Prints the base64-encoded 64-byte secret key, the address, and the mnemonic.
 * Thin I/O shell — no network. Run: `npx tsx scripts/gen-key.ts`.
 */
import algosdk from 'algosdk';

function main(): void {
  const account = algosdk.generateAccount();
  const base64Key = Buffer.from(account.sk).toString('base64');
  const mnemonic = algosdk.secretKeyToMnemonic(account.sk);
  const address = account.addr.toString();

  console.log('========================================================================');
  console.log(' TestNet play-money ONLY — never reuse this key on MainNet.');
  console.log(' Save AVM_PRIVATE_KEY (base64) + AVM_ADDRESS to your .env file.');
  console.log('========================================================================');
  console.log('');
  console.log(`AVM_ADDRESS=${address}`);
  console.log(`AVM_PRIVATE_KEY=${base64Key}`);
  console.log('');
  console.log('Mnemonic (backup only — do NOT put in .env):');
  console.log(`  ${mnemonic}`);
  console.log('');
  console.log('Next: fund the address with ~0.3 ALGO + TestNet USDC, then run');
  console.log('  npx tsx scripts/optin.ts');
}

main();
