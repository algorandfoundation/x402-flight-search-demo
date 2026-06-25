/**
 * USDC (6-decimal) money helpers. All math is done with BigInt micro-units to
 * avoid float rounding. Strings are the wire format used elsewhere in the demo.
 */

const MICRO_PER_USD = 1_000_000n;
const DECIMALS = 6;

/**
 * Parse a USD decimal string into micro-USD (6 decimals).
 *
 * Accepts an optional leading "$" and an optional fractional part with at most
 * 6 digits. Examples: "$0.002" -> 2000n, "0.04" -> 40000n, "1" -> 1000000n,
 * "0" -> 0n. Throws on negatives, >6 fractional digits, or otherwise malformed
 * input.
 */
export function usdToMicro(usd: string): bigint {
  if (typeof usd !== 'string') {
    throw new TypeError('usdToMicro: expected a string');
  }
  let s = usd.trim();
  if (s.startsWith('$')) {
    s = s.slice(1);
  }
  // Whole number or decimal with up to 6 fractional digits. No sign allowed.
  if (!/^\d+(\.\d{1,6})?$/.test(s)) {
    throw new RangeError(`usdToMicro: invalid USD amount "${usd}"`);
  }
  const [whole, frac = ''] = s.split('.');
  const fracPadded = frac.padEnd(DECIMALS, '0');
  return BigInt(whole) * MICRO_PER_USD + BigInt(fracPadded);
}

/**
 * Format micro-USD as a plain decimal string with trailing zeros trimmed and no
 * "$". Examples: 10000n -> "0.01", 2000n -> "0.002", 0n -> "0",
 * 1000000n -> "1".
 */
export function microToUsd(micro: bigint): string {
  if (typeof micro !== 'bigint') {
    throw new TypeError('microToUsd: expected a bigint');
  }
  if (micro < 0n) {
    throw new RangeError('microToUsd: negative amounts are not supported');
  }
  const whole = micro / MICRO_PER_USD;
  const frac = micro % MICRO_PER_USD;
  if (frac === 0n) {
    return whole.toString();
  }
  const fracStr = frac.toString().padStart(DECIMALS, '0').replace(/0+$/, '');
  return `${whole.toString()}.${fracStr}`;
}

/** Like {@link microToUsd} but prefixed with "$". */
export function formatUsd(micro: bigint): string {
  return `$${microToUsd(micro)}`;
}
