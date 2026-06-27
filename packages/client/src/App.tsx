import { useEffect, useReducer, useState } from 'react';
import type { AgentTransport } from './agentStream.js';
import { replayTransport } from './agentStream.js';
import type { AgentBalance, BalanceSource } from './balance.js';
import { DEN_BOS_FIXTURE } from './fixtures.js';
import { agentReducer, initialState } from './state.js';
import type { AgentState } from './state.js';
import { TopRail } from './components/TopRail.js';
import { Composer } from './components/Composer.js';
import { SuggestedPrompts } from './components/SuggestedPrompts.js';
import { Thread } from './components/Thread.js';

export interface AppProps {
  /**
   * The event source. Defaults to a replay of the DEN→BOS fixture so the dev
   * build shows a working demo; tests inject their own fixture transport.
   */
  transport?: AgentTransport;
  /**
   * Optional always-on buyer-wallet balance source. When provided, the top rail
   * polls it (on mount, every 15s, and in a short burst after each turn so the
   * post-settlement drop shows once it propagates). Omitted in tests → no
   * polling, placeholder shown.
   */
  balanceSource?: BalanceSource;
}

// The dev demo streams with a visible delay so the allowance meter is seen
// filling up call-by-call — the pay-per-call story is the whole pitch. Tests
// inject their own zero-delay transport.
const DEFAULT_TRANSPORT = replayTransport(DEN_BOS_FIXTURE, { delayMs: 450 });

export function App({ transport = DEFAULT_TRANSPORT, balanceSource }: AppProps) {
  const [state, dispatch] = useReducer(agentReducer, undefined, () => initialState());
  // The submitted prompt for the active turn (null = landing).
  const [submitted, setSubmitted] = useState<string | null>(null);
  // Always-on buyer-wallet balance (null until first read / when no source).
  const [balance, setBalance] = useState<AgentBalance | null>(null);

  function start(message: string) {
    setSubmitted(message);
  }

  // Steady balance poll: once on mount, then every 15s. Gentle on the read node.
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

  // After a turn ends, the wallet has just paid — re-poll a couple of times so
  // the drop shows once settlement propagates to the read node (~seconds lag).
  const phase = state.phase;
  useEffect(() => {
    if (!balanceSource || (phase !== 'done' && phase !== 'error')) {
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
  }, [phase, balanceSource]);

  // Drive the transport whenever a new prompt is submitted. The `cancelled`
  // guard makes the async generator safe against unmount / re-run (e.g. a
  // second submit) so we never feed events into a stale turn.
  useEffect(() => {
    if (submitted === null) {
      return;
    }
    let cancelled = false;
    // Seed a fresh running state for this prompt.
    dispatch({ type: 'start', message: submitted });
    (async () => {
      for await (const event of transport(submitted)) {
        if (cancelled) {
          return;
        }
        dispatch(event);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [submitted, transport]);

  const isLanding = submitted === null;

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
              <span className="tk" aria-hidden="true" /> Capped at $0.10 / search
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
        <Thread state={state} />
      )}
    </div>
  );
}

export type { AgentState };
