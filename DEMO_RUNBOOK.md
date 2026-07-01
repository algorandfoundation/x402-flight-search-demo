# x402 Demo — At-Podium Run-Book

Glanceable checklist for running the live demo. Teaching content is in
`DEMO_WALKTHROUGH.md`; this is just the operational bits.

## The single biggest risk (read first)

The default model, `gemini-2.5-flash-lite`, is the **cheapest but weakest** at
agentic tool-calling — it sometimes parrots its instructions, occasionally emits
no usable search call, and intermittently hits `429`. **The 429 fallback chain
recovers from rate limits, NOT from bad output.** Two defenses, both below:
(1) run the workshop on `gemini-3.1-flash-lite`; (2) keep **replay mode** one env
var away as an instant, identical-looking fallback.

## Pre-flight (do the day before, and again 10 min before)

- [ ] **Be on the right branch:** `git checkout feat/workshop-outline` (the
      `DEMO POINT` code comments live here, not on the clean tip).
- [ ] **Model choice (your call).** `.env` currently has
      `GEMINI_MODEL=gemini-2.5-flash-lite`. **Recommended for the workshop:** set
      `GEMINI_MODEL=gemini-3.1-flash-lite` — it ran the demo prompts cleanly 3/3
      where flash-lite is flaky. (Cost/reliability trade-off is yours; I left the
      file as-is.)
- [ ] **Top up the wallet.** Balance is ~$0.54 USDC — good for ~3–5 runs, and
      you'll burn several rehearsing. Get TestNet USDC from
      [faucet.circle.com](https://faucet.circle.com) (select **Algorand**, paste
      the buyer address; 20 USDC / 2 hr). Aim for a few dollars of headroom.
- [ ] **Confirm readiness:** `npx tsx scripts/check-readiness.ts` → all ✓
      (ALGO min-balance, USDC opt-in, USDC funded). This is the *last* thing to
      run before going on.
- [ ] **Capture backup screenshots** from **replay mode** (see Shot list). Do this
      in advance — it's your safety net.
- [ ] **Clear stray ports:**
      `lsof -nP -iTCP:8787 -iTCP:8788 -iTCP:5173 -sTCP:LISTEN -t | xargs kill`

## Start commands

| Mode | Command | What it does | Spend |
|------|---------|--------------|-------|
| **LIVE** (default) | `npm run dev` | UI drives the real agent → real Gemini + TestNet USDC | ~$0.05–0.21 / conversation |
| **REPLAY** (fallback) | `VITE_REPLAY=1 npm run dev` | UI replays the canned DEN→BOS stream (450 ms/step so the meter visibly fills) — **no agent, no model, no spend** | $0 |

Both serve the browser at **http://localhost:5173**. Replay mode needs no keys and
no wallet — it can't fail on stage.

**Verify LIVE is up** (in a second terminal):

```sh
curl -s localhost:8788/health                 # → {"ok":true,"model":"…"}
curl -s localhost:8788/agent/balance           # → live buyer USDC balance
curl -si -X POST localhost:8787/api/search \
  -H 'content-type: application/json' \
  -d '{"searchIntentId":"x","constraints":{"origin":"DEN","destination":"BOS","departureDate":"2026-07-12","tripType":"one-way","maxStops":1,"priorities":["price"]}}' \
  | grep -i 'HTTP/\|payment-required'           # → 402 + the PAYMENT-REQUIRED header
```

## Vetted prompts (in order)

Use the **suggested-prompt chips** on the landing screen where possible — all three
are tested routes. The demo beats:

1. **Hero run** — the first chip, *"One-way DEN→BOS on Jul 12, early morning,
   nonstop, low carbon."* DEN→BOS is the seeded route; this is the reliable path.
   Expect: 4 options, 2 nonstops enriched, recommends **JetBlue 11:16 nonstop**,
   spend **$0.05 / $0.10**.
2. **Re-rank for free** (the money beat) — after the hero settles, in the follow-up
   composer type: *"Actually, I care most about price now."* The agent re-ranks the
   **already-enriched** flights and gives a new recommendation with **no new
   payment** (watch the spend meter NOT move). Keep it on DEN→BOS — don't change
   the route here.
3. **Graceful decline** — *"What about Denver to Tokyo?"* → it politely says the
   route isn't supported and names supported cities. **$0 spent, no crash** — the
   route guard fires before any payment. A deliberate teaching beat, not a failure.

Stick to the three chip routes (DEN↔BOS, SFO→JFK, ORD→SEA) for anything live;
they're the vetted ones. Tokyo is the intended "unsupported" example.

## Shot list for slides

Capture everything from **replay mode** (`VITE_REPLAY=1`) — deterministic, free,
and re-runnable until each shot is perfect. `[T]` = transient (grab it in the
moment), `[S]` = static/terminal (grab any time).

| # | Shot | Mode | Timing |
|---|------|------|--------|
| 1 | `[S]` Landing screen ("I'll pay my own way") | replay | before submitting |
| 2 | `[T]` Streaming reasoning trace ("Searching DEN→BOS…") | replay | during step 1–2 (~450 ms each) |
| 3 | `[T]` Spend meter mid-fill (search tick in, enrich not yet) | replay | right after the 1st tool tick |
| 4 | `[S]` Final flight cards + recommendation (JetBlue 11:16, "Nonstop"/"Lowest CO₂") | replay | after `done` |
| 5 | `[S]` Spend meter final — $0.05 / $0.10, search + enrich rows | replay | after `done` |
| 6 | `[S]` Top-rail wallet balance | **live** | any (replay has no balance) |
| 7 | `[S]` The `402` — terminal `curl -i` or browser Network tab `PAYMENT-REQUIRED` header | live | any |
| 8 | `[S]` Network tab: retry request carrying the `PAYMENT-SIGNATURE` header | live | after a real run |
| 9 | `[S]` *(optional)* TestNet explorer showing the USDC transfer | live | [lora.algokit.io/testnet](https://lora.algokit.io/testnet) |

Tip for `[T]` shots: replay runs at 450 ms/step, so you have a beat — but if you
miss it, just re-run (it's free and identical every time).

## If it goes wrong on stage

| Symptom | Fix |
|---------|-----|
| Model emits garbage / "Found 0 options" / parrots instructions | Re-run once. If it repeats, **flip to replay** (restart with `VITE_REPLAY=1 npm run dev`) — identical-looking, deterministic. Or fall back to backup screenshots. |
| A pause mid-run (rate limit) | Expected — the fallback chain is switching models; narrate it ("it just hopped to a cheaper-available model"). |
| `payment_failed` in the trace | Wallet likely out of USDC or not opted in → `check-readiness.ts`. Flip to replay to continue. |
| Agent server won't boot | Missing `GOOGLE_GENERATIVE_AI_API_KEY` / `AVM_PRIVATE_KEY` in `.env`. Client + flight API still run; use replay. |
| Ports already in use | The `lsof … | xargs kill` line above. |

**Golden rule:** replay mode looks the same to the audience and cannot fail. If the
live path stumbles twice, switch to replay and keep the narrative moving.
