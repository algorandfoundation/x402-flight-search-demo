# x402 Flight Search Demo

An end-to-end demo of an **autonomous AI agent that pays for the APIs it calls**,
using the [x402](https://x402.org) payment protocol on the Algorand blockchain.

You type a plain-English trip request ("Denver to Boston on the 6th, cheapest").
A server-side agent interprets it, calls a **paid** flight-search API, pays the
per-call fee out of its own wallet with no human in the loop, enriches the best
options, and streams its reasoning and the results back to the browser.

This repo is written to be read. If you come from a web2 background and have never
touched a blockchain, the goal is for the payment machinery to feel like "just
another HTTP request that happens to settle money." Most of the interesting code
is small and heavily commented — see [Where the interesting code lives](#where-the-interesting-code-lives).

## What is x402?

x402 is an HTTP-native payment protocol built on the long-reserved
[HTTP 402 "Payment Required"](https://developer.mozilla.org/docs/Web/HTTP/Status/402)
status code. It lets a server charge for a request without API keys, accounts, or
a checkout page. Three roles cooperate:

- **Client** (here: the agent) requests a protected resource.
- **Resource server** (here: the flight API) answers an unpaid request with
  `402 Payment Required` plus machine-readable **payment requirements** (price,
  asset, who to pay, on which network).
- **Facilitator** verifies the client's signed payment and settles it on-chain,
  so the resource server never has to touch a blockchain SDK itself.

The client reads the requirements, signs a payment transaction, and **retries the
same request** with a `PAYMENT-SIGNATURE` header. The server hands that to the
facilitator to verify and settle, then returns the real `200` response.

```text
Agent (client)              Flight API (resource server)        Facilitator            Algorand
  |                                |                                  |                    |
  | 1. POST /api/search            |                                  |                    |
  |------------------------------->|                                  |                    |
  | 2. 402 + payment requirements  |                                  |                    |
  |<-------------------------------|                                  |                    |
  | 3. sign payment txn            |                                  |                    |
  | 4. POST /api/search + PAYMENT-SIGNATURE                           |                    |
  |------------------------------->| 5. verify(payload)               |                    |
  |                                |--------------------------------->| 6. simulate group  |
  |                                |                                  |------------------->|
  |                                | 7. settle(payload)               |                    |
  |                                |--------------------------------->| 8. sign + submit   |
  |                                |                                  |------------------->|
  | 9. 200 + flight results        |<---------------------------------| txId               |
  |<-------------------------------|                                  |                    |
```

The payment is **USDC on the Algorand TestNet** (play money — no real funds are at
risk). Thanks to x402's *fee abstraction*, the facilitator pays the tiny network
transaction fee, so the agent's wallet never needs ALGO (Algorand's native token)
to *transact* — only USDC to spend, plus a small one-time ALGO minimum balance to
hold the USDC asset.

## How it runs

`npm run dev` starts three processes (the blockchain itself is a public TestNet, so
there is nothing to run locally for it):

```text
Browser (Vite dev server :5173)
   │  POST /agent/stream  (proxied, same-origin)
   ▼
Agent SSE server (:8788)  ── owns the buyer wallet; runs the LLM loop
   │  paid POST /api/search, /api/enrich/N  (x402)
   ▼
Flight API / resource server (:8787, Express)  ── x402-gated; generates flights
   │  verify + settle
   ▼
Hosted facilitator (GoPlausible)  ──►  Algorand TestNet (USDC)
```

- The **browser** never signs a payment. It just streams the agent's steps over
  Server-Sent Events and renders flight cards, a recommendation, and a live
  spend/budget meter.
- The **agent** holds a server-side wallet and is the x402 *client*. It enforces a
  hard spending cap in code before each payment.
- The **flight API** is the x402 *resource server*. Its paid routes are gated
  by the [`@x402/express`](https://www.npmjs.com/package/@x402/express) middleware.
- Payment verification and settlement are handled by a **hosted facilitator**
  (configurable via `FACILITATOR_URL`), so this demo does not run its own. The
  `packages/facilitator` package is an unimplemented placeholder that shows where
  you would build your own facilitator service.

## The two paid tools

The agent has exactly two tools, both priced and x402-gated:

| Tool             | Route                  | Price (default) | Returns                                  |
| ---------------- | ---------------------- | --------------- | ---------------------------------------- |
| `search_flights` | `POST /api/search`     | $0.01           | Un-priced candidate flights + scores     |
| `enrich_offers`  | `POST /api/enrich/{N}` | $0.02 × N       | Confirmed price + carbon for 1–4 offers  |

Searching is cheap and returns ranked candidates with no price yet. Revealing the
confirmed price and carbon estimate for an offer costs more, so the agent only
*enriches* the offers that could plausibly win — spending the smallest amount that
still answers your request, all under a hard budget cap. Prices are configurable
(`SEARCH_PRICE_USD`, `ENRICH_UNIT_PRICE_USD`).

## Where the interesting code lives

Start here to understand the payment flow:

- **`packages/server/src/app.ts`** — wires the `@x402/express` middleware and the
  five gated routes. This is where a request becomes "payment required."
- **`packages/agent/src/tools/flight-tools.ts`** — the x402 *client*: how the agent
  signs and retries a paid request, and how the hard budget cap is enforced.
- **`packages/shared/src/index.ts`** — the typed contract (zod schemas) shared by
  the agent, the server, and the UI.
- **`packages/agent/src/agent/flight-agent.ts`** — the model-driven loop that
  decides which paid tools to call.

## Local commands

```sh
npm install
npm run dev        # client + flight API + agent, all together
npm run typecheck
npm run build
npm test           # offline test suite (mock provider, mock facilitator)
```

The offline test suite needs no keys, no network, and no wallet. Note that under
`npm run dev` the **client and flight API start with no configuration**, but the
**agent process needs the live environment below** (a Gemini key and a wallet) and
will exit on boot without it.

## Running the live agent

To drive the agent end-to-end against the real model and TestNet, copy
`.env.example` to `.env` and fill in:

1. **A Gemini API key** (`GOOGLE_GENERATIVE_AI_API_KEY`) — free from
   [aistudio.google.com](https://aistudio.google.com). The agent uses Gemini via
   the Vercel AI SDK.
2. **A funded TestNet wallet** for the agent (the buyer). The order matters —
   the wallet needs a little ALGO before it can opt into the USDC asset:

   ```sh
   npx tsx scripts/gen-key.ts          # 1. create a TestNet account (prints key + address)
   #                                   # 2. fund it with TestNet ALGO (see below)
   npx tsx scripts/optin.ts            # 3. opt the wallet into the USDC asset (needs ALGO)
   #                                   # 4. get TestNet USDC (see below)
   npx tsx scripts/check-readiness.ts  # 5. confirm ALGO min-balance + USDC are in place
   ```

   - **TestNet ALGO** (for the minimum balance) comes from an Algorand TestNet
     dispenser, e.g. [lora.algokit.io/testnet](https://lora.algokit.io/testnet)
     ("Fund" a wallet) or [bank.testnet.algorand.network](https://bank.testnet.algorand.network).
   - **TestNet USDC** is the less obvious one: get it from Circle's faucet at
     [faucet.circle.com](https://faucet.circle.com) — select **Algorand** and paste
     the address. This issues the same USDC asset (`10458941`) the demo pays in.

Every configuration value is documented inline in `.env.example`.

### Note on multi-turn cost

In a multi-turn conversation the agent replays the full history — including prior
tool results — to the model on every turn, so token usage (and therefore latency
and model cost) grows roughly quadratically over a long conversation. This is
accepted for a demo; a production version would summarize or trim older history.
Note this is model-token cost, separate from the per-tool USDC spend, which stays
bounded by the hard budget cap.

## Flight data source (mock vs. Duffel)

The flight API reads offers through a `FlightProvider` seam
(`packages/server/src/providers`), so the x402 payment flow is identical no matter
where the offers come from:

- **Mock (default):** a deterministic local generator — zero setup, reproducible,
  fully offline. This is what runs with no configuration and what the test suite
  uses.
- **Duffel (live):** real offers from the [Duffel](https://duffel.com) API in test
  mode. Set a Duffel **test** token in `.env` to enable it:

  ```sh
  DUFFEL_TEST_TOKEN=duffel_test_...   # app.duffel.com -> Settings -> Access tokens
  ```

  With a token present the server uses Duffel automatically; set
  `FLIGHT_PROVIDER=mock` to force the mock even with a token. Duffel test data is
  synthetic (real carrier names, but fabricated schedules and prices), and a test
  token can only search — it can never book or spend anything. Carbon is always
  estimated locally.

  Two read-only diagnostics (both search-only, never book):

  ```sh
  npx tsx scripts/duffel-probe.ts     # inspect the live API + rate limits
  npx tsx scripts/smoke-duffel.ts     # end-to-end DuffelProvider smoke (search -> enrich)
  ```

## Packages

| Package                | Role                                                              |
| ---------------------- | ----------------------------------------------------------------- |
| `packages/client`      | Vite + React chat UI: streams the agent's steps and renders cards |
| `packages/agent`       | The autonomous agent: LLM loop, buyer wallet, x402 client, SSE    |
| `packages/server`      | The x402-gated flight API (resource server) + flight generator    |
| `packages/shared`      | Shared zod schemas, money math, scoring — used by all of the above |
| `packages/facilitator` | Placeholder for a self-hosted facilitator (the demo uses a hosted one) |
