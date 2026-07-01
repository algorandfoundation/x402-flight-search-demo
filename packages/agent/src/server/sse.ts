/**
 * Bridge `runFlightAgent` to an SSE byte stream.
 *
 * `streamAgentToSSE` runs ONE agent turn and writes each `AgentEvent` as an SSE
 * frame (via the shared codec) through the supplied `write` callback. It NEVER
 * throws: `runFlightAgent` emits an `error` event and then rethrows, so the
 * error frame is normally already written; the catch guards the rare path where
 * a throw escapes without a terminal event.
 *
 * Deps are INJECTED (model + a fresh tools instance), so this is fully offline-
 * testable with a MockLanguageModelV3 + real `createFlightTools` against the
 * in-process mock-facilitator server — no live model, no live chain.
 */

import { encodeAgentEventSSE, type AgentEvent } from '@x402-flight-scaffold/shared';
import type { LanguageModel } from 'ai';
import { runFlightAgent, type AgentTurnSession } from '../agent/index.js';
import type { FlightTools } from '../tools/index.js';

export interface StreamAgentParams {
  message: string;
  model: LanguageModel;
  /** Single-shot: a FRESH FlightTools (spend=0). Multi-turn: the session's
   *  persistent tools (cumulative spend), with its cap already set to turnCap. */
  tools: FlightTools;
  budgetCapMicroUsdc: bigint;
  searchPriceMicroUsdc?: bigint;
  enrichUnitPriceMicroUsdc?: bigint;
  currency?: string;
  maxSteps?: number;
  /** MULTI-TURN: persistent session (history/state/ledger), forwarded verbatim. */
  session?: AgentTurnSession;
  /** Cumulative cap shown in payment.cap (multi-turn turnCap). */
  displayCapMicroUsdc?: bigint;
  /** Per-turn defense-in-depth spend ceiling. */
  spendCeilingMicroUsdc?: bigint;
  /** Aborts the run when the client disconnects (forwarded to runFlightAgent). */
  abortSignal?: AbortSignal;
}

/**
 * Run the agent loop, writing every event as an SSE frame. Resolves when the
 * turn ends (a terminal `done` or `error` frame has been written).
 */
export async function streamAgentToSSE(
  params: StreamAgentParams,
  write: (frame: string) => void
): Promise<void> {
  let terminal = false;
  const emit = (event: AgentEvent): void => {
    if (event.type === 'done' || event.type === 'error') {
      terminal = true;
    }
    write(encodeAgentEventSSE(event));
  };

  try {
    await runFlightAgent({
      message: params.message,
      model: params.model,
      tools: params.tools,
      budgetCapMicroUsdc: params.budgetCapMicroUsdc,
      searchPriceMicroUsdc: params.searchPriceMicroUsdc,
      enrichUnitPriceMicroUsdc: params.enrichUnitPriceMicroUsdc,
      currency: params.currency,
      maxSteps: params.maxSteps,
      session: params.session,
      displayCapMicroUsdc: params.displayCapMicroUsdc,
      spendCeilingMicroUsdc: params.spendCeilingMicroUsdc,
      abortSignal: params.abortSignal,
      onEvent: emit
    });
  } catch (err) {
    if (!terminal) {
      const reason = err instanceof Error ? err.message : String(err);
      write(encodeAgentEventSSE({ type: 'error', reason }));
    }
  }
}
