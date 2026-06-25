import 'dotenv/config';

// Skeleton entrypoint for the autonomous flight-search agent.
// Later phases wire up: Grok via @ai-sdk/xai, the x402 client (agent wallet
// signer), the paid MCP tools (search_flights / enrich_offers), the budget
// gate, and the streamed StructuredResponse. For now this just boots.
function main(): void {
  console.log('agent skeleton');
}

main();
