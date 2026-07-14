/**
 * Offline test-support helpers for the x402-gated resource server.
 *
 * Everything here runs WITHOUT network or algod:
 *   - `makeMockFacilitator()` returns a FacilitatorClient-shaped stub whose
 *     `getSupported()` advertises the testnet `exact` scheme (with the feePayer
 *     in `extra`), and whose `verify`/`settle` resolve success. Injecting it
 *     into `createApp({ facilitatorClient })` lets the suite run fully offline.
 *   - `buildPaymentHeader(opts)` builds + signs a REAL Algorand ASA-transfer
 *     with a throwaway account using HARDCODED offline suggestedParams, then
 *     wraps it in the x402 v2 `PAYMENT-SIGNATURE` envelope. The `accepted`
 *     requirements are built with the SAME ExactAvmScheme primitives the server
 *     uses, so they match the server-built requirements by construction.
 *   - `ROUTE_PRICES_USD` maps each gated route to its USD price (dollars) so
 *     callers build the matching `accepted`.
 */

import algosdk from 'algosdk';
import { ExactAvmScheme } from '@x402/avm/exact/server';
import {
  ALGORAND_TESTNET_CAIP2,
  ALGORAND_TESTNET_GENESIS_HASH,
  USDC_TESTNET_ASA_ID
} from '@x402/avm';
import type { FacilitatorClient } from '@x402/core/server';
import type { Network } from '@x402/core/types';

export const X402_VERSION = 2;

/** Facilitator testnet fee payer; must match the server config + mock kind. */
export const FEE_PAYER_ADDRESS = 'ZMFK2OI7ZBD2U27ISERZC4S6LKM6WMFJPZQ4MYNJDZ2VNBNMBA67RA22AA';

/** Merchant receive address; must match the server config `avmAddress`. */
export const PAY_TO_ADDRESS = 'ZMFK2OI7ZBD2U27ISERZC4S6LKM6WMFJPZQ4MYNJDZ2VNBNMBA67RA22AA';

export const NETWORK: Network = ALGORAND_TESTNET_CAIP2;

/**
 * USD price (in dollars) for each gated route. search is flat; enrich/N is
 * N x the $0.02 unit. Keep in sync with `config.searchPriceUsd` /
 * `config.enrichUnitPriceUsd`.
 */
export const ROUTE_PRICES_USD: Record<string, number> = {
  '/api/search': 0.01,
  '/api/enrich/1': 0.02,
  '/api/enrich/2': 0.04,
  '/api/enrich/3': 0.06,
  '/api/enrich/4': 0.08
};

function usd(amount: number): string {
  return `$${amount.toFixed(2)}`;
}

/**
 * A FacilitatorClient stub that keeps the suite offline.
 * `getSupported()` advertises the testnet `exact` scheme with `extra.feePayer`
 * (required, else the server's buildPaymentRequirements throws). `verify`
 * always validates; `settle` returns a fabricated transaction id.
 */
export function makeMockFacilitator(): FacilitatorClient {
  return {
    async getSupported() {
      return {
        kinds: [
          {
            x402Version: X402_VERSION,
            scheme: 'exact',
            network: NETWORK,
            extra: { feePayer: FEE_PAYER_ADDRESS }
          }
        ],
        extensions: [],
        signers: {}
      };
    },
    async verify() {
      return { isValid: true };
    },
    async settle() {
      return {
        success: true,
        transaction: 'MOCK_SETTLED_TXID',
        network: NETWORK
      };
    }
  };
}

/**
 * Build the `accepted` PaymentRequirements for a route exactly as the server
 * does: parse the price with ExactAvmScheme, assemble the base requirements,
 * then run `enhancePaymentRequirements` with the same supportedKind the mock
 * facilitator advertises. The result deep-equals the server's built
 * requirements (core fields) and is a valid superset on `extra`.
 */
async function buildAcceptedForRoute(routePath: string) {
  const priceUsd = ROUTE_PRICES_USD[routePath];
  if (priceUsd == null) {
    throw new Error(`No price configured for route ${routePath}`);
  }
  const scheme = new ExactAvmScheme();
  const parsed = await scheme.parsePrice(usd(priceUsd), NETWORK);
  const base = {
    scheme: 'exact',
    network: NETWORK,
    amount: parsed.amount,
    asset: parsed.asset,
    payTo: PAY_TO_ADDRESS,
    maxTimeoutSeconds: 300,
    extra: {
      ...parsed.extra,
      feePayer: FEE_PAYER_ADDRESS,
      asset: USDC_TESTNET_ASA_ID,
      decimals: 6
    }
  };
  return scheme.enhancePaymentRequirements(
    base,
    { x402Version: X402_VERSION, scheme: 'exact', network: NETWORK, extra: { feePayer: FEE_PAYER_ADDRESS } },
    []
  );
}

/**
 * Hardcoded offline suggestedParams for testnet (no algod). flatFee keeps the
 * fee deterministic; genesisHash is the real testnet hash so the scheme/network
 * line up, but nothing is ever broadcast.
 */
function offlineSuggestedParams(): algosdk.SuggestedParams {
  return {
    fee: 1000,
    minFee: 1000,
    firstValid: 1,
    lastValid: 1001,
    genesisID: 'testnet-v1.0',
    genesisHash: algosdk.base64ToBytes(ALGORAND_TESTNET_GENESIS_HASH),
    flatFee: true
  };
}

export interface BuildPaymentHeaderOptions {
  /** Gated route path (key of ROUTE_PRICES_USD), e.g. '/api/enrich/2'. */
  route: string;
  /**
   * Distinguishing value folded into the axfer `note` so distinct calls yield
   * distinct txids. Reuse the SAME returned header string verbatim to test
   * replay (do not pass a fresh `unique` for that). Defaults to a random value.
   */
  unique?: string;
}

/**
 * Build a valid base64(JSON) `PAYMENT-SIGNATURE` header string for a route.
 * Signs a real ASA transfer with a throwaway account and wraps it in the x402
 * v2 envelope `{ x402Version, accepted, payload:{ paymentGroup:[<b64 signed
 * axfer>], paymentIndex:0 } }`.
 */
export async function buildPaymentHeader(opts: BuildPaymentHeaderOptions): Promise<string> {
  const { route } = opts;
  const unique = opts.unique ?? `${Date.now()}-${Math.random()}`;

  const accepted = await buildAcceptedForRoute(route);

  const account = algosdk.generateAccount();
  const note = new TextEncoder().encode(`x402-test:${unique}`);
  const txn = algosdk.makeAssetTransferTxnWithSuggestedParamsFromObject({
    sender: account.addr,
    receiver: PAY_TO_ADDRESS,
    amount: BigInt(accepted.amount),
    assetIndex: Number(accepted.asset),
    suggestedParams: offlineSuggestedParams(),
    note
  });
  const signed = txn.signTxn(account.sk);
  const signedB64 = Buffer.from(signed).toString('base64');

  const envelope = {
    x402Version: X402_VERSION,
    accepted,
    payload: {
      paymentGroup: [signedB64],
      paymentIndex: 0
    }
  };

  return Buffer.from(JSON.stringify(envelope), 'utf8').toString('base64');
}
