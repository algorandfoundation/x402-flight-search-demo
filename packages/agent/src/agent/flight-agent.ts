/**
 * T5.1 — the autonomous, MODEL-DRIVEN flight-search loop.
 *
 * `runFlightAgent` runs `generateText` with the two paid tool wrappers. The
 * model parses the request into search constraints, calls search_flights, then
 * chooses offers to enrich. The AI SDK auto-executes the tools and feeds the
 * results back across steps until `stopWhen` fires. CODE (compose.ts) then
 * builds the StructuredResponse from the recorded tool results — the model's
 * terminal text is never used for the summary.
 *
 * SIDE-EFFECT-FREE on import: no dotenv, no console, no network, no model. The
 * model and tools are injected (mock in tests, the live provider at runtime).
 *
 * Halting (defense-in-depth, beyond the per-call cap inside the Phase-4 tools):
 *   stopWhen = [ stepCountIs(maxSteps), spendOrBudgetStop ]
 *   spendOrBudgetStop halts when ANY observed tool result is `budget_reached`,
 *   OR cumulative settled spend >= spendCeilingMicroUsdc.
 */

import { generateText, stepCountIs, type LanguageModel } from 'ai';
import type {
  AgentEvent,
  AgentToolResultEvent,
  StructuredResponse
} from '@x402-flight-scaffold/shared';
import type { FlightTools, ToolResult } from '../tools/flight-tools.js';
import { buildSystemPrompt } from './system-prompt.js';
import {
  createToolWrappers,
  createToolWrapperState,
  SEARCH_TOOL,
  ENRICH_TOOL
} from './tool-wrappers.js';
import { composeStructuredResponse, type RecordedToolCall } from './compose.js';

/** Default per-call prices used for prompt guidance + payment.calls fallbacks. */
const DEFAULT_SEARCH_PRICE_MICRO_USDC = 10_000n; // $0.01
const DEFAULT_ENRICH_UNIT_PRICE_MICRO_USDC = 20_000n; // $0.02 per offer

export interface RunFlightAgentOptions {
  /** The user's natural-language request. */
  message: string;
  /** Injected language model (mock in tests, the live provider at runtime). */
  model: LanguageModel;
  /** Injected Phase-4 flight tools (real createFlightTools). */
  tools: FlightTools;
  /** HARD budget cap in atomic micro-USDC (also the default spend ceiling). */
  budgetCapMicroUsdc: bigint;
  /** Currency label (display only). Default 'USDC'. */
  currency?: string;
  /** Max model steps before the loop is forced to stop. Default 6. */
  maxSteps?: number;
  /** Defense-in-depth spend ceiling (atomic micro-USDC). Default = budget cap. */
  spendCeilingMicroUsdc?: bigint;
  /** Per-call price guidance (atomic micro-USDC). Defaults match the server. */
  searchPriceMicroUsdc?: bigint;
  enrichUnitPriceMicroUsdc?: bigint;
  /** SSE-style event sink. Receives a `step` per model step, then `done`/`error`. */
  onEvent?: (e: AgentEvent) => void;
}

/**
 * Minimal structural view of a single tool result inside a StepResult. The AI
 * SDK carries our wrapped tool's return value VERBATIM on `.output`.
 */
interface StepToolResultLike {
  toolName: string;
  input?: unknown;
  output: ToolResult;
}
interface StepToolCallLike {
  toolName: string;
  input?: unknown;
}
interface StepLike {
  stepNumber?: number;
  text?: string;
  toolCalls?: StepToolCallLike[];
  toolResults?: StepToolResultLike[];
  usage?: { totalTokens?: number };
}

function settledFromResult(r: ToolResult): bigint {
  return r.status === 'ok' ? BigInt(r.paidMicroUsdc) : 0n;
}

function enrichCount(input: unknown): number | undefined {
  if (
    input &&
    typeof input === 'object' &&
    Array.isArray((input as { offerIds?: unknown }).offerIds)
  ) {
    return (input as { offerIds: unknown[] }).offerIds.length || undefined;
  }
  return undefined;
}

