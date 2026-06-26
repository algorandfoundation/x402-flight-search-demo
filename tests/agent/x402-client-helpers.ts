/**
 * Offline test-support helpers for the x402 buyer-side flight tools.
 *
 * Everything here runs WITHOUT network or algod:
 *   - `makeMockClientSigner(address?)` returns a `ClientAvmSigner` whose
 *     `signTransactions` returns dummy bytes for the requested indexes (null
 *     otherwise). No real signing — the mock facilitator never verifies the
 *     signature cryptographically.
 *   - `makeOfflineAlgorandClient()` builds the v10-alpha algokit `AlgorandClient`
 *     that `@x402/avm` consumes and OVERRIDES `getSuggestedParams` directly on
 *     the instance to return hardcoded testnet params. Overriding the instance
 *     method (rather than relying on the suggested-params cache) makes it
 *     IMPOSSIBLE for payload creation to fall through to live testnet algod.
 *   - `startServer(facilitator?)` boots `createApp({ facilitatorClient })` on an
 *     ephemeral port and returns `{ baseUrl, close }`.
 *
 * Why the v10-alpha AlgorandClient and not a plain algosdk.Algodv2 stub: the
 * installed `ExactAvmScheme` (`@x402/avm@2.16.0`) calls `.newGroup()` (→ v10
 * `TransactionComposer`) and `.getSuggestedParams()` on the injected
 * `config.algorandClient`. `ClientAvmConfig` exposes only `algorandClient` /
 * `algodUrl` / `algodToken` — there is NO `algodClient`/`algodConfig` field that
 * would route a plain algosdk client into the composer. So the injected object
 * MUST be the v10-alpha `AlgorandClient` the library imports.
 */

import type { AddressInfo } from 'node:net';
import { AlgorandClient } from '@algorandfoundation/algokit-utils';
import { ALGORAND_TESTNET_GENESIS_HASH, type ClientAvmSigner } from '@x402/avm';
import type { FacilitatorClient } from '@x402/core/server';
import { createApp } from '@x402-flight-scaffold/server';
import { makeMockFacilitator } from '../server/x402-helpers.js';

/** A valid 58-char testnet address (the demo merchant address; reused for the buyer). */
export const MOCK_CLIENT_ADDRESS = 'ZMFK2OI7ZBD2U27ISERZC4S6LKM6WMFJPZQ4MYNJDZ2VNBNMBA67RA22AA';

/**
 * A `ClientAvmSigner` stub. `signTransactions(txns, indexesToSign)` returns
 * dummy 4-byte signatures for the requested indexes (or all indexes when none
 * are specified), and `null` for the rest — matching the interface contract.
 * The mock facilitator accepts these without cryptographic verification.
 */
export function makeMockClientSigner(address: string = MOCK_CLIENT_ADDRESS): ClientAvmSigner {
  return {
    address,
    async signTransactions(
      txns: Uint8Array[],
      indexesToSign?: number[]
    ): Promise<(Uint8Array | null)[]> {
      const wanted = indexesToSign ?? txns.map((_t, i) => i);
      const wantedSet = new Set(wanted);
      return txns.map((_t, i) => (wantedSet.has(i) ? new Uint8Array([1, 2, 3, 4]) : null));
    }
  };
}

/**
 * The v10-alpha `SuggestedParams` shape (NOT the algosdk shape): bigint
 * `fee`/`minFee`/`firstValid`/`lastValid`, `genesisId` (lowercase d) string,
 * `genesisHash` as `Uint8Array`, `flatFee`, `consensusVersion`. flatFee keeps
 * the fee deterministic; the genesis hash is the real testnet hash so the
 * scheme/network line up, but nothing is ever broadcast.
 */
function offlineSuggestedParams(): Awaited<ReturnType<AlgorandClient['getSuggestedParams']>> {
  return {
    fee: 1000n,
    minFee: 1000n,
    firstValid: 1n,
    lastValid: 1001n,
    genesisId: 'testnet-v1.0',
    genesisHash: base64ToBytes(ALGORAND_TESTNET_GENESIS_HASH),
    flatFee: true,
    consensusVersion: 'offline-test'
  };
}

/** Decode a base64 string to bytes without importing algosdk (Buffer is fine in Node). */
function base64ToBytes(b64: string): Uint8Array {
  return new Uint8Array(Buffer.from(b64, 'base64'));
}

/**
 * Build the v10-alpha `AlgorandClient` and override `getSuggestedParams` ON THE
 * INSTANCE so payload creation can NEVER reach live algod. `AlgorandClient.newGroup`
 * closes over `() => this.getSuggestedParams()`, so the override flows through to
 * the `TransactionComposer` build path used by `ExactAvmScheme`.
 */
export function makeOfflineAlgorandClient(): AlgorandClient {
  // `.testNet()` only sets up a network *config*; nothing is fetched until a
  // method touches algod. We replace the one method the scheme calls.
  const client = AlgorandClient.testNet();
  const params = offlineSuggestedParams();
  client.getSuggestedParams = async () => params;
  return client;
}

export interface RunningServer {
  baseUrl: string;
  close(): Promise<void>;
}

/**
 * Start the gated resource server on an ephemeral port (`listen(0)`), fully
 * offline via the mock facilitator. Returns the resolved base URL and a close
 * function.
 */
export async function startServer(facilitator?: FacilitatorClient): Promise<RunningServer> {
  const app = createApp({ facilitatorClient: facilitator ?? makeMockFacilitator() });
  const server = app.listen(0);
  await new Promise<void>((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  const addr = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  return {
    baseUrl,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err?: Error) => (err ? reject(err) : resolve()));
      })
  };
}
