import { useEffect, useReducer, useState } from 'react';
import type { AgentTransport } from './agentStream.js';
import { replayTransport } from './agentStream.js';
import type { AgentBalance, BalanceSource } from './balance.js';
import { DEN_BOS_FIXTURE } from './fixtures.js';
import { conversationReducer, initialConversation } from './state.js';
import type { AgentState, ConversationState } from './state.js';
import { TopRail } from './components/TopRail.js';
import { Composer } from './components/Composer.js';
import { SuggestedPrompts } from './components/SuggestedPrompts.js';
import { Thread } from './components/Thread.js';

export interface AppProps {
  /**
   * The event source. Defaults to a replay of the DEN→BOS fixture so the dev
   * build shows a working demo; tests inject their own fixture transport. Called
   * per turn with the conversation's sessionId so the agent retains context.
   */
  transport?: AgentTransport;
  /**
   * Optional always-on buyer-wallet balance source. When provided, the top rail
   * polls it (on mount, every 15s, and in a short burst after each turn).
   */
  balanceSource?: BalanceSource;
}

// The dev demo streams with a visible delay so the allowance meter is seen
// filling up call-by-call. Tests inject their own zero-delay transport.
const DEFAULT_TRANSPORT = replayTransport(DEN_BOS_FIXTURE, { delayMs: 450 });

/** Mint a fresh conversation id (per "new conversation"). */
function newSessionId(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  return c?.randomUUID ? c.randomUUID() : `sess-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
}

export function App({ transport = DEFAULT_TRANSPORT, balanceSource }: AppProps) {
  const [conversation, dispatch] = useReducer(
    conversationReducer,
    undefined,
    () => initialConversation() as ConversationState
  );
  // The conversation id (ties every turn to one server-side session). A new
  // conversation mints a fresh one.
  const [sessionId, setSessionId] = useState<string>(newSessionId);
  // The active submission. `n` is monotonic so re-submitting the SAME text still
  // re-fires the driving effect.
  const [pending, setPending] = useState<{ message: string; n: number } | null>(null);
  // Always-on buyer-wallet balance (null until first read / when no source).
  const [balance, setBalance] = useState<AgentBalance | null>(null);

  const turns = conversation.turns;
  const lastTurn: AgentState | undefined = turns[turns.length - 1];
  const busy = lastTurn?.phase === 'running';

  function start(message: string) {
    if (busy) {
      return; // ignore submits while a turn is still streaming
    }
    setPending((p) => ({ message, n: (p?.n ?? 0) + 1 }));
  }

  function newConversation() {
    dispatch({ type: 'reset' });
    setSessionId(newSessionId());
    setPending(null);
  }

  // Drive the transport for each submission. The `cancelled` guard makes the
  // async generator safe against unmount / a superseded turn.
  useEffect(() => {
    if (pending === null) {
      return;
    }
    let cancelled = false;
    dispatch({ type: 'start', message: pending.message });
    (async () => {
      for await (const event of transport(pending.message, { sessionId })) {
        if (cancelled) {
          return;
        }
        dispatch(event);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [pending, transport, sessionId]);

  // Steady balance poll: once on mount, then every 15s.
  useEffect(() => {
    if (!balanceSource) {
      return;
    }
    let active = true;
    const poll = async () => {
      const b = await balanceSource();
      if (active && b) {
        setBalance(b);
      }
    };
    void poll();
    const id = setInterval(() => void poll(), 15_000);
    return () => {
      active = false;
      clearInterval(id);
    };
  }, [balanceSource]);

  // After a turn ends, re-poll a couple of times so the post-settlement drop
  // shows once it propagates to the read node (~seconds lag).
  const lastPhase = lastTurn?.phase;
  useEffect(() => {
    if (!balanceSource || (lastPhase !== 'done' && lastPhase !== 'error')) {
      return;
    }
    let active = true;
    const timers = [3_000, 9_000].map((ms) =>
      setTimeout(async () => {
        const b = await balanceSource();
        if (active && b) {
          setBalance(b);
        }
      }, ms)
    );
    return () => {
      active = false;
      timers.forEach(clearTimeout);
    };
  }, [lastPhase, balanceSource]);

  const isLanding = turns.length === 0;

  return (
    <div className="app">
      <TopRail balance={balance} />
      {isLanding ? (
        <main className="landing">
          <div className="eyebrow">Autonomous flight search · pays per call</div>
          <h1>
            Tell me where to fly. <span className="accent">I'll pay my own way.</span>
          </h1>
          <p className="sub">
            An AI agent that searches flights and pays for each data lookup itself — from its own
            funded wallet, capped at a fixed allowance. No card, no checkout, no human in the loop.
          </p>
          <Composer onSubmit={start} />
          <SuggestedPrompts onPick={start} />
          <div className="assurances">
            <span>
              <span className="tk" aria-hidden="true" /> Capped at $0.10 / turn
            </span>
            <span>
              <span className="tk" aria-hidden="true" /> Pays only for what it uses
            </span>
            <span>
              <span className="tk" aria-hidden="true" /> Simulated flight data
            </span>
          </div>
        </main>
      ) : (
        <main className="conversation">
          <div className="conversation-head">
            <button type="button" className="new-convo" onClick={newConversation}>
              + New conversation
            </button>
          </div>
          {turns.map((turn, i) => (
            <Thread key={i} state={turn} />
          ))}
          {/* Persistent follow-up composer — appears once the active turn settles
              so the user can refine, change a constraint, or try another route. */}
          {!busy ? (
            <div className="followup">
              <Composer
                onSubmit={start}
                placeholder="Refine, change a constraint, or try another route…"
              />
            </div>
          ) : null}
        </main>
      )}
    </div>
  );
}

export type { AgentState };
