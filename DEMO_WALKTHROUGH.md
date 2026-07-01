# x402 Flight Demo — Workshop Walkthrough

A teaching guide for presenting this repo to **web2 developers who have never
touched a blockchain**. Companion files:

- **`DEMO_RUNBOOK.md`** — the at-podium checklist (start commands, vetted prompts,
  shot list, fallback plan). Glance at that during the demo; read this to prepare.
- **Inline `DEMO POINT N` comments** in the code — the seven anchors below are
  marked in the source so you can scroll and narrate. They exist **only on this
  branch (`feat/workshop-outline`)**, not on the clean example tip.

## The one sentence to keep saying

> **x402 is Stripe-for-machines: no signup, no API key, no checkout page — the
> `402` response and the retry *are* the checkout.**

Every code section below ends with a **"…so what you *didn't* build"** line. That
contrast — against the OAuth dance, the API-key vault, the Stripe webhook, the
billing reconciliation job a web2 dev expects — is what makes x402 land. Keep
returning to it.

## Time budget (modular — drop sections to fit)

| # | Section | ~min | Drop if short on time? |
|---|---------|------|------------------------|
| 1 | Hook: why machine-native payments | 5 | no |
| 2 | Mental model: 3 roles + the handshake | 8 | no |
| 3 | The handshake in code (DEMO POINTs 1–4) | 20 | no — this is the core |
| 4 | The agent's economics (DEMO POINT 5) | 10 | trim to 5 |
| 5 | The blockchain bits, demystified (DEMO POINT 6) | 10 | trim to 5 |
| 6 | Production shape (DEMO POINT 7) | 10 | **yes** — drop first |
| 7 | Live demo | 10 | no |

Full run ≈ 70 min. A tight version is 1+2+3+7 ≈ 45 min.

---

## 1 · Hook — why would a *program* need to pay? (~5 min)

Open on the running UI's landing line: *"Tell me where to fly. I'll pay my own
way."*

The setup: an AI agent calls a paid flight-search API. Each call costs money. But
there's no human to type a credit-card number, and issuing the agent a long-lived
API key means a leaked key can spend forever. **How do you charge a program,
per-call, with a hard ceiling, and no shared secret?**

