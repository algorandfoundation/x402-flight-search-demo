/**
 * The paid flight tools + hard budget gate — this is the x402 CLIENT.
 *
 * An in-process module that wraps an `x402Client` (the buyer wallet) and calls
 * the x402-gated resource server, enforcing a HARD budget cap and an optional
 * per-call max price. Every tool returns a discriminated `ToolResult` union and
 * NEVER throws.
 *
 * This module is SIDE-EFFECT-FREE on import: no dotenv, no console, no I/O. The
 * signer + budget cap are injected by the caller (the live entrypoint builds the
 * real signer behind the package's main-guard).
 *
 * x402 client mechanics (confirmed against the installed @x402/* types):
 *   - `x402Client` has NO `.fetch`; you MUST wrap it:
 *       const fetchWithPay = wrapFetchWithPayment(fetch, client)
 *   - The cap is enforced in `onBeforePaymentCreation`, reading the atomic-unit
 *     STRING `ctx.selectedRequirements.amount` (NOT the v1-only
 *     `maxAmountRequired`). Returning `{ abort: true, reason }` caps the spend.
 *   - SETTLED spend is recorded in `onPaymentResponse` gated on
 *     `ctx.settleResponse?.success === true` (NOT `onAfterPaymentCreation`,
 *     which fires before the request is even sent).
 *   - Degradation has TWO regimes:
 *       1. Creation-phase failures (cap abort, empty policy result, signer
 *          throw) THROW the same plain Error (@x402/fetch re-wraps it). We do
 *          NOT discriminate by message — instead a closure flag set right
 *          before the cap abort tells budget_reached from payment_failed.
 *       2. Settlement-phase failures (verify-failed / settle-failed / transport
 *          / non-2xx) do NOT throw — `wrapFetchWithPayment` RETURNS the
 *          Response. We must also inspect `res.ok`.
 */

import { wrapFetchWithPayment, x402Client } from '@x402/fetch';
import { ExactAvmScheme } from '@x402/avm/exact/client';
import { ALGORAND_TESTNET_CAIP2, type ClientAvmSigner } from '@x402/avm';
import {
  resolveAirport,
  supportedAirportsList,
  type SearchConstraints
} from '@x402-flight-scaffold/shared';

/**
 * The offline params source consumed by `ExactAvmScheme`. It is the algokit
 * `AlgorandClient` (v10) that `@x402/avm` imports — its `.newGroup()` and
 * `.getSuggestedParams()` are called during payload creation. We deliberately
 * keep the type structural (a `getSuggestedParams`/`newGroup` bearing object)
 * so the library factory does NOT have to import `@algorandfoundation/algokit-utils`
 * into `src/` (it is a transitive of `@x402/avm`, declared as a devDependency of
 * this package only for the test helper). The caller injects a concrete
 * instance; the type below is derived from the scheme constructor so it stays
 * in lockstep with the installed library.
 */
type AlgorandClientLike = NonNullable<
  NonNullable<ConstructorParameters<typeof ExactAvmScheme>[1]>['algorandClient']
>;

export interface FlightToolsOptions {
  /** Base URL of the gated resource server, e.g. `http://127.0.0.1:NNNNN`. */
  baseUrl: string;
  /** Buyer-wallet signer (real or stub). */
  signer: ClientAvmSigner;
  /** HARD budget cap in atomic micro-USDC. Spending is allowed exactly up to (==) the cap. */
  budgetCapMicroUsdc: bigint;
  /** Optional per-call max price in atomic micro-USDC. Requirements priced above this are filtered out (→ creation throws → payment_failed). */
  perCallMaxMicroUsdc?: bigint;
  /**
   * Offline params source for `ExactAvmScheme` (the algokit v10 AlgorandClient,
   * typically with `getSuggestedParams` overridden to stay offline). Optional:
   * when omitted the scheme falls back to a real network client (live algod) —
   * tests MUST inject a stub.
   */
  algorandClient?: AlgorandClientLike;
  /** Override fetch (tests). Defaults to global fetch. */
  fetchImpl?: typeof fetch;
}

