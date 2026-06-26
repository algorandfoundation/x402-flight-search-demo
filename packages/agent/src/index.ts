import { pathToFileURL } from 'node:url';

// Public surface of the agent package: the buyer-wallet pure logic
// (address derivation + readiness evaluation). Importing this module is
// side-effect free — no dotenv read, no console output, no I/O — so tests and
// scripts can import the logic without booting the skeleton.
export * from './wallet/index.js';

// Paid MCP flight tools + hard budget gate (T4.1). Also side-effect free.
export * from './tools/index.js';

// Autonomous model-driven flight-search loop (T5.1). Side-effect free.
export * from './agent/index.js';

// Skeleton entrypoint for the autonomous flight-search agent.
// Later phases wire up: Grok via @ai-sdk/xai, the x402 client (agent wallet
// signer), the paid MCP tools (search_flights / enrich_offers), the budget
// gate, and the streamed StructuredResponse. For now this just boots.
async function main(): Promise<void> {
  await import('dotenv/config');
  console.log('agent skeleton');
}

// Only run main() when this module is executed directly (e.g. `tsx src/index.ts`
// or `npm run dev`), never when imported as a library.
const isMain =
  Boolean(process.argv[1]) && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  void main();
}
