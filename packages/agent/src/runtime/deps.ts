/**
 * Phase 7 — LIVE runtime composition root for the autonomous agent.
 *
 * Assembles the real dependencies the SSE server needs to run `runFlightAgent`
 * against the REAL Grok model, the REAL funded buyer wallet, and the REAL
 * Algorand TestNet, talking to the already-built x402-gated resource server:
 *
 *   - model:    Gemini via `@ai-sdk/google` (env GOOGLE_GENERATIVE_AI_API_KEY + GEMINI_MODEL).
 *   - signer:   `toClientAvmSigner(AVM_PRIVATE_KEY)` (base64 64-byte key).
 *   - chain:    a v10 algokit `AlgorandClient` built from ALGOD_TESTNET_URL, the
 *               real params source ExactAvmScheme calls during payload creation.
 *   - makeTools: a FRESH `createFlightTools(...)` per request — the budget/spend
 *               state is a per-factory closure, so each turn MUST start from a
 *               clean spend=0 (sharing one factory would leak spend across runs).
 *
 * This module reads `process.env` but performs NO dotenv load and NO console /
 * network I/O at import — the executable entrypoint loads `.env` first, then
 * calls `buildLiveAgentDeps()`. Tests never import this file; they inject a mock
 * model + a tools factory directly into the SSE writer.
 */

import { createGoogleGenerativeAI } from '@ai-sdk/google';
import type { LanguageModel } from 'ai';
import { AlgorandClient } from '@algorandfoundation/algokit-utils';
import { toClientAvmSigner, type ClientAvmSigner } from '@x402/avm';
import { usdToMicro } from '@x402-flight-scaffold/shared';
import { createFlightTools, type FlightTools } from '../tools/index.js';

/** Everything the SSE server needs to run one turn. Model + signer + chain are
 *  shared (stateless); `makeTools` mints a fresh, spend-reset tools instance. */
export interface AgentRuntimeConfig {
  model: LanguageModel;
  /** Build a fresh FlightTools (spend=0) for a single turn. */
  makeTools: () => FlightTools;
  budgetCapMicroUsdc: bigint;
  searchPriceMicroUsdc: bigint;
  enrichUnitPriceMicroUsdc: bigint;
  currency: string;
  /** Display-only metadata for startup logging. */
  meta: {
    modelId: string;
    resourceBaseUrl: string;
    algodServer: string;
    buyerAddress: string;
  };
}

/** Read a required string env var or throw a clear startup error. */
function requireEnv(env: NodeJS.ProcessEnv, key: string): string {
  const v = env[key];
  if (v == null || v.trim() === '') {
    throw new Error(
      `Missing required env var ${key}. Set it in .env (see .env.example) before booting the agent server.`
    );
  }
  return v.trim();
}

/** Parse a "$0.02"/"0.02" USD env price to micro-USDC, falling back on bad input. */
function priceMicro(raw: string | undefined, fallback: bigint): bigint {
  if (raw == null || raw.trim() === '') return fallback;
  try {
    return usdToMicro(raw.trim());
  } catch {
    return fallback;
  }
}

/** Parse BUDGET_CAP_MICRO_USDC (already micro-USDC), falling back to $0.10. */
function capMicro(raw: string | undefined, fallback: bigint): bigint {
  if (raw == null || raw.trim() === '') return fallback;
  try {
    const n = BigInt(raw.trim());
    return n > 0n ? n : fallback;
  } catch {
    return fallback;
  }
}

/**
 * Build a v10 `AlgorandClient` from an algod URL. ExactAvmScheme calls
 * `.getSuggestedParams()` + `.newGroup()` on it during payload creation, so it
 * must be the v10 algokit client (a plain algosdk client is NOT injectable —
 * see the Phase-4 ledger note).
 */
function algorandClientFromUrl(url: string, token: string): AlgorandClient {
  const u = new URL(url);
  const port = u.port ? Number(u.port) : u.protocol === 'https:' ? 443 : 80;
  const server = `${u.protocol}//${u.hostname}`;
  return AlgorandClient.fromConfig({ algodConfig: { server, port, token } });
}

export interface BuildDepsOptions {
  /** Override the env source (defaults to process.env). */
  env?: NodeJS.ProcessEnv;
}

/**
 * Assemble the live runtime config from env. Throws on missing
 * GOOGLE_GENERATIVE_AI_API_KEY / AVM_PRIVATE_KEY (fail fast at boot, not mid-stream).
 */
export function buildLiveAgentDeps(opts: BuildDepsOptions = {}): AgentRuntimeConfig {
  const env = opts.env ?? process.env;

  const apiKey = requireEnv(env, 'GOOGLE_GENERATIVE_AI_API_KEY');
  const modelId = env.GEMINI_MODEL?.trim() || 'gemini-2.5-flash';
  const privateKey = requireEnv(env, 'AVM_PRIVATE_KEY');

  const resourceBaseUrl = env.RESOURCE_SERVER_URL?.trim() || 'http://localhost:8787';
  const algodUrl = env.ALGOD_TESTNET_URL?.trim() || 'https://testnet-api.algonode.cloud';
  const algodToken = env.ALGOD_TESTNET_TOKEN?.trim() || '';

  const budgetCapMicroUsdc = capMicro(env.BUDGET_CAP_MICRO_USDC, 100_000n); // $0.10
  const searchPriceMicroUsdc = priceMicro(env.SEARCH_PRICE_USD, 10_000n); // $0.01
  const enrichUnitPriceMicroUsdc = priceMicro(env.ENRICH_UNIT_PRICE_USD, 20_000n); // $0.02
  const currency = env.CURRENCY?.trim() || 'USDC';

  // Optional per-call max-price guard (atomic micro-USDC). Unset = no per-call cap.
  const perCallMaxMicroUsdc = capMicroOptional(env.PER_CALL_MAX_MICRO_USDC);

  const model = createGoogleGenerativeAI({ apiKey })(modelId);
  const signer: ClientAvmSigner = toClientAvmSigner(privateKey);
  const algorandClient = algorandClientFromUrl(algodUrl, algodToken);

  const makeTools = (): FlightTools =>
    createFlightTools({
      baseUrl: resourceBaseUrl,
      signer,
      budgetCapMicroUsdc,
      perCallMaxMicroUsdc,
      algorandClient
    });

  return {
    model,
    makeTools,
    budgetCapMicroUsdc,
    searchPriceMicroUsdc,
    enrichUnitPriceMicroUsdc,
    currency,
    meta: {
      modelId,
      resourceBaseUrl,
      algodServer: new URL(algodUrl).host,
      buyerAddress: signer.address
    }
  };
}

function capMicroOptional(raw: string | undefined): bigint | undefined {
  if (raw == null || raw.trim() === '') return undefined;
  try {
    const n = BigInt(raw.trim());
    return n > 0n ? n : undefined;
  } catch {
    return undefined;
  }
}
