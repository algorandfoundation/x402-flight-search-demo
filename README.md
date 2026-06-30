# x402 Flight Search Scaffold

This repo is a thin scaffold for a paid flight search API using x402.

The intended flow is:

1. The client sends a plain-English flight request to `POST /api/search`.
2. `/api/search` is gated by x402.
3. If payment is missing, the server returns `402 Payment Required` with x402 requirements.
4. x402 verification is still a TODO.
5. Once verification is implemented, the paid retry will interpret the message, search flights, and return JSON.

```text
POST /api/search -> 402 payment required + x402 requirements
POST /api/search -> 200 query + results after payment (TODO)
```

## Work Areas

- `packages/server`: public merchant API.
- `packages/client`: frontend shell.
- `packages/facilitator`: placeholder facilitator service.
- `packages/shared`: shared TypeScript contracts.

The real LLM, facilitator verification, and x402 payment verification are intentionally left as TODOs.

## Local Commands

```sh
npm install
npm run dev
npm run typecheck
npm run build
```

`npm run dev` starts the client, server, and facilitator together.

## Flight data source (mock vs Duffel)

The server reads flights through a `FlightProvider` seam (`packages/server/src/providers`), so the
x402 payment flow is identical regardless of where offers come from:

- **Mock (default):** a deterministic local generator — zero setup, reproducible, fully offline. This
  is what runs with no configuration and what the offline test suite uses.
- **Duffel (live):** real offers from the [Duffel](https://duffel.com) API (test mode). Set a Duffel
  **test** token in `.env` to enable it:

  ```sh
  DUFFEL_TEST_TOKEN=duffel_test_...   # app.duffel.com -> Settings -> Access tokens
  ```

  With a token present the server uses Duffel automatically; set `FLIGHT_PROVIDER=mock` to force the
  mock even with a token. Duffel test data is synthetic (real carrier names, but fabricated
  schedules/prices). Carbon is always estimated locally. See `DUFFEL_INTEGRATION_PLAN.md` for design
  notes.

Diagnostics (both search-only, never book, spend nothing):

```sh
npx tsx scripts/duffel-probe.ts     # inspect the live API + rate limits
npx tsx scripts/smoke-duffel.ts     # end-to-end DuffelProvider smoke (search -> enrich)
```
