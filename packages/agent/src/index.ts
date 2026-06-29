import { pathToFileURL, fileURLToPath } from 'node:url';

// Public surface of the agent package: the buyer-wallet pure logic
// (address derivation + readiness evaluation). Importing this module is
// side-effect free — no dotenv read, no console output, no I/O — so tests and
// scripts can import the logic without booting the skeleton.
export * from './wallet/index.js';

// Paid MCP flight tools + hard budget gate (T4.1). Also side-effect free.
export * from './tools/index.js';

// Autonomous model-driven flight-search loop (T5.1). Side-effect free.
export * from './agent/index.js';

// Phase 7 — live runtime composition root + HTTP/SSE server. Side-effect free.
export * from './runtime/index.js';
export * from './server/index.js';

// Live entrypoint for the autonomous flight-search agent (Phase 7). Loads `.env`,
// assembles the real deps (Gemini via @ai-sdk/google, the funded buyer wallet signer,
// a TestNet AlgorandClient, the paid MCP tools behind the hard budget gate), and
// serves the SSE endpoint the chat UI streams from.
async function main(): Promise<void> {
  // Load the monorepo-ROOT .env regardless of cwd. `npm run dev -w <pkg>` runs
  // with cwd = the package dir, so plain `dotenv/config` (cwd-relative) loads
  // packages/agent/.env (which doesn't exist) and the required keys look
  // "missing". Resolve the root .env relative to THIS file instead.
  const { config: loadEnv } = await import('dotenv');
  loadEnv({ path: fileURLToPath(new URL('../../../.env', import.meta.url)) });
  const { buildLiveAgentDeps } = await import('./runtime/index.js');
  const { createAgentServer, STREAM_PATH } = await import('./server/index.js');

  const deps = buildLiveAgentDeps();
  const port = Number(process.env.AGENT_PORT ?? 8788);
  const server = createAgentServer(deps);
  server.listen(port, () => {
    console.log(
      `Agent SSE server listening on http://localhost:${port}${STREAM_PATH}\n` +
        `  model:    ${deps.meta.modelId}\n` +
        `  fallback: ${
          deps.meta.modelChain.length > 1
            ? deps.meta.modelChain.slice(1).join(' → ')
            : '(none)'
        }\n` +
        `  resource: ${deps.meta.resourceBaseUrl}\n` +
        `  algod:    ${deps.meta.algodServer}\n` +
        `  buyer:    ${deps.meta.buyerAddress}\n` +
        `  cap:      ${deps.budgetCapMicroUsdc.toString()} micro-USDC`
    );
  });
}

// Only run main() when this module is executed directly (e.g. `tsx src/index.ts`
// or `npm run dev`), never when imported as a library.
const isMain =
  Boolean(process.argv[1]) && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  void main();
}
