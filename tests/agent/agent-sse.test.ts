/**
 * T7 — offline test for the agent SSE writer (`streamAgentToSSE`).
 *
 * Fully OFFLINE: a scripted MockLanguageModelV3 drives the REAL flight-tools
 * against an in-process mock-facilitator server. We capture the SSE frame
 * strings the writer emits, decode them with the SAME shared codec the browser
 * uses, and assert the decoded `AgentEvent`s and frame shape. No live model, no chain.
 *
 * This proves the agent→browser plumbing END-TO-END at the frame level:
 *   - frames are well-formed (`data: <json>\n\n`)
 *   - they decode back into schema-valid AgentEvents via createAgentEventSSEParser
 *   - the stream ends in exactly one terminal event (`done`/`error`)
 *   - a degraded run (budget cap) still terminates cleanly with `done`
 */

import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { MockLanguageModelV3 } from 'ai/test';
import type { AgentEvent } from '@x402-flight-scaffold/shared';
import { createAgentEventSSEParser } from '@x402-flight-scaffold/shared';
import type { AgentRuntimeConfig } from '@x402-flight-scaffold/agent';
import { createAgentServer, createFlightTools, streamAgentToSSE } from '@x402-flight-scaffold/agent';
import {
  makeMockClientSigner,
  makeOfflineAlgorandClient,
  startServer,
  MOCK_CLIENT_ADDRESS,
  type RunningServer
} from './x402-client-helpers.js';

let running: RunningServer | undefined;
let agentServer: Server | undefined;

afterEach(async () => {
  if (agentServer) {
    await new Promise<void>((resolve) => agentServer!.close(() => resolve()));
    agentServer = undefined;
  }
  await running?.close();
  running = undefined;
});

const ID_0 = 'opt_DEN-BOS-20260712-0';
const ID_1 = 'opt_DEN-BOS-20260712-1';

const SEARCH_CONSTRAINTS = {
  origin: 'DEN',
  destination: 'BOS',
  departureDate: '2026-07-12',
  tripType: 'one-way',
  preferredDepartureWindow: 'early_morning',
  maxStops: 1,
  priorities: ['price', 'departure_time']
};

function usage(inputTotal: number, outputTotal: number) {
  return {
    inputTokens: { total: inputTotal, noCache: inputTotal, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: outputTotal, text: outputTotal, reasoning: 0 }
  };
}

function toolCall(toolCallId: string, toolName: string, input: unknown) {
  return {
    content: [{ type: 'tool-call' as const, toolCallId, toolName, input: JSON.stringify(input) }],
    finishReason: { unified: 'tool-calls' as const, raw: 'tool-calls' },
    usage: usage(120, 24),
    warnings: []
  };
}

function finalText(text: string) {
  return {
    content: [{ type: 'text' as const, text }],
    finishReason: { unified: 'stop' as const, raw: 'stop' },
    usage: usage(200, 25),
    warnings: []
  };
}

function makeScriptedModel(
  steps: Array<ReturnType<typeof toolCall> | ReturnType<typeof finalText>>
): MockLanguageModelV3 {
  let step = 0;
  return new MockLanguageModelV3({
    doGenerate: async () => {
      const idx = Math.min(step, steps.length - 1);
      step += 1;
      return steps[idx];
    }
  });
}

function searchThenEnrich(offerIds: string[]) {
  return [
    toolCall('call-search-1', 'search_flights', SEARCH_CONSTRAINTS),
    toolCall('call-enrich-1', 'enrich_offers', { offerIds }),
    finalText('Done.')
  ];
}

/** Collect raw frame strings, then decode them with the shared streaming parser. */
function decodeFrames(frames: string[]): AgentEvent[] {
  const parser = createAgentEventSSEParser();
  const events: AgentEvent[] = [];
  for (const f of frames) {
    events.push(...parser.push(f));
  }
  return events;
}

