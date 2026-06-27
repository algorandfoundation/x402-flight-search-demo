/**
 * T7 — offline tests for the client LIVE transport + the shared SSE codec.
 *
 * Node environment (no DOM needed): we exercise the streaming SSE decoder and
 * `createLiveTransport` with an injected `fetch` stub whose response body is a
 * real `ReadableStream`. This proves the browser side of the agent→UI plumbing
 * WITHOUT a running agent server: frame buffering across chunk boundaries,
 * event-only error degradation, and consumer-cancellation aborting the fetch.
 *
 * Imports go to source modules directly (not the client barrel) to avoid pulling
 * React/CSS into a node-env test — both modules import only from shared.
 */

import { describe, expect, it } from 'vitest';
import type { AgentEvent } from '@x402-flight-scaffold/shared';
import {
  encodeAgentEventSSE,
  createAgentEventSSEParser
} from '@x402-flight-scaffold/shared';
import { createLiveTransport } from '../../packages/client/src/agentStream.js';
import { DEN_BOS_FIXTURE } from '../../packages/client/src/fixtures.js';

const STEP: AgentEvent = {
  type: 'step',
  stepNumber: 0,
  toolCalls: ['search_flights'],
  toolResults: [{ tool: 'search_flights', status: 'ok', paidMicroUsdc: '10000' }],
  totalTokens: 120
};
const ERROR: AgentEvent = { type: 'error', reason: 'boom' };

/** A ReadableStream<Uint8Array> that emits each string chunk in order. */
function streamFromChunks(chunks: string[]): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  let i = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (i < chunks.length) {
        controller.enqueue(enc.encode(chunks[i++]));
      } else {
        controller.close();
      }
    }
  });
}

/** A fetch stub returning a 200 text/event-stream with the given body stream. */
function streamingFetch(
  body: ReadableStream<Uint8Array>,
  captured?: { signal?: AbortSignal | null }
): typeof fetch {
  return (async (_url: unknown, init?: RequestInit) => {
    if (captured) {
      captured.signal = init?.signal ?? null;
    }
    return new Response(body, {
      status: 200,
      headers: { 'content-type': 'text/event-stream' }
    });
  }) as unknown as typeof fetch;
}

async function collect(transport: ReturnType<typeof createLiveTransport>): Promise<AgentEvent[]> {
  const out: AgentEvent[] = [];
  for await (const e of transport('hello')) {
    out.push(e);
  }
  return out;
}

describe('shared SSE codec (createAgentEventSSEParser)', () => {
  it('decodes multiple events from one chunk', () => {
    const parser = createAgentEventSSEParser();
    const chunk = encodeAgentEventSSE(STEP) + encodeAgentEventSSE(ERROR);
    const events = parser.push(chunk);
    expect(events).toEqual([STEP, ERROR]);
  });

  it('buffers a frame split across chunk boundaries', () => {
    const parser = createAgentEventSSEParser();
    const whole = encodeAgentEventSSE(STEP);
    const mid = Math.floor(whole.length / 2);
    expect(parser.push(whole.slice(0, mid))).toEqual([]); // partial → nothing yet
    expect(parser.push(whole.slice(mid))).toEqual([STEP]); // completes the frame
  });

  it('ignores comment/keepalive frames', () => {
    const parser = createAgentEventSSEParser();
    const events = parser.push(`: keepalive\n\n${encodeAgentEventSSE(STEP)}`);
    expect(events).toEqual([STEP]);
  });

  it('throws on a malformed/foreign data frame', () => {
    const parser = createAgentEventSSEParser();
    expect(() => parser.push('data: {"type":"nope"}\n\n')).toThrow();
  });
});

describe('createLiveTransport', () => {
  it('yields the decoded event stream from the response body', async () => {
    const frames = DEN_BOS_FIXTURE.map(encodeAgentEventSSE);
    const transport = createLiveTransport({
      fetchImpl: streamingFetch(streamFromChunks(frames))
    });
    const events = await collect(transport);
    expect(events).toEqual(DEN_BOS_FIXTURE);
    expect(events[events.length - 1].type).toBe('done');
  });

  it('reassembles events when frames are split at arbitrary byte offsets', async () => {
    const blob = DEN_BOS_FIXTURE.map(encodeAgentEventSSE).join('');
    // Re-chunk the whole SSE byte stream into tiny 5-char pieces — every frame
    // boundary is now split across reads, exercising the decoder's buffer.
    const chunks: string[] = [];
    for (let i = 0; i < blob.length; i += 5) {
      chunks.push(blob.slice(i, i + 5));
    }
    const transport = createLiveTransport({
      fetchImpl: streamingFetch(streamFromChunks(chunks))
    });
    const events = await collect(transport);
    expect(events).toEqual(DEN_BOS_FIXTURE);
  });

  it('surfaces a non-2xx response as a single terminal error event (no throw)', async () => {
    const failFetch = (async () =>
      new Response('upstream exploded', { status: 502 })) as unknown as typeof fetch;
    const transport = createLiveTransport({ fetchImpl: failFetch });
    const events = await collect(transport);
    expect(events.length).toBe(1);
    expect(events[0].type).toBe('error');
    if (events[0].type === 'error') {
      expect(events[0].reason).toContain('502');
    }
  });

  it('aborts the fetch when the consumer stops early (cancellation)', async () => {
    const frames = DEN_BOS_FIXTURE.map(encodeAgentEventSSE);
    const captured: { signal?: AbortSignal | null } = {};
    const transport = createLiveTransport({
      fetchImpl: streamingFetch(streamFromChunks(frames), captured)
    });
    // Consume only the first event, then break — this `return()`s the generator,
    // running its finally → controller.abort().
    for await (const _e of transport('hello')) {
      break;
    }
    expect(captured.signal).toBeDefined();
    expect(captured.signal?.aborted).toBe(true);
  });

  it('includes sessionId in the POST body when provided (multi-turn)', async () => {
    let body: { message?: string; sessionId?: string } = {};
    const fetchImpl = (async (_url: unknown, init?: RequestInit) => {
      body = JSON.parse(String(init?.body));
      return new Response(streamFromChunks([encodeAgentEventSSE(STEP)]), {
        status: 200,
        headers: { 'content-type': 'text/event-stream' }
      });
    }) as unknown as typeof fetch;
    const transport = createLiveTransport({ fetchImpl });
    for await (const _e of transport('hi', { sessionId: 'conv-9' })) {
      // drain
    }
    expect(body.message).toBe('hi');
    expect(body.sessionId).toBe('conv-9');
  });
});
