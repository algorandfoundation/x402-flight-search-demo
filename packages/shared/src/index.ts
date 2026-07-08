import { z } from 'zod';

// Money helpers (micro-USD / 6-decimal USDC math).
export * from './money.js';

// Supported airports — single source of truth for the demo route network.
export * from './airports.js';

// Deterministic scoring / ranking (pure; used by the server AND the agent's
// mid-conversation re-rank). Type-only import back to this file is erased, so
// the re-export below is not a runtime cycle.
export * from './score.js';

/**
 * Shared zod schemas + inferred types for the x402 flight-search demo.
 *
 * These describe the contract between the agent, the resource server's paid
 * tools (`search_flights`, `enrich_offers`), and the structured UI response —
 * one source of truth imported by the agent, the server, and the client.
 *
 * Monetary fields are kept as strings on the wire to avoid float rounding
 * (micro-USDC math happens with BigInt elsewhere).
 */

// ═══ DEMO POINT 4 — one typed contract (see DEMO_WALKTHROUGH.md §3) ═══
// The zod schemas below are the SINGLE source of truth for the shapes the agent,
// the server, and the UI all exchange — so the wire format can't drift between
// them. Note money is kept as STRINGS (atomic micro-USDC), never floats.

// ---------------------------------------------------------------------------
// Search constraints (shared by the search tool input and the response panel)
// ---------------------------------------------------------------------------

export const TripTypeSchema = z.enum(['one-way', 'round-trip']);
export type TripType = z.infer<typeof TripTypeSchema>;

/**
 * Parsed search intent — one canonical shape reused by BOTH the `search_flights`
 * tool input and the response's `constraints` panel, so the agent, server, and
 * UI never drift. `preferredDepartureWindow` and `priorities` are left
 * open-ended strings (their closed sets are not fixed).
 */
export const SearchConstraintsSchema = z.object({
  origin: z.string(),
  destination: z.string(),
  departureDate: z.string(),
  tripType: TripTypeSchema,
  preferredDepartureWindow: z.string().optional(),
  maxStops: z.number().int().nonnegative(),
  priorities: z.array(z.string())
});
export type SearchConstraints = z.infer<typeof SearchConstraintsSchema>;

// ---------------------------------------------------------------------------
// Paid tool inputs
// ---------------------------------------------------------------------------

// 4.1
/** Input to the paid `search_flights` tool (cheap tier). */
export const SearchToolInputSchema = z.object({
  searchIntentId: z.string(),
  // Optional: the original NL string the agent parsed. The paid resource route
  // only needs `constraints`; `message` is informational context for the LLM.
  message: z.string().optional(),
  constraints: SearchConstraintsSchema
});
export type SearchToolInput = z.infer<typeof SearchToolInputSchema>;

/**
 * Input to the paid `enrich_offers` tool (enrich tier).
 * Hard cap: 1..4 offer ids per call (price scales with count; >4 is rejected).
 */
export const EnrichToolInputSchema = z.object({
  searchIntentId: z.string(),
  offerIds: z.array(z.string()).min(1).max(4),
  // The user's search constraints, forwarded so the server ranks the enriched
  // set by the user's priorities (e.g. carbon-first) instead of the price-first
  // default. Optional for back-compat; absent → server falls back to neutral.
  constraints: SearchConstraintsSchema.optional()
});
export type EnrichToolInput = z.infer<typeof EnrichToolInputSchema>;

// ---------------------------------------------------------------------------
// Flight cards
// ---------------------------------------------------------------------------

export const PriceBandSchema = z.enum(['low', 'medium', 'high']);
export type PriceBand = z.infer<typeof PriceBandSchema>;

export const CarbonLabelSchema = z.enum(['low', 'medium', 'high']);
export type CarbonLabel = z.infer<typeof CarbonLabelSchema>;

/** Confirmed money price, only present once an offer is enriched. */
export const PriceSchema = z.object({
  amount: z.string(),
  currency: z.string()
});
export type Price = z.infer<typeof PriceSchema>;

/** Estimated carbon, only present once an offer is enriched. */
export const CarbonSchema = z.object({
  kgCo2e: z.number(),
  label: CarbonLabelSchema,
  estimated: z.boolean()
});
export type Carbon = z.infer<typeof CarbonSchema>;

// 4.2
export const FlightSchema = z.object({
  id: z.string(),
  airline: z.string(),
  flightNumbers: z.array(z.string()),
  departureAirport: z.string(),
  arrivalAirport: z.string(),
  departureTime: z.string(),
  arrivalTime: z.string(),
  durationMinutes: z.number().int().nonnegative(),
  stops: z.number().int().nonnegative(),
  priceBand: PriceBandSchema,
  enriched: z.boolean(),
  // Expensive fields: null until the offer is enriched.
  price: PriceSchema.nullable(),
  carbon: CarbonSchema.nullable(),
  score: z.number(),
  badges: z.array(z.string()),
  explanation: z.string()
});
export type Flight = z.infer<typeof FlightSchema>;

// ---------------------------------------------------------------------------
// Recommendation
// ---------------------------------------------------------------------------

export const RecommendationSchema = z.object({
  flightId: z.string(),
  reason: z.string()
});
export type Recommendation = z.infer<typeof RecommendationSchema>;