describe('streamAgentToSSE (offline agent→SSE plumbing)', () => {
  it('emits well-formed SSE frames that decode to a step+done sequence', async () => {
    running = await startServer();
    const tools = createFlightTools({
      baseUrl: running.baseUrl,
      signer: makeMockClientSigner(),
      algorandClient: makeOfflineAlgorandClient(),
      budgetCapMicroUsdc: 1_000_000n
    });

    const frames: string[] = [];
    await streamAgentToSSE(
      {
        message: 'Find me a cheap one-way DEN→BOS morning flight.',
        model: makeScriptedModel(searchThenEnrich([ID_0, ID_1])),
        tools,
        budgetCapMicroUsdc: 1_000_000n
      },
      (frame) => frames.push(frame)
    );

    // Every frame is a well-formed SSE data frame.
    expect(frames.length).toBeGreaterThan(0);
    for (const f of frames) {
      expect(f.startsWith('data: ')).toBe(true);
      expect(f.endsWith('\n\n')).toBe(true);
    }

    const events = decodeFrames(frames);
    // Decoding consumed every frame (no partial left behind).
    expect(events.length).toBe(frames.length);

    const stepEvents = events.filter((e) => e.type === 'step');
    expect(stepEvents.length).toBeGreaterThanOrEqual(1);

    // Exactly one terminal `done`, and it is last.
    const terminals = events.filter((e) => e.type === 'done' || e.type === 'error');
    expect(terminals.length).toBe(1);
    const last = events[events.length - 1];
    expect(last.type).toBe('done');
    if (last.type === 'done') {
      expect(last.response.payment.stoppedReason).toBe('completed');
      // search + enrich/2 settled = $0.05.
      expect(last.response.payment.spent).toBe('$0.05');
      expect(last.response.flights.some((f) => f.enriched)).toBe(true);
    }
  });

  it('a degraded (budget-capped) run still terminates with a single done frame', async () => {
    running = await startServer();
    // cap 30000: search settles (10000); enrich/2 (40000) would exceed → aborted.
    const tools = createFlightTools({
      baseUrl: running.baseUrl,
      signer: makeMockClientSigner(),
      algorandClient: makeOfflineAlgorandClient(),
      budgetCapMicroUsdc: 30_000n
    });

    const frames: string[] = [];
    await streamAgentToSSE(
      {
        message: 'Confirm as many DEN→BOS options as you can.',
        model: makeScriptedModel(searchThenEnrich([ID_0, ID_1])),
        tools,
        budgetCapMicroUsdc: 30_000n
      },
      (frame) => frames.push(frame)
    );

    const events = decodeFrames(frames);
    const terminals = events.filter((e) => e.type === 'done' || e.type === 'error');
    expect(terminals.length).toBe(1);
    const last = events[events.length - 1];
    expect(last.type).toBe('done');
    if (last.type === 'done') {
      expect(last.response.payment.stoppedReason).toBe('budget_reached');
      expect(last.response.payment.spent).toBe('$0.01');
    }
  });
});

// ---------------------------------------------------------------------------
// Real node:http socket coverage for createAgentServer — proves the HTTP layer
// (routing, body parse, SSE headers/flush, real socket streaming, error paths)
// that streamAgentToSSE's direct-call tests bypass. Still fully offline: a
// scripted mock model + real tools against the mock-facilitator resource server.
// ---------------------------------------------------------------------------

/** Hand-build an AgentRuntimeConfig pointing tools at the offline resource server. */
function makeDeps(
  baseUrl: string,
  model: MockLanguageModelV3,
  budgetCapMicroUsdc = 1_000_000n
): AgentRuntimeConfig {
  return {
    model,
    makeTools: () =>
      createFlightTools({
        baseUrl,
        signer: makeMockClientSigner(),
        algorandClient: makeOfflineAlgorandClient(),
        budgetCapMicroUsdc
      }),
    budgetCapMicroUsdc,
    searchPriceMicroUsdc: 10_000n,
    enrichUnitPriceMicroUsdc: 20_000n,
    currency: 'USDC',
    getBuyerBalance: async () => ({
      address: MOCK_CLIENT_ADDRESS,
      usdcMicro: '320000',
      usdc: '0.32'
    }),
    meta: {
      modelId: 'mock-model',
      modelChain: ['mock-model'],
      resourceBaseUrl: baseUrl,
      algodServer: 'offline',
      buyerAddress: MOCK_CLIENT_ADDRESS
    }
  };
}

/** Boot the agent server on an ephemeral port and return its base URL. */
async function startAgentServer(deps: AgentRuntimeConfig): Promise<string> {
  const srv = createAgentServer(deps);
  agentServer = srv;
  await new Promise<void>((resolve, reject) => {
    srv.listen(0);
    srv.once('listening', resolve);
    srv.once('error', reject);
  });
  const addr = srv.address() as AddressInfo;
  return `http://127.0.0.1:${addr.port}`;
}

