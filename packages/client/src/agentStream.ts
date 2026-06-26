import type { AgentEvent } from '@x402-flight-scaffold/shared';

/**
 * The single seam between the UI and whatever produces agent events.
 *
 * Components NEVER see a transport, a `fetch`, an `EventSource`, or an SSE
 * frame — they only ever consume the `AsyncIterable<AgentEvent>` this returns.
 * That keeps the replay/live distinction (and any browser-only globals) out of
 * the component layer entirely.
 */
export type AgentTransport = (message: string) => AsyncIterable<AgentEvent>;

export interface ReplayOptions {
  /** Optional per-event delay (ms) so the dev demo streams in visibly. */
  delayMs?: number;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * A fixture/replay transport: yields a fixed `AgentEvent[]` as an async
 * iterable, optionally pausing `delayMs` between events. The `message` argument
 * is ignored — replay always emits its recorded stream. Use this in tests and
 * the offline dev demo.
 */
export function replayTransport(events: AgentEvent[], opts: ReplayOptions = {}): AgentTransport {
  const { delayMs = 0 } = opts;
  return function replay(_message: string): AsyncIterable<AgentEvent> {
    return (async function* () {
      for (const event of events) {
        if (delayMs > 0) {
          await sleep(delayMs);
        }
        yield event;
      }
    })();
  };
}

/**
 * Phase-7 live transport — INTENTIONALLY UNIMPLEMENTED.
 *
 * When built, this will POST the prompt to the agent route and read the
 * response body as a `ReadableStream`, parsing SSE-style frames into
 * `AgentEvent`s. It will NOT use `EventSource` (which only does GET); the
 * prompt is POSTed. It still satisfies `AgentTransport`, so the component layer
 * needs zero changes when this lands.
 */
export const liveTransport: AgentTransport = (_message: string): AsyncIterable<AgentEvent> => {
  throw new Error('liveTransport not implemented (Phase 7)');
};