/**
 * Discriminated, never-throwing result of a tool call.
 *  - ok:             server returned 2xx; `data` is the parsed JSON body and
 *                    `paidMicroUsdc` is the settled spend attributable to this
 *                    call, as an ATOMIC micro-USDC decimal STRING. It is a string
 *                    (not a bigint) because the AI SDK feeds this whole result
 *                    back into the next model request as JSON, and bigints are not
 *                    JSON-serializable — a bigint here throws "Do not know how to
 *                    serialize a BigInt" at runtime against a real provider.
 *  - budget_reached: the cap gate aborted payment creation.
 *  - payment_failed: any other failure (verify/settle/transport/non-2xx,
 *                    per-call max filter, signer error, bad input).
 */
export type ToolResult =
  | { status: 'ok'; data: unknown; paidMicroUsdc: string }
  | { status: 'budget_reached'; reason: string }
  | { status: 'payment_failed'; reason: string };

export interface FlightTools {
  searchFlights(constraints: SearchConstraints): Promise<ToolResult>;
  /** Enrich 1..4 offers. `constraints` (the user's search constraints) is
   *  forwarded so the server ranks the enriched set by the user's priorities. */
  enrichOffers(offerIds: string[], constraints?: SearchConstraints): Promise<ToolResult>;
  getSpentMicroUsdc(): bigint;
  /** Raise/lower the hard cap (multi-turn per-turn top-up). Spend is unaffected. */
  setCapMicroUsdc(cap: bigint): void;
}

/**
 * Build the paid flight tools around an injected buyer wallet + budget cap.
 *
 * Wiring:
 *   - cap gate: `onBeforePaymentCreation` aborts when
 *       `spent + BigInt(selectedRequirements.amount) > cap`
 *     (strict `>`, so spending EXACTLY to the cap is allowed). A closure flag
 *     `abortedForBudget` is set right before the abort so the catch can
 *     discriminate budget_reached vs payment_failed.
 *   - per-call max (optional): `registerPolicy` filters out requirements whose
 *     `amount` exceeds `perCallMaxMicroUsdc`. An empty result makes payload
 *     creation throw → caught as payment_failed.
 *   - settled-spend accumulator: `onPaymentResponse` adds
 *       `BigInt(ctx.requirements.amount)`
 *     only when `ctx.settleResponse?.success === true`.
 */