That's the gap x402 fills. It revives the long-reserved
[`HTTP 402 "Payment Required"`](https://developer.mozilla.org/docs/Web/HTTP/Status/402)
status code into a real protocol: the server quotes a price in a response header,
the client pays and retries, done. The money here is **USDC on Algorand TestNet**
(play money — nothing real at risk).

> **Spine:** this is Stripe-for-machines. By the end they should see that the
> whole payment flow is *two HTTP requests*.

## 2 · Mental model — three roles and one handshake (~8 min)

Draw / show the three roles, then the handshake. (The same diagram is in
`README.md` if you want it on a slide.)

- **Client** — here, the **agent**. Wants the protected resource; holds a wallet.
- **Resource server** — here, the **flight API**. Sells access; never touches a
  blockchain SDK.
- **Facilitator** — a shared service that **verifies** the client's signed payment
  and **settles** it on-chain. This demo uses a *hosted* one (GoPlausible).

```text
Agent (client)              Flight API (resource server)        Facilitator            Algorand
  | 1. POST /api/search            |                                  |                    |
  |------------------------------->|                                  |                    |
  | 2. 402 + payment requirements  |  (in the PAYMENT-REQUIRED header)|                    |
  |<-------------------------------|                                  |                    |
  | 3. sign a payment transaction  |                                  |                    |
  | 4. POST /api/search + PAYMENT-SIGNATURE header                    |                    |
  |------------------------------->| 5. verify(payload)               |                    |
  |                                |--------------------------------->| 6. simulate group  |
  |                                | 7. settle(payload)               |------------------->|
  |                                |--------------------------------->| 8. sign + submit   |
  | 9. 200 + flight results        |<---------------------------------| txId               |
  |<-------------------------------|                                  |                    |
```

The **only** new idea vs. a normal API call: step 2 (a machine-readable price) and
step 4 (retry with a signed payment attached). Everything else is ordinary HTTP.

> **…so what you didn't build:** no account system, no API-key issuance/rotation,
> no Stripe integration, no billing webhook. The price lives in a header.

## 3 · The handshake in code (~20 min) — the core of the talk

Four anchors. Have the files open on `feat/workshop-outline`.

### DEMO POINT 1 — a route becomes "payment required" · `packages/server/src/app.ts`

Show `buildRoutes()` and `paymentMiddlewareFromHTTPServer(httpServer)`. The point:
gating is **declarative middleware**, not code sprinkled through the handler. A
route just declares what it charges:

```ts
'POST /api/search': {
  accepts: { scheme: 'exact', network, payTo: config.merchantAddress,
             price: usd(config.searchPriceUsd), extra: sharedExtra }
}
```

An unpaid request never reaches the handler — the middleware returns `402` first.
Show the **real** `402` (from a terminal, `DEMO_RUNBOOK.md` has the curl). The
requirements come back in a `PAYMENT-REQUIRED` response header (base64 JSON):

```json
{
  "x402Version": 2,
  "error": "Payment required",
  "resource": { "url": "http://localhost:8787/api/search" },
  "accepts": [{
    "scheme": "exact",
    "network": "algorand:SGO1GKSzyE7IEPItTxCByw9x8FmnrCDexi9/cOUJOiI=",
    "amount": "10000",            // atomic micro-USDC = $0.01
    "asset": "10458941",          // the USDC asset id on TestNet
    "payTo": "JPAUOQD…C2A",       // the merchant wallet
    "maxTimeoutSeconds": 300,
    "extra": { "feePayer": "ZMFK…22AA", "asset": "10458941", "decimals": 6 }
  }]
}
```

Walk the fields: **who** to pay (`payTo`), **how much** (`amount`, atomic units),
**what asset** (`asset`), **which chain** (`network`, a CAIP-2 id), and `feePayer`
(covered in DEMO POINT 6). That's a complete, machine-readable invoice.

> **…so what you didn't build:** no pricing endpoint, no docs page telling clients
> the price — the `402` *is* the price list, negotiated per request.

### DEMO POINT 2 — the client pays and retries · `packages/agent/src/tools/flight-tools.ts`

This module **is** the x402 client. Show `paidPost()` and the `wrapFetchWithPayment`
wiring. The narration: the agent calls the API like any `fetch`; the wrapper does
the whole 402 dance automatically — sees the `402`, reads the requirements, signs
an Algorand payment, and **retries the same request** with the signed payload in
the **`PAYMENT-SIGNATURE`** header. On success the server returns `200` + data.

The one subtlety worth showing: the wrapper folds two different failure modes into
one never-throwing `ToolResult` (`ok` / `budget_reached` / `payment_failed`), so
the agent loop never sees an exception. (The header block at the top of the file
explains the two regimes.)

> **…so what you didn't build:** no OAuth redirect, no token refresh, no signature
> code — signing + retry is a `wrapFetchWithPayment(fetch, client)` wrapper.

### DEMO POINT 3 — the hard budget cap · `packages/agent/src/tools/flight-tools.ts`

Scroll to `client.onBeforePaymentCreation(...)`. **This is the safety story.** The
cap is enforced in **code**, before any payment is created:

```ts
if (spent + price > cap) { abortedForBudget = true; return { abort: true, reason }; }
```

Emphasize: the LLM is *told* the budget in its prompt, but the prompt is advisory.
The real ceiling is this closure — a hallucinating or adversarial model **cannot**
overspend, because the gate runs outside the model. Pair it with the guard in
`tool-wrappers.ts` (`enrich_offers` rejects any offer id the search didn't return,
before paying) to make the point: **money-touching safety lives in code, not in
the prompt.**

> **…so what you didn't build:** no trust in the model's judgment for spending. A
> leaked/confused agent is bounded by a `bigint` comparison, not a policy doc.

### DEMO POINT 4 — one typed contract · `packages/shared/src/index.ts`

Show the zod schemas (`SearchToolInputSchema`, `FlightSchema`,
`PaymentSummarySchema`). One package defines the shapes the agent, the server, and
the UI all import — so the wire format can't drift between them. Call out the
deliberate choice to keep money as **strings** (atomic micro-USDC), never floats —
a recurring correctness theme in payments code.

> **…so what you didn't build:** no hand-kept API docs, no client/server type
> drift — the schema is the contract, checked at every boundary.

## 4 · The agent's economics (~10 min)

### DEMO POINT 5 — the agent's job · `packages/agent/src/agent/system-prompt.ts`

The model's job is deliberately **small**: parse the request into search
constraints, then choose which offers to pay to enrich. Show the two-tier pricing
it reasons about:

- `search_flights` — **$0.01**, returns ranked candidates with **no prices yet**.
- `enrich_offers` — **$0.02 per offer** (1–4 per call), reveals confirmed price +
  carbon.

This is the whole economic idea: **searching is cheap; confirming costs money, so
the agent only pays to confirm the offers that could actually win** — spending the
least that still answers the question, under the hard cap. In the DEN→BOS demo it
finds 4 options, enriches only the **2 nonstops**, and spends **$0.05 of $0.10**.

The loop itself (`flight-agent.ts`) is the Vercel AI SDK's `generateText` with the
two tools; **code** (`compose.ts`) builds the final structured answer — the model
never writes the summary. Keep this light unless the audience asks.

> **…so what you didn't build:** no metering service, no per-feature entitlement
> checks — cost is a signal the agent plans around, priced right into the tool.

## 5 · The blockchain bits, demystified (~10 min)

Keep this reassuring. The message: **real value moves, but you didn't write chain
code.**

### DEMO POINT 6 — the facilitator + "fee abstraction" · `packages/server/src/config.ts`

Show `facilitatorUrl` and `feePayerAddress`. Two points:

1. **The facilitator does the chain work.** The resource server just forwards the
   payment to `FACILITATOR_URL` (a hosted service) to verify + settle. The server
   imports no blockchain SDK for settlement.
2. **Fee abstraction** — the `feePayer` in the requirements is the *facilitator's*
   wallet. It pays the tiny network transaction fee, so **the agent's wallet needs
   USDC to spend but no ALGO to transact.** (It needs a one-time ~0.2 ALGO minimum
   balance just to *hold* the USDC asset — mention only if asked.)

Optionally show the replay-protection hook in `app.ts` (`seenTxids`): a signed
payment can't be re-used. One line: "the facilitator is the authoritative
double-spend guard; this is belt-and-suspenders."

> **…so what you didn't build:** no node, no wallet-fee management, no chain SDK on
> the server, no gas top-ups for the agent.

## 6 · Production shape — it's not a toy (~10 min, drop first if short)

### DEMO POINT 7 — the payment-agnostic seam · `packages/server/src/providers/types.ts`

The `FlightProvider` interface is the punchline of the architecture: **the x402
payment flow is identical whether flights come from the deterministic mock or the
live Duffel API.** Payments and data source are cleanly separated — you can swap
real inventory in without touching a line of payment code.

Then name-drop the rest (prose, no need to open each):

- **Model fallback** (`runtime/fallback-model.ts`) — a cheapest-first pool; a
  rate-limited model falls through to the next without re-running the paid loop.
- **Multi-turn "re-rank for free"** — change a priority mid-conversation ("actually
  I care most about carbon") and the agent re-ranks **already-purchased** enriched
  data with **no new payment**. *(This is the most memorable economic beat — make
  sure it makes the live demo; see the run-book.)*
- **Abort on disconnect** — if the user navigates away, the in-flight run is
  aborted so the agent stops paying for a result nobody will see.

> **…so what you didn't build:** the payment layer didn't leak into the data layer,
> the model layer, or the request lifecycle. x402 stays a thin, swappable seam.

## 7 · Live demo (~10 min)

Drive it from `DEMO_RUNBOOK.md`. The beats, in order:

1. **The hero run** — DEN→BOS. Narrate the streaming trace ("Searching DEN→BOS…",
   "Confirming the two nonstops…"), the flight cards, the recommendation, and the
   **spend meter filling call-by-call** ($0.01 search, then $0.04 enrich → $0.05).
2. **Re-rank for free** — a follow-up that changes a priority; new recommendation,
   **no new spend**. (The strongest illustration of the economic model.)
3. **Graceful decline** — "What about Denver to Tokyo?" → it politely declines,
   **spends $0**, no crash (the route guard fires *before* paying).

Then land the closer: *two HTTP requests, a header, and a signature — that's the
entire payment system. No signup, no API key, no checkout.*

---

## Appendix — the two messages on the wire

**Response (server → client), `402`, in the `PAYMENT-REQUIRED` header** — the
machine-readable invoice (decoded JSON shown in DEMO POINT 1).

**Retry (client → server), `PAYMENT-SIGNATURE` header** — a base64 payload
containing the **signed Algorand payment**: a 2-transaction atomic group where the
agent signs the USDC transfer and the facilitator's `feePayer` covers the group
fee. The server hands it to the facilitator to verify + settle, then returns `200`.

That's it. The rest of the repo is a normal TypeScript monorepo.