/**
 * Run the model-driven loop and return a schema-valid StructuredResponse.
 *
 * On any thrown error (model/transport/compose), emits an `error` event and
 * rethrows — callers (the Phase-6/7 HTTP layer) decide how to surface it.
 */
export async function runFlightAgent(
  opts: RunFlightAgentOptions
): Promise<StructuredResponse> {
  const {
    message,
    model,
    tools,
    budgetCapMicroUsdc,
    currency = 'USDC',
    maxSteps = 6,
    onEvent
  } = opts;
  const spendCeilingMicroUsdc = opts.spendCeilingMicroUsdc ?? budgetCapMicroUsdc;
  const searchPriceMicroUsdc =
    opts.searchPriceMicroUsdc ?? DEFAULT_SEARCH_PRICE_MICRO_USDC;
  const enrichUnitPriceMicroUsdc =
    opts.enrichUnitPriceMicroUsdc ?? DEFAULT_ENRICH_UNIT_PRICE_MICRO_USDC;

  // Per-run shared state (candidate id Set for the enrich guard).
  const state = createToolWrapperState();
  const wrappers = createToolWrappers(tools, state);

  // Every tool call observed across all steps (input + verbatim ToolResult),
  // used to compose the response after the loop.
  const recordedCalls: RecordedToolCall[] = [];

  const system = buildSystemPrompt({
    budgetCapMicroUsdc,
    searchPriceMicroUsdc,
    enrichUnitPriceMicroUsdc,
    currency
  });

  /**
   * Stop predicate over ALL steps so far: halt on the first budget_reached, or
   * once cumulative settled spend reaches the ceiling. (Defense-in-depth — the
   * Phase-4 tools already enforce the hard cap per call.)
   */
  const spendOrBudgetStop = ({ steps }: { steps: unknown[] }): boolean => {
    let cumulative = 0n;
    for (const s of steps as StepLike[]) {
      for (const tr of s.toolResults ?? []) {
        const out = tr.output;
        if (out && out.status === 'budget_reached') {
          return true;
        }
        cumulative += settledFromResult(out);
      }
    }
    return cumulative >= spendCeilingMicroUsdc;
  };

  try {
    await generateText({
      model,
      tools: {
        [SEARCH_TOOL]: wrappers.search_flights,
        [ENRICH_TOOL]: wrappers.enrich_offers
      },
      system,
      prompt: message,
      // ⚠ default stopWhen is stepCountIs(1) — MUST override.
      stopWhen: [stepCountIs(maxSteps), spendOrBudgetStop],
      onStepFinish: (rawStep) => {
        const step = rawStep as unknown as StepLike;
        const toolResults = step.toolResults ?? [];

        // Record every tool result for post-loop composition.
        const eventResults: AgentToolResultEvent[] = [];
        for (const tr of toolResults) {
          recordedCalls.push({
            tool: tr.toolName,
            input: tr.input,
            result: tr.output
          });
          const ev: AgentToolResultEvent = {
            tool: tr.toolName,
            status: tr.output.status
          };
          if (tr.output.status === 'ok') {
            // Events keep money as ATOMIC micro-USDC strings (already a string).
            ev.paidMicroUsdc = tr.output.paidMicroUsdc;
          }
          const count = enrichCount(tr.input);
          if (tr.toolName === ENRICH_TOOL && count !== undefined) {
            ev.count = count;
          }
          eventResults.push(ev);
        }

        const toolCalls = (step.toolCalls ?? []).map((c) => c.toolName);
        const reasoning = step.text?.trim();

        onEvent?.({
          type: 'step',
          stepNumber: step.stepNumber ?? recordedCalls.length,
          toolCalls,
          toolResults: eventResults,
          totalTokens: step.usage?.totalTokens,
          ...(reasoning ? { text: reasoning } : {})
        });
      }
    });

    const response = composeStructuredResponse({
      calls: recordedCalls,
      spentMicroUsdc: tools.getSpentMicroUsdc(),
      budgetCapMicroUsdc,
      currency,
      searchPriceMicroUsdc,
      enrichUnitPriceMicroUsdc
    });

    onEvent?.({ type: 'done', response });
    return response;
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    onEvent?.({ type: 'error', reason });
    throw err;
  }
}
