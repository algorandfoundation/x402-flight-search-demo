/**
 * USDC (6-decimal) money helpers. All math is done with BigInt micro-units to
 * avoid float rounding. Strings are the wire format used elsewhere in the demo.
 *
 * ┌─ TWO DELIBERATELY DIFFERENT OUTPUT FORMATS (don't "unify" them) ─────────────┐
 * │                                                                              │
 * │  microToUsd / formatUsd  →  TRIMMED, variable precision ("$0.1", "$0.002").  │
 * │      Used for the x402 USDC ALLOWANCE + per-call payment amounts. These are  │
 * │      real on-chain micro-USDC values and go as low as sub-cent (a single     │
 * │      enrich offer is $0.002), so trailing-zero trimming keeps tiny amounts    │
 * │      readable and exact. This is why the cap renders "$0.1", not "$0.10".     │
 * │                                                                              │
 * │  microToFixed           →  FIXED 2 decimals ("$283.40", "$75.00").           │
 * │      Used ONLY for human-facing flight FARES, which should look like prices   │
 * │      a traveller expects. Never used for the x402 payment/allowance numbers.  │
 * │                                                                              │
 * │  A reviewer will notice "$0.1" (allowance) sits next to "$283.40" (fare) and  │
 * │  want to make formatUsd 2dp — DON'T: that would turn the $0.002 enrich amount │
 * │  into "$0.00" and erase the per-call cost the demo exists to show.            │
 * └──────────────────────────────────────────────────────────────────────────────┘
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

/**
 * Format micro-USD as a fixed-decimal string (no "$"), default 2 places — for
 * realistic flight FARES (e.g. 283_400_000n -> "283.40", 75_000_000n -> "75.00").
 * Rounds half-up at the requested precision. The result still round-trips through
 * {@link usdToMicro} (≤6 fractional digits).
 */
export function microToFixed(micro: bigint, decimals = 2): string {
  if (typeof micro !== 'bigint') {
    throw new TypeError('microToFixed: expected a bigint');
  }
  if (micro < 0n) {
    throw new RangeError('microToFixed: negative amounts are not supported');
  }
  if (decimals < 0 || decimals > DECIMALS) {
    throw new RangeError(`microToFixed: decimals must be 0..${DECIMALS}`);
  }
  // Round to the requested precision in micro-units (round half-up).
  const unit = 10n ** BigInt(DECIMALS - decimals);
  const rounded = ((micro + unit / 2n) / unit) * unit;
  const whole = rounded / MICRO_PER_USD;
  const frac = rounded % MICRO_PER_USD;
  if (decimals === 0) {
    return whole.toString();
  }
  const fracStr = frac.toString().padStart(DECIMALS, '0').slice(0, decimals);
  return `${whole.toString()}.${fracStr}`;
}