export function createFlightTools(opts: FlightToolsOptions): FlightTools {
  const {
    baseUrl,
    signer,
    budgetCapMicroUsdc,
    perCallMaxMicroUsdc,
    algorandClient,
    fetchImpl
  } = opts;

  let spent = 0n;
  // MUTABLE cap (see setCapMicroUsdc). Multi-turn sessions raise it each turn to
  // `cumulativeSpent + baseCap` so every turn gets the same fresh headroom; the
  // single-shot path never touches it, so it stays at the initial value.
  let cap = budgetCapMicroUsdc;
  // Per-call flag, reset at the top of each tool call. Set true immediately
  // before the cap gate aborts so the catch can tell budget_reached apart from
  // any other creation-phase throw (signer error, empty policy, etc.).
  let abortedForBudget = false;

  const scheme = new ExactAvmScheme(
    signer,
    algorandClient ? { algorandClient } : undefined
  );

  const client = new x402Client().register(ALGORAND_TESTNET_CAIP2, scheme);

  // ═══ DEMO POINT 3 — the hard budget cap (see DEMO_WALKTHROUGH.md §3) ═══
  // The model is TOLD the budget in its prompt, but the prompt is advisory. THIS
  // is the real ceiling: enforced in code before any payment is created, so a
  // hallucinating or adversarial model literally cannot overspend.
  //
  // HARD cap gate. selectedRequirements.amount is an atomic-unit STRING.
  client.onBeforePaymentCreation(async (ctx) => {
    const price = BigInt(ctx.selectedRequirements.amount);
    if (spent + price > cap) {
      abortedForBudget = true;
      const reason =
        `budget cap reached: spending ${price.toString()} would exceed cap ` +
        `${cap.toString()} (already spent ${spent.toString()})`;
      return { abort: true, reason };
    }
    return;
  });

  // Optional per-call max-price guard. Filtering to [] makes creation throw.
  if (perCallMaxMicroUsdc !== undefined) {
    client.registerPolicy((_version, reqs) =>
      reqs.filter((r) => BigInt(r.amount) <= perCallMaxMicroUsdc)
    );
  }

  // Settled-spend accumulator. Only count spend the facilitator confirms.
  client.onPaymentResponse(async (ctx) => {
    if (ctx.settleResponse?.success === true) {
      spent += BigInt(ctx.requirements.amount);
    }
    return;
  });

  // ═══ DEMO POINT 2 — the client pays and retries (see DEMO_WALKTHROUGH.md §3) ═══
  // This one wrapper IS the x402 client dance: it calls the API like a normal
  // fetch; on a 402 it reads the requirements, signs an Algorand payment, and
  // retries the SAME request with the signed payload in the PAYMENT-SIGNATURE
  // header — then returns the 200. No OAuth, no API key, no token refresh.
  const baseFetch = fetchImpl ?? fetch;
  const fetchWithPay = wrapFetchWithPayment(baseFetch, client);

  /**
   * Drive one paid POST and fold both degradation regimes into a ToolResult.
   * `spentBefore` lets us attribute the per-call settled delta to `paidMicroUsdc`.
   */
  async function paidPost(url: string, body: unknown): Promise<ToolResult> {
    abortedForBudget = false;
    const spentBefore = spent;
    let res: Response;
    try {
      res = await fetchWithPay(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body)
      });
    } catch (err) {
      // Regime 1: creation-phase failure threw. Discriminate via the flag, not
      // the message.
      const reason = err instanceof Error ? err.message : String(err);
      return abortedForBudget
        ? { status: 'budget_reached', reason }
        : { status: 'payment_failed', reason };
    }

    // Regime 2: settlement-phase / transport / non-2xx do NOT throw — inspect
    // the returned Response.
    if (!res.ok) {
      let detail = '';
      try {
        detail = await res.text();
      } catch {
        detail = '<unreadable body>';
      }
      return {
        status: 'payment_failed',
        reason: `request failed with HTTP ${res.status}${detail ? `: ${detail}` : ''}`
      };
    }

    let data: unknown;
    try {
      data = await res.json();
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      return { status: 'payment_failed', reason: `failed to parse response JSON: ${reason}` };
    }

    // STRING (not bigint): this result is JSON-serialized back into the model request.
    return { status: 'ok', data, paidMicroUsdc: (spent - spentBefore).toString() };
  }

  return {
    async searchFlights(constraints: SearchConstraints): Promise<ToolResult> {
      // The server's SearchToolInput requires a searchIntentId + constraints.
      const searchIntentId = `intent_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;

      // Pre-payment route guard: resolve each code to a canonical supported
      // airport (accepting metro aliases like TOR→YYZ). An unsupported code would
      // make the server's great-circle lookup fail, so short-circuit here — NO
      // payment, NO network — with a TERMINAL ok result (empty flights + an
      // `unsupported` marker) the model relays WITHOUT retrying.
      const origin = resolveAirport(constraints.origin);
      const destination = resolveAirport(constraints.destination);
      if (!origin || !destination) {
        const unsupported: string[] = [];
        if (!origin) unsupported.push(constraints.origin);
        if (!destination) unsupported.push(constraints.destination);
        return {
          status: 'ok',
          paidMicroUsdc: '0',
          data: {
            searchIntentId,
            constraints,
            flights: [],
            unsupported: {
              codes: unsupported,
              supported: supportedAirportsList(),
              message:
                `Route not supported: ${unsupported.join(', ')}. ` +
                `Supported airports: ${supportedAirportsList()}.`
            }
          }
        };
      }

      // Send the CANONICAL codes (TOR→YYZ) so the server + offer ids are consistent.
      const normalized = { ...constraints, origin, destination };
      return paidPost(`${baseUrl}/api/search`, { searchIntentId, constraints: normalized });
    },

    async enrichOffers(
      offerIds: string[],
      constraints?: SearchConstraints
    ): Promise<ToolResult> {
      // Hard cap: 1..4 offers per call. Reject out-of-range BEFORE any request.
      if (offerIds.length < 1 || offerIds.length > 4) {
        return {
          status: 'payment_failed',
          reason: `enrich batch size must be 1..4 (got ${offerIds.length})`
        };
      }
      const searchIntentId = `intent_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
      // Forward the user's constraints so the server ranks by their priorities.
      return paidPost(`${baseUrl}/api/enrich/${offerIds.length}`, {
        searchIntentId,
        offerIds,
        ...(constraints ? { constraints } : {})
      });
    },

    getSpentMicroUsdc(): bigint {
      return spent;
    },

    setCapMicroUsdc(next: bigint): void {
      cap = next;
    }
  };
}