describe('createAgentServer (real node:http socket, offline)', () => {
  it('POST /agent/stream streams SSE frames that decode to step+done', async () => {
    running = await startServer();
    const deps = makeDeps(running.baseUrl, makeScriptedModel(searchThenEnrich([ID_0, ID_1])));
    const base = await startAgentServer(deps);

    const res = await fetch(`${base}/agent/stream`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message: 'Find me a cheap one-way DEN→BOS morning flight.' })
    });

    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/event-stream');

    // The whole SSE payload came down the real socket; decode it with the
    // shared parser the browser uses.
    const text = await res.text();
    const events = createAgentEventSSEParser().push(text);

    expect(events.filter((e) => e.type === 'step').length).toBeGreaterThanOrEqual(1);
    const last = events[events.length - 1];
    expect(last.type).toBe('done');
    if (last.type === 'done') {
      expect(last.response.payment.spent).toBe('$0.05');
      expect(last.response.payment.stoppedReason).toBe('completed');
    }
  });

  it('GET /agent/balance returns the buyer wallet balance', async () => {
    running = await startServer();
    const base = await startAgentServer(
      makeDeps(running.baseUrl, makeScriptedModel(searchThenEnrich([ID_0, ID_1])))
    );
    const res = await fetch(`${base}/agent/balance`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { address: string; usdc: string; usdcMicro: string };
    expect(body.usdc).toBe('0.32');
    expect(body.usdcMicro).toBe('320000');
    expect(body.address).toBe(MOCK_CLIENT_ADDRESS);
  });

  it('GET /health returns ok + the model id', async () => {
    running = await startServer();
    const base = await startAgentServer(
      makeDeps(running.baseUrl, makeScriptedModel(searchThenEnrich([ID_0, ID_1])))
    );
    const res = await fetch(`${base}/health`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; model: string };
    expect(body.ok).toBe(true);
    expect(body.model).toBe('mock-model');
  });

  it('multi-turn: same sessionId accumulates enriched offers + cumulative spend', async () => {
    running = await startServer();
    // One scripted model serves BOTH turns in sequence (shared counter):
    //   turn1: search → enrich(ID_0) → final ; turn2: enrich(ID_1) → final
    const model = makeScriptedModel([
      toolCall('s', 'search_flights', SEARCH_CONSTRAINTS),
      toolCall('e1', 'enrich_offers', { offerIds: [ID_0] }),
      finalText('done turn 1'),
      toolCall('e2', 'enrich_offers', { offerIds: [ID_1] }),
      finalText('done turn 2')
    ]);
    const base = await startAgentServer(makeDeps(running.baseUrl, model));
    const sessionId = 'conv-multi-1';

    const post = async (message: string): Promise<AgentEvent> => {
      const res = await fetch(`${base}/agent/stream`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ message, sessionId })
      });
      expect(res.status).toBe(200);
      const events = createAgentEventSSEParser().push(await res.text());
      return events[events.length - 1];
    };

    const done1 = await post('Find DEN→BOS and confirm the first option.');
    expect(done1.type).toBe('done');
    if (done1.type === 'done') {
      expect(done1.response.flights.filter((f) => f.enriched).length).toBe(1);
    }

    const done2 = await post('Also confirm the second option.');
    expect(done2.type).toBe('done');
    if (done2.type === 'done') {
      // Context retained: turn 2 enriches a different offer; BOTH now show enriched.
      expect(done2.response.flights.filter((f) => f.enriched).length).toBe(2);
      // Cumulative session spend: search $0.01 + enrich $0.02 + enrich $0.02.
      expect(done2.response.payment.spent).toBe('$0.05');
      expect(done2.response.payment.calls.length).toBe(3);
    }
  });

  it('rejects an empty message with 400 and an unknown route with 404', async () => {
    running = await startServer();
    const base = await startAgentServer(
      makeDeps(running.baseUrl, makeScriptedModel(searchThenEnrich([ID_0, ID_1])))
    );

    const empty = await fetch(`${base}/agent/stream`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message: '   ' })
    });
    expect(empty.status).toBe(400);

    const notFound = await fetch(`${base}/nope`, { method: 'GET' });
    expect(notFound.status).toBe(404);
  });
});
