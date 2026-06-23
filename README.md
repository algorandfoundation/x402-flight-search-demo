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

The real LLM, real flight provider, facilitator verification, and x402 payment verification are intentionally left as TODOs.

## Local Commands

```sh
npm install
npm run dev
npm run typecheck
npm run build
```

`npm run dev` starts the client, server, and facilitator together.