// ---------------------------------------------------------------------------
// Payment summary / budget banner
// ---------------------------------------------------------------------------

export const PaymentCallSchema = z.object({
  tool: z.string(),
  /** Present for enrich_offers (number of offers in the batch). */
  count: z.number().int().positive().optional(),
  price: z.string()
});
export type PaymentCall = z.infer<typeof PaymentCallSchema>;

export const StoppedReasonSchema = z.enum([
  'completed',
  'budget_reached',
  'insufficient_funds'
]);
export type StoppedReason = z.infer<typeof StoppedReasonSchema>;

// 4.3
export const PaymentSummarySchema = z.object({
  currency: z.string(),
  cap: z.string(),
  spent: z.string(),
  calls: z.array(PaymentCallSchema),
  stoppedReason: StoppedReasonSchema
});
export type PaymentSummary = z.infer<typeof PaymentSummarySchema>;

// ---------------------------------------------------------------------------
// Full structured response streamed to the UI
// ---------------------------------------------------------------------------

export const StructuredResponseSchema = z.object({
  summary: z.string(),
  constraints: SearchConstraintsSchema,
  recommendation: RecommendationSchema,
  payment: PaymentSummarySchema,
  flights: z.array(FlightSchema)
});
export type StructuredResponse = z.infer<typeof StructuredResponseSchema>;

// ---------------------------------------------------------------------------
// Agent loop SSE events (browser-safe: the frontend consumes these live)
// ---------------------------------------------------------------------------

/**
 * Per-tool outcome inside a `step` event. `paidMicroUsdc` is the ATOMIC
 * micro-USDC settled spend attributable to this tool call, kept as a STRING
 * (bigints are not JSON-serializable). `count` mirrors the enrich batch size.
 */
export const AgentToolResultEventSchema = z.object({
  tool: z.string(),
  status: z.enum(['ok', 'budget_reached', 'payment_failed']),
  /** Atomic micro-USDC settled this call, as a decimal string. Present for `ok`. */
  paidMicroUsdc: z.string().optional(),
  /** Enrich batch size, when applicable. */
  count: z.number().int().positive().optional()
});
export type AgentToolResultEvent = z.infer<typeof AgentToolResultEventSchema>;

/**
 * Discriminated union streamed by `runFlightAgent`:
 *   - `step`  — one per model step (onStepFinish): the tools it called and
 *               their outcomes. Money is in ATOMIC micro-USDC strings.
 *   - `done`  — terminal success; carries the composed StructuredResponse
 *               (whose `payment` money fields are FORMATTED USD strings).
 *   - `error` — terminal failure with a human-readable reason.
 */
export const AgentEventSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('step'),
    stepNumber: z.number().int().nonnegative(),
    toolCalls: z.array(z.string()),
    toolResults: z.array(AgentToolResultEventSchema),
    totalTokens: z.number().int().nonnegative().optional(),
    /** The model's per-step reasoning narration (what it's about to do / found),
     *  surfaced in the UI trace. Absent when the model emitted no text. */
    text: z.string().optional()
  }),
  z.object({
    type: z.literal('done'),
    response: StructuredResponseSchema
  }),
  z.object({
    type: z.literal('error'),
    reason: z.string()
  })
]);
export type AgentEvent = z.infer<typeof AgentEventSchema>;

// ---------------------------------------------------------------------------
// SSE framing for AgentEvent — ONE codec used by BOTH sides (the agent HTTP
// server encodes; the browser live transport decodes), so the wire format and
// the zod validation can never drift between producer and consumer. Pure JS:
// browser-safe and node-safe. Frame = `data: <json>\n\n` per event.
// ---------------------------------------------------------------------------

/** Encode one AgentEvent as a complete SSE frame (`data: <json>\n\n`). */
export function encodeAgentEventSSE(event: AgentEvent): string {
  return `data: ${JSON.stringify(event)}\n\n`;
}

/**
 * A stateful, streaming SSE decoder. Feed it decoded text chunks (in order) via
 * `push`; it buffers partial frames across chunk boundaries and returns the
 * AgentEvents completed by that chunk. Each `data:` payload is JSON-parsed and
 * validated with `AgentEventSchema` (throws on malformed/foreign frames).
 * Lines that are not `data:` (e.g. `: keepalive` comments) are ignored.
 */
export function createAgentEventSSEParser(): { push(chunk: string): AgentEvent[] } {
  let buffer = '';
  return {
    push(chunk: string): AgentEvent[] {
      buffer += chunk;
      const out: AgentEvent[] = [];
      let sep: number;
      // Frames are separated by a blank line (\n\n). CRLF is normalized first.
      buffer = buffer.replace(/\r\n/g, '\n');
      while ((sep = buffer.indexOf('\n\n')) !== -1) {
        const rawFrame = buffer.slice(0, sep);
        buffer = buffer.slice(sep + 2);
        const dataPayload = rawFrame
          .split('\n')
          .filter((line) => line.startsWith('data:'))
          .map((line) => line.slice('data:'.length).replace(/^ /, ''))
          .join('\n');
        if (dataPayload === '') {
          continue; // comment-only / keepalive frame
        }
        out.push(AgentEventSchema.parse(JSON.parse(dataPayload)));
      }
      return out;
    }
  };
}
