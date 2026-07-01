/**
 * BUILD-YOUR-OWN FACILITATOR (intentional placeholder).
 *
 * A facilitator is the x402 role that VERIFIES a client's signed payment and
 * SETTLES it on-chain, so the resource server never touches a blockchain SDK.
 * This demo does NOT run its own — it points at a hosted facilitator via
 * `FACILITATOR_URL` (see `.env.example` and `packages/server/src/app.ts`), which
 * is why the whole payment flow already works end-to-end without this package.
 *
 * This file is the starting point if you want to run your own instead. The two
 * endpoints below return `501 Not Implemented` on purpose. To make them real:
 *
 *   1. Implement `/verify` and `/settle` with `@x402/avm/exact/facilitator`
 *      (`new ExactAvmScheme(facilitatorSigner)`) — the facilitator co-signs the
 *      fee-payer transaction and submits the group to Algorand.
 *   2. Give this server a funded fee-payer wallet (it pays the network fee on
 *      the buyer's behalf — that is x402's "fee abstraction").
 *   3. Point the resource server at it: set `FACILITATOR_URL` to this server's
 *      address (and pick a free port below — the default collides with the
 *      agent server, which is fine only because this stub isn't normally run).
 *
 * See the `algorand-x402-typescript` skill for a complete facilitator example.
 */
import 'dotenv/config';
import express from 'express';

const app = express();
const port = Number(process.env.FACILITATOR_PORT ?? 8788);

app.use(express.json());

app.get('/health', (_req, res) => {
  res.json({ ok: true, service: 'x402-facilitator-scaffold' });
});

app.post('/verify', (_req, res) => {
  // Placeholder — implement payment verification here (see the file header).
  res.status(501).json({ error: 'facilitator verification not implemented' });
});

app.post('/settle', (_req, res) => {
  // Placeholder — implement on-chain settlement here (see the file header).
  res.status(501).json({ error: 'facilitator settlement not implemented' });
});

app.listen(port, () => {
  console.log(`Facilitator scaffold listening on http://localhost:${port}`);
});
