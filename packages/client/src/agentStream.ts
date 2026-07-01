import { createAgentEventSSEParser, type AgentEvent } from '@x402-flight-scaffold/shared';

/**
 * The single seam between the UI and whatever produces agent events.
 *
 * Components NEVER see a transport, a `fetch`, an `EventSource`, or an SSE
 * frame — they only ever consume the `AsyncIterable<AgentEvent>` this returns.
 * That keeps the replay/live distinction (and any browser-only globals) out of
 * the component layer entirely.
 */
/** Optional per-call transport options. `sessionId` ties a turn to a multi-turn
 *  conversation so the agent server retains context + cumulative spend. */
export interface AgentTransportOptions {
  sessionId?: string;
}

export type AgentTransport = (
  message: string,
  opts?: AgentTransportOptions
) => AsyncIterable<AgentEvent>;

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

export interface LiveTransportOptions {
  /** Agent SSE endpoint. Default `/agent/stream` (Vite proxies it to the agent). */
  endpoint?: string;
  /** Injectable fetch (tests pass a stub returning a `ReadableStream` body). */
  fetchImpl?: typeof fetch;
}

async function safeText(res: Response): Promise<string> {
  try {
    return (await res.text()).slice(0, 300);
  } catch {
    return '';
  }
}

/**
 * Live browser → agent transport. POSTs `{ message }` to the agent SSE endpoint and
 * reads the response body as a `ReadableStream`, decoding SSE frames into
 * `AgentEvent`s with the shared codec (identical framing + zod validation as the
 * server's encoder). NOT `EventSource` — that only does GET, and the prompt is
 * POSTed.
 *
 * Cancellation: the component consumes this with `for await`; on re-submit /
 * unmount it `return()`s the generator, which runs the `finally` and aborts the
 * fetch, so a stale turn never leaks an open connection.
 *
 * Degradation: a non-2xx response, a network failure, or a malformed frame is
 * surfaced as a terminal `error` event (never a thrown rejection the component
 * would have to catch), matching the replay transport's event-only contract.
 */
export function createLiveTransport(opts: LiveTransportOptions = {}): AgentTransport {
  const endpoint = opts.endpoint ?? '/agent/stream';
  const doFetch = opts.fetchImpl ?? fetch;
  return function live(message: string, opts?: AgentTransportOptions): AsyncIterable<AgentEvent> {
    return (async function* () {
      const controller = new AbortController();
      try {
        const res = await doFetch(endpoint, {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
          body: JSON.stringify({ message, ...(opts?.sessionId ? { sessionId: opts.sessionId } : {}) }),
          signal: controller.signal
        });
        if (!res.ok || !res.body) {
          const detail = await safeText(res);
          yield {
            type: 'error',
            reason: `agent request failed: HTTP ${res.status}${detail ? ` — ${detail}` : ''}`
          } satisfies AgentEvent;
          return;
        }
        const parser = createAgentEventSSEParser();
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        for (;;) {
          const { value, done } = await reader.read();
          if (done) {
            break;
          }
          for (const event of parser.push(decoder.decode(value, { stream: true }))) {
            yield event;
          }
        }
        // Flush any text held in the decoder's multibyte buffer.
        for (const event of parser.push(decoder.decode())) {
          yield event;
        }
      } catch (err) {
        // Consumer-initiated abort (generator .return()) is not an error.
        if (controller.signal.aborted) {
          return;
        }
        yield {
          type: 'error',
          reason: err instanceof Error ? err.message : String(err)
        } satisfies AgentEvent;
      } finally {
        // Runs on normal completion AND on early `return()` — aborts the fetch
        // so a superseded turn doesn't hold the connection open.
        controller.abort();
      }
    })();
  };
}

/** Default live transport pointing at the proxied `/agent/stream` endpoint. */
export const liveTransport: AgentTransport = createLiveTransport();
