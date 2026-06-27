/**
 * Phase 7 — the agent HTTP/SSE endpoint.
 *
 * A dependency-free `node:http` server (no express) exposing:
 *   - `POST /agent/stream` — body `{ message }`; runs one agent turn and streams
 *     `AgentEvent`s as `text/event-stream`. A FRESH FlightTools is minted per
 *     request (budget/spend is a per-factory closure — sharing it would leak
 *     spend across turns).
 *   - `GET /health` — liveness probe.
 *
 * The browser reaches this via the Vite dev proxy (`/agent` → this server), so
 * the POST is same-origin and no CORS is needed. (A served `dist` build would
 * need CORS or static-serving here — not wired in this phase.)
 */

import { createServer, type IncomingMessage, type ServerResponse, type Server } from 'node:http';
import { streamAgentToSSE } from './sse.js';
import type { AgentRuntimeConfig } from '../runtime/deps.js';

export const STREAM_PATH = '/agent/stream';

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

async function readBody(req: IncomingMessage): Promise<string> {
  let body = '';
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 1_000_000) {
      throw new Error('request body too large');
    }
  }
  return body;
}

async function handle(
  req: IncomingMessage,
  res: ServerResponse,
  deps: AgentRuntimeConfig
): Promise<void> {
  const pathname = new URL(req.url ?? '/', 'http://localhost').pathname;

  if (req.method === 'GET' && pathname === '/health') {
    sendJson(res, 200, { ok: true, model: deps.meta.modelId });
    return;
  }

  // Live buyer-wallet balance for the always-on balance display. Read-only.
  if (req.method === 'GET' && pathname === '/agent/balance') {
    try {
      sendJson(res, 200, await deps.getBuyerBalance());
    } catch (err) {
      sendJson(res, 502, { error: err instanceof Error ? err.message : String(err) });
    }
    return;
  }

  if (req.method !== 'POST' || pathname !== STREAM_PATH) {
    sendJson(res, 404, { error: 'not found' });
    return;
  }

  let message: string;
  try {
    const raw = await readBody(req);
    const parsed = JSON.parse(raw || '{}') as { message?: unknown };
    message = typeof parsed.message === 'string' ? parsed.message : '';
  } catch (err) {
    sendJson(res, 400, { error: `bad request: ${err instanceof Error ? err.message : String(err)}` });
    return;
  }
  if (message.trim() === '') {
    sendJson(res, 400, { error: 'message is required' });
    return;
  }

  // SSE headers — disable caching/compression and flush before the first frame
  // so events reach the browser as they are produced (not buffered).
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
    'x-accel-buffering': 'no'
  });
  res.flushHeaders?.();

  // Stop writing if the client disconnects (the browser aborts the fetch when a
  // new prompt is submitted or the tab closes). The in-flight run finishes in
  // the background harmlessly.
  let closed = false;
  req.on('close', () => {
    closed = true;
  });
  const write = (frame: string): void => {
    if (!closed) {
      res.write(frame);
    }
  };

  // FRESH tools per request: spend resets to 0 for this turn.
  const tools = deps.makeTools();
  await streamAgentToSSE(
    {
      message,
      model: deps.model,
      tools,
      budgetCapMicroUsdc: deps.budgetCapMicroUsdc,
      searchPriceMicroUsdc: deps.searchPriceMicroUsdc,
      enrichUnitPriceMicroUsdc: deps.enrichUnitPriceMicroUsdc,
      currency: deps.currency
    },
    write
  );

  if (!closed) {
    res.end();
  }
}

/** Build the agent SSE server (call `.listen(port)` to start it). */
export function createAgentServer(deps: AgentRuntimeConfig): Server {
  return createServer((req, res) => {
    void handle(req, res, deps).catch((err) => {
      // Last-resort guard: a handler throw must not crash the process.
      if (!res.headersSent) {
        sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) });
      } else {
        res.end();
      }
    });
  });
}
