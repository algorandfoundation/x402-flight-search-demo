/**
 * The agent HTTP/SSE endpoint.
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
 * need CORS or static-serving here — not wired in this demo.)
 */

import { createServer, type IncomingMessage, type ServerResponse, type Server } from 'node:http';
import { streamAgentToSSE } from './sse.js';
import { createAgentTurnSession, type AgentTurnSession } from '../agent/index.js';
import type { FlightTools } from '../tools/index.js';
import type { AgentRuntimeConfig } from '../runtime/deps.js';

export const STREAM_PATH = '/agent/stream';

/** A live multi-turn conversation: persistent history/state + a persistent tools
 *  instance (cumulative spend), keyed by client-supplied sessionId. */
interface AgentSession {
  turn: AgentTurnSession;
  tools: FlightTools;
  lastUsed: number;
}

const SESSION_TTL_MS = 30 * 60_000; // evict conversations idle > 30 min
const MAX_SESSIONS = 100; // LRU cap (demo backstop; not a real concurrency target)

/** Evict idle sessions (TTL) and enforce the LRU size cap. */
function evictStaleSessions(sessions: Map<string, AgentSession>, now: number): void {
  for (const [id, s] of sessions) {
    if (now - s.lastUsed > SESSION_TTL_MS) {
      sessions.delete(id);
    }
  }
  while (sessions.size > MAX_SESSIONS) {
    let oldestId: string | undefined;
    let oldest = Infinity;
    for (const [id, s] of sessions) {
      if (s.lastUsed < oldest) {
        oldest = s.lastUsed;
        oldestId = id;
      }
    }
    if (oldestId === undefined) break;
    sessions.delete(oldestId);
  }
}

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
  deps: AgentRuntimeConfig,
  sessions: Map<string, AgentSession>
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
  let sessionId: string | undefined;
  try {
    const raw = await readBody(req);
    const parsed = JSON.parse(raw || '{}') as { message?: unknown; sessionId?: unknown };
    message = typeof parsed.message === 'string' ? parsed.message : '';
    sessionId =
      typeof parsed.sessionId === 'string' && parsed.sessionId.trim() !== ''
        ? parsed.sessionId.trim()
        : undefined;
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

  // Stop the run if the client disconnects (the browser aborts the fetch when a
  // new prompt is submitted or the tab closes): `closed` gates further writes,
  // and aborting the controller halts the agent loop so it stops calling the
  // model — and paying for tools — for a result nobody will see.
  let closed = false;
  const abort = new AbortController();
  req.on('close', () => {
    closed = true;
    abort.abort();
  });
  const write = (frame: string): void => {
    if (!closed) {
      res.write(frame);
    }
  };

  const baseCap = deps.budgetCapMicroUsdc;

  if (sessionId) {
    // MULTI-TURN: reuse the persistent session (history + cumulative-spend tools).
    // Per-turn cap top-up: each turn gets `baseCap` of fresh headroom on top of
    // whatever the session has already spent.
    const now = Date.now();
    evictStaleSessions(sessions, now);
    let s = sessions.get(sessionId);
    if (!s) {
      s = { turn: createAgentTurnSession(), tools: deps.makeTools(), lastUsed: now };
      sessions.set(sessionId, s);
    }
    s.lastUsed = now;
    const turnCap = s.tools.getSpentMicroUsdc() + baseCap;
    s.tools.setCapMicroUsdc(turnCap);
    await streamAgentToSSE(
      {
        message,
        model: deps.model,
        tools: s.tools,
        budgetCapMicroUsdc: baseCap, // per-turn budget (system prompt + predicate)
        displayCapMicroUsdc: turnCap, // cumulative cap shown in payment.cap
        spendCeilingMicroUsdc: baseCap,
        searchPriceMicroUsdc: deps.searchPriceMicroUsdc,
        enrichUnitPriceMicroUsdc: deps.enrichUnitPriceMicroUsdc,
        currency: deps.currency,
        session: s.turn,
        abortSignal: abort.signal
      },
      write
    );
  } else {
    // SINGLE-SHOT (no sessionId): fresh tools, spend resets to 0 for this turn.
    const tools = deps.makeTools();
    await streamAgentToSSE(
      {
        message,
        model: deps.model,
        tools,
        budgetCapMicroUsdc: baseCap,
        searchPriceMicroUsdc: deps.searchPriceMicroUsdc,
        enrichUnitPriceMicroUsdc: deps.enrichUnitPriceMicroUsdc,
        currency: deps.currency,
        abortSignal: abort.signal
      },
      write
    );
  }

  if (!closed) {
    res.end();
  }
}

/** Build the agent SSE server (call `.listen(port)` to start it). Multi-turn
 *  sessions live in a per-server Map (isolated; evicted by TTL/LRU). */
export function createAgentServer(deps: AgentRuntimeConfig): Server {
  const sessions = new Map<string, AgentSession>();
  return createServer((req, res) => {
    void handle(req, res, deps, sessions).catch((err) => {
      // Last-resort guard: a handler throw must not crash the process.
      if (!res.headersSent) {
        sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) });
      } else {
        res.end();
      }
    });
  });
}
