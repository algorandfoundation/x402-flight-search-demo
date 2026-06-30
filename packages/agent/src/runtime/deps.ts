/**
 * Phase 7 — LIVE runtime composition root for the autonomous agent.
 *
 * Assembles the real dependencies the SSE server needs to run `runFlightAgent`
 * against the REAL Gemini model, the REAL funded buyer wallet, and the REAL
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
import type { LanguageModelV3 } from '@ai-sdk/provider';
import { AlgorandClient } from '@algorandfoundation/algokit-utils';
import algosdk from 'algosdk';
import { toClientAvmSigner, type ClientAvmSigner } from '@x402/avm';
import { usdToMicro, microToUsd } from '@x402-flight-scaffold/shared';
import { createFlightTools, type FlightTools } from '../tools/index.js';
import { createFallbackModel } from './fallback-model.js';

/**
 * Default fallback pool, ordered CHEAPEST → priciest (USD per 1M tokens, all
 * free-tier eligible as of 2026-06): gemini-2.5-flash-lite ($0.10/$0.40) →
 * gemini-3.1-flash-lite ($0.25/$1.50) → gemini-2.5-flash ($0.30/$2.50) →
 * gemini-3-flash-preview ($0.50/$3.00). Each model has its OWN free-tier quota bucket,
 * so falling across the pool gives far more aggregate headroom when one model is
 * oversubscribed (HTTP 429). Used when GEMINI_FALLBACK_MODELS is unset; set it to
 * an empty string to disable fallback (single GEMINI_MODEL only).
 *
 * This pool intentionally MIXES Gemini 2.5 and 3 for maximum free-tier headroom.
 * Thought signatures are per-model and non-portable: Gemini 2.5 emits none, so when
 * a conversation fails over from a 2.5 model to a Gemini 3 model mid-flight, the 3
 * model replays a 2.5-produced functionCall with no signature and @ai-sdk/google
 * logs a benign "Replayed functionCall ... without a thoughtSignature" warning
 * (it injects a skip-validator sentinel — no HTTP 400, the loop continues). Harmless
 * for this tool-result-driven agent. To silence it, use a single-generation pool
 * (all-2.5 or all-3); single-generation conversations carry signatures cleanly.
 */
const DEFAULT_FALLBACK_MODEL_IDS = [
  'gemini-2.5-flash-lite',
  'gemini-3.1-flash-lite',
  'gemini-2.5-flash',
  'gemini-3-flash-preview'
];

/** Live buyer-wallet balance snapshot for the UI's always-on balance display. */
export interface AgentBalance {
  address: string;
  /** USDC balance in atomic micro-USDC, as a decimal string. */
  usdcMicro: string;
  /** Formatted USDC, e.g. "0.32". */
  usdc: string;
}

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
  /** Read the buyer wallet's current USDC balance from chain (for the live
   *  balance display). Reads only — never broadcasts. */
  getBuyerBalance: () => Promise<AgentBalance>;
  /** Display-only metadata for startup logging. */
  meta: {
    modelId: string;
    /** Full fallback pool, cheapest-first (primary === modelId === [0]). */
    modelChain: string[];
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

  // Fallback pool: the primary GEMINI_MODEL first, then GEMINI_FALLBACK_MODELS
  // (or the cheapest-first default if that env is unset). Deduped, primary kept
  // first. An explicit empty GEMINI_FALLBACK_MODELS disables fallback.
  const fallbackIds =
    env.GEMINI_FALLBACK_MODELS == null
      ? DEFAULT_FALLBACK_MODEL_IDS
      : env.GEMINI_FALLBACK_MODELS.split(',')
          .map((s) => s.trim())
          .filter(Boolean);
  const chainIds = [...new Set([modelId, ...fallbackIds])];

  const resourceBaseUrl = env.RESOURCE_SERVER_URL?.trim() || 'http://localhost:8787';
  const algodUrl = env.ALGOD_TESTNET_URL?.trim() || 'https://testnet-api.algonode.cloud';
  const algodToken = env.ALGOD_TESTNET_TOKEN?.trim() || '';

  const budgetCapMicroUsdc = capMicro(env.BUDGET_CAP_MICRO_USDC, 100_000n); // $0.10
  const searchPriceMicroUsdc = priceMicro(env.SEARCH_PRICE_USD, 10_000n); // $0.01
  const enrichUnitPriceMicroUsdc = priceMicro(env.ENRICH_UNIT_PRICE_USD, 20_000n); // $0.02
  const currency = env.CURRENCY?.trim() || 'USDC';

  // Optional per-call max-price guard (atomic micro-USDC). Unset = no per-call cap.
  const perCallMaxMicroUsdc = capMicroOptional(env.PER_CALL_MAX_MICRO_USDC);

  const google = createGoogleGenerativeAI({ apiKey });
  // The Google provider (@ai-sdk/google@3.x) emits LanguageModelV3.
  const builtModels = chainIds.map((id) => google(id) as unknown as LanguageModelV3);
  const model: LanguageModel =
    builtModels.length > 1
      ? createFallbackModel(builtModels, {
          onAttempt: (a) => {
            // Log only the interesting transitions: a fallback firing, or a
            // non-primary model serving the call — so the live demo shows
            // "cheapest available" working, not just an absence of errors.
            if (!a.ok) {
              console.warn(
                `[agent] model ${a.modelId} (#${a.index}) failed${
                  a.fellBack ? ' (already a fallback)' : ''
                } — falling through`
              );
            } else if (a.fellBack) {
              console.warn(`[agent] model ${a.modelId} (#${a.index}) served the call (fallback)`);
            }
          }
        })
      : builtModels[0];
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

  const usdcAsaId = Number(env.USDC_TESTNET_ASA_ID) || 10458941;
  const getBuyerBalance = async (): Promise<AgentBalance> => {
    const micro = await readUsdcMicro(algodUrl, algodToken, signer.address, usdcAsaId);
    return { address: signer.address, usdcMicro: micro.toString(), usdc: microToUsd(micro) };
  };

  return {
    model,
    makeTools,
    budgetCapMicroUsdc,
    searchPriceMicroUsdc,
    enrichUnitPriceMicroUsdc,
    currency,
    getBuyerBalance,
    meta: {
      modelId,
      modelChain: chainIds,
      resourceBaseUrl,
      algodServer: new URL(algodUrl).host,
      buyerAddress: signer.address
    }
  };
}

/** Read an account's USDC (ASA) balance in atomic micro-USDC. 0 if unfunded /
 *  not opted in. Read-only — never broadcasts. */
async function readUsdcMicro(
  algodUrl: string,
  algodToken: string,
  address: string,
  asaId: number
): Promise<bigint> {
  const algod = new algosdk.Algodv2(algodToken, algodUrl, '');
  try {
    const info = await algod.accountInformation(address).do();
    const assets = (info.assets ?? []) as Array<{ assetId: bigint | number; amount: bigint | number }>;
    const holding = assets.find((a) => Number(a.assetId) === asaId);
    return holding ? BigInt(holding.amount) : 0n;
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes('404')) return 0n; // never funded
    throw err;
  }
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
