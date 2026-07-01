/**
 * The autonomous, MODEL-DRIVEN flight-search loop.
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
 * Halting (defense-in-depth, beyond the per-call cap inside the paid tools):
 *   stopWhen = [ stepCountIs(maxSteps), spendOrBudgetStop ]
 *   spendOrBudgetStop halts when ANY observed tool result is `budget_reached`,
 *   OR cumulative settled spend >= spendCeilingMicroUsdc.
 */

import { generateText, stepCountIs, type LanguageModel, type ModelMessage } from 'ai';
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
  type ToolWrapperState,
  SEARCH_TOOL,
  ENRICH_TOOL
} from './tool-wrappers.js';
import { composeStructuredResponse, type RecordedToolCall } from './compose.js';

/**
 * Persistent per-conversation state for MULTI-TURN. The HTTP layer holds one of
 * these per sessionId and passes it on every turn; `runFlightAgent` reuses the
 * accumulated tool-state, threads the conversation history, and accumulates the
 * paid-call ledger. Mutated in place across turns.
 */
export interface AgentTurnSession {
  /** Accumulating tool-state (candidate guard, current candidates, enriched memory). */
  state: ToolWrapperState;
  /** Conversation history fed back to the model so it remembers prior turns. */
  history: ModelMessage[];
  /** Cumulative paid-call ledger (drives the cumulative allowance meter). */
  ledgerCalls: RecordedToolCall[];
}

/** Create an empty multi-turn session. */
export function createAgentTurnSession(): AgentTurnSession {
  return { state: createToolWrapperState(), history: [], ledgerCalls: [] };
}

/** Default per-call prices used for prompt guidance + payment.calls fallbacks. */
const DEFAULT_SEARCH_PRICE_MICRO_USDC = 10_000n; // $0.01
const DEFAULT_ENRICH_UNIT_PRICE_MICRO_USDC = 20_000n; // $0.02 per offer

export interface RunFlightAgentOptions {
  /** The user's natural-language request. */
  message: string;
  /** Injected language model (mock in tests, the live provider at runtime). */
  model: LanguageModel;
  /** Injected paid flight tools (real createFlightTools). */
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
  /** MULTI-TURN: persistent session. When provided, prior history is replayed,
   *  the accumulated tool-state is reused, and history/ledger are updated in
   *  place. Omit for single-shot (legacy behavior, unchanged). */
  session?: AgentTurnSession;
  /** Cap shown in payment.cap (the cumulative turn cap for multi-turn). Defaults
   *  to budgetCapMicroUsdc. The HARD gate is on the tools (setCapMicroUsdc). */
  displayCapMicroUsdc?: bigint;
  /** Aborts the in-flight model loop. When the browser disconnects (a new prompt
   *  is submitted or the tab closes), the HTTP layer aborts this so the loop stops
   *  between steps instead of continuing to call the model — and pay for tools —
   *  for a result nobody will see. A payment already in flight still completes;
   *  no NEW step or paid call starts after the abort. */
  abortSignal?: AbortSignal;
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
 * rethrows — callers (the HTTP/SSE layer) decide how to surface it.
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
    onEvent,
    session,
    abortSignal
  } = opts;
  const displayCapMicroUsdc = opts.displayCapMicroUsdc ?? budgetCapMicroUsdc;
  const spendCeilingMicroUsdc = opts.spendCeilingMicroUsdc ?? budgetCapMicroUsdc;
  const searchPriceMicroUsdc =
    opts.searchPriceMicroUsdc ?? DEFAULT_SEARCH_PRICE_MICRO_USDC;
  const enrichUnitPriceMicroUsdc =
    opts.enrichUnitPriceMicroUsdc ?? DEFAULT_ENRICH_UNIT_PRICE_MICRO_USDC;

  // Shared tool-state: reuse the session's (multi-turn) or a fresh one (single-shot).
  const state = session?.state ?? createToolWrapperState();
  const wrappers = createToolWrappers(tools, state);

  // THIS turn's tool calls (input + verbatim ToolResult). Single-shot uses these
  // directly; multi-turn also appends them to the session's cumulative ledger.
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
   * the paid tools already enforce the hard cap per call.)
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
    const result = await generateText({
      model,
      // Halt the loop when the caller aborts (e.g. the browser disconnected).
      // The SDK stops between steps, so no further model call or paid tool runs.
      abortSignal,
      // The injected model owns retry/fallback (the live model is a cheapest-
      // available fallback pool — see runtime/fallback-model.ts). Disable the
      // SDK's own backoff so a 429 fails fast through the pool instead of the
      // SDK re-running this whole loop up to 2× with multi-second delays.
      maxRetries: 0,
      tools: {
        [SEARCH_TOOL]: wrappers.search_flights,
        [ENRICH_TOOL]: wrappers.enrich_offers
      },
      system,
      // Multi-turn replays prior history so the model remembers the conversation;
      // single-shot uses a bare prompt.
      ...(session
        ? { messages: [...session.history, { role: 'user' as const, content: message }] }
        : { prompt: message }),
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

    // Multi-turn: thread history forward + accumulate the paid-call ledger.
    if (session) {
      session.history = [
        ...session.history,
        { role: 'user', content: message },
        ...result.response.messages
      ];
      session.ledgerCalls.push(...recordedCalls);
    }

    const response = composeStructuredResponse({
      calls: recordedCalls,
      spentMicroUsdc: tools.getSpentMicroUsdc(),
      budgetCapMicroUsdc: displayCapMicroUsdc,
      currency,
      searchPriceMicroUsdc,
      enrichUnitPriceMicroUsdc,
      // The model's terminal reply — used as the summary only when no search ran
      // this turn (a direct answer / unsupported refusal), so the UI shows the
      // model's words instead of a thrown error.
      modelText: result.text,
      ...(session
        ? {
            session: {
              currentCandidates: state.currentCandidates,
              enrichedById: state.enrichedById,
              searchConstraints: state.searchConstraints,
              ledgerCalls: session.ledgerCalls
            }
          }
        : {})
    });

    onEvent?.({ type: 'done', response });
    return response;
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    onEvent?.({ type: 'error', reason });
    throw err;
  }
}
