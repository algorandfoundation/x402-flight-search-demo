import { useEffect, useReducer, useState } from 'react';
import type { AgentTransport } from './agentStream.js';
import { replayTransport } from './agentStream.js';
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
}

// The dev demo streams with a visible delay so the allowance meter is seen
// filling up call-by-call — the pay-per-call story is the whole pitch. Tests
// inject their own zero-delay transport.
const DEFAULT_TRANSPORT = replayTransport(DEN_BOS_FIXTURE, { delayMs: 450 });

export function App({ transport = DEFAULT_TRANSPORT }: AppProps) {
  const [state, dispatch] = useReducer(agentReducer, undefined, () => initialState());
  // The submitted prompt for the active turn (null = landing).
  const [submitted, setSubmitted] = useState<string | null>(null);

  function start(message: string) {
    setSubmitted(message);
  }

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
      <TopRail />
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
