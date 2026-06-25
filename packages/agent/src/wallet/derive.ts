import algosdk from 'algosdk';

/** An Algorand Ed25519 secret key (as produced by algosdk) is 64 bytes. */
const SECRET_KEY_BYTES = 64;

/**
 * Decode a base64-encoded Algorand secret key into the raw 64-byte Uint8Array.
 *
 * algosdk's `generateAccount().sk` is a 64-byte key (32-byte seed/private +
 * 32-byte public). Throws a clear error if the decoded length is wrong, so a
 * truncated/garbled `AVM_PRIVATE_KEY` fails loudly instead of producing a bogus
 * address.
 */
export function secretKeyFromBase64(base64Key: string): Uint8Array {
  if (typeof base64Key !== 'string' || base64Key.length === 0) {
    throw new Error('secretKeyFromBase64: expected a non-empty base64 string');
  }
  const sk = new Uint8Array(Buffer.from(base64Key, 'base64'));
  if (sk.length !== SECRET_KEY_BYTES) {
    throw new Error(
      `secretKeyFromBase64: expected a ${SECRET_KEY_BYTES}-byte key, got ${sk.length} bytes ` +
        `(is AVM_PRIVATE_KEY a base64-encoded algosdk secret key?)`
    );
  }
  return sk;
}

/**
 * Derive the Algorand address (string) from a base64-encoded 64-byte secret key.
 *
 * The public key is the last 32 bytes of the secret key; the address is its
 * base32 checksum encoding. Pure + offline — no network, no I/O.
 */
export function deriveAddress(base64Key: string): string {
  const sk = secretKeyFromBase64(base64Key);
  return algosdk.encodeAddress(sk.slice(32));
}
