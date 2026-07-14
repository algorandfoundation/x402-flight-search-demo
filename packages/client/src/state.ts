import { formatUsd } from '@x402-flight-scaffold/shared';
import type { AgentEvent, StructuredResponse } from '@x402-flight-scaffold/shared';

export type Phase = 'landing' | 'running' | 'done' | 'error';

/** One rendered line in the agent activity trace. */
export interface TraceStep {
  stepNumber: number;
  toolCalls: string[];
  /** Atomic micro-USDC paid in this step, summed across its tool results. */
  paidMicro: bigint;
  /** Pre-formatted "$0.01" for display (omitted when nothing was paid). */
  paidLabel?: string;
  results: { tool: string; status: string; count?: number }[];
  /** The model's reasoning narration for this step (omitted when none). */
  reasoning?: string;
}

export interface AgentState {
  phase: Phase;
  /** The user's prompt for this turn. */
  message: string;
  trace: TraceStep[];
  /**
   * LIVE accumulated spend in ATOMIC micro-USDC, summed from step tool results.
   * Used by the allowance meter ONLY while running. Once `done` arrives,
   * `response.payment` is authoritative and the meter reads that instead.
   */
  liveSpentMicro: bigint;
  /** Authoritative terminal payload. Null until `done`. */
  response: StructuredResponse | null;
  /** Human-readable failure reason. Null unless `error`. */
  error: string | null;
}

export function initialState(message = ''): AgentState {
  return {
    phase: message ? 'running' : 'landing',
    message,
    trace: [],
    liveSpentMicro: 0n,
    response: null,
    error: null
  };
}

/**
 * Reduce one `AgentEvent` into UI state.
 *
 *  - `step`  → append a trace line and ADD its tool-result spend to the live
 *              accumulator (atomic micro-USDC).
 *  - `done`  → set the authoritative response; the meter now reads
 *              `response.payment` (formatted). We REPLACE — we do NOT add the
 *              done figures on top of the live accumulator.
 *  - `error` → degraded terminal state with a reason.
 */
/**
 * A UI-only action to (re)seed the reducer for a new turn. It is NOT an
 * `AgentEvent` — it carries the prompt and resets all per-turn fields to a
 * fresh `running` state.
 */
export interface StartTurnAction {
  type: 'start';
  message: string;
}

export type AgentAction = AgentEvent | StartTurnAction;

export function agentReducer(state: AgentState, action: AgentAction): AgentState {
  if (action.type === 'start') {
    return initialState(action.message);
  }
  const event = action;
  switch (event.type) {
    case 'step': {
      let stepMicro = 0n;
      for (const r of event.toolResults) {
        if (r.paidMicroUsdc) {
          stepMicro += BigInt(r.paidMicroUsdc);
        }
      }
      const traceStep: TraceStep = {
        stepNumber: event.stepNumber,
        toolCalls: event.toolCalls,
        paidMicro: stepMicro,
        paidLabel: stepMicro > 0n ? formatUsd(stepMicro) : undefined,
        results: event.toolResults.map((r) => ({
          tool: r.tool,
          status: r.status,
          count: r.count
        })),
        reasoning: event.text
      };
      return {
        ...state,
        phase: 'running',
        trace: [...state.trace, traceStep],
        liveSpentMicro: state.liveSpentMicro + stepMicro
      };
    }
    case 'done': {
      return {
        ...state,
        phase: 'done',
        response: event.response,
        error: null
      };
    }
    case 'error': {
      return {
        ...state,
        phase: 'error',
        error: event.reason
      };
    }
    default: {
      // Exhaustiveness guard: if the union grows, this errors at compile time.
      const _never: never = event;
      return state;
    }
  }
}

// ---------------------------------------------------------------------------
// Conversation layer (multi-turn): a chat-LOG of turns. Each turn is a full
// AgentState driven by the per-turn `agentReducer` above; the conversation
// reducer appends a turn on `start`, routes step/done/error to the LAST turn,
// and clears on `reset` (new conversation).
// ---------------------------------------------------------------------------

export interface ConversationState {
  turns: AgentState[];
}

export function initialConversation(): ConversationState {
  return { turns: [] };
}

/** A UI-only action to clear the conversation and start fresh. */
export interface ResetConversationAction {
  type: 'reset';
}

export type ConversationAction = AgentAction | ResetConversationAction;

export function conversationReducer(
  state: ConversationState,
  action: ConversationAction
): ConversationState {
  if (action.type === 'reset') {
    return { turns: [] };
  }
  if (action.type === 'start') {
    // Append a fresh running turn — keeps prior turns visible in the log.
    return { turns: [...state.turns, initialState(action.message)] };
  }
  // step / done / error → update the active (last) turn via the per-turn reducer.
  if (state.turns.length === 0) {
    return state; // no active turn (shouldn't happen); ignore defensively.
  }
  const last = state.turns[state.turns.length - 1];
  return { turns: [...state.turns.slice(0, -1), agentReducer(last, action)] };
}
