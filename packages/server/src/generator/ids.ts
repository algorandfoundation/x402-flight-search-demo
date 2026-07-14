/**
 * Offer id encoding / decoding.
 *
 * Format: `opt_<ORIGIN>-<DEST>-<YYYYMMDD>-<index>`
 * e.g. encodeOfferId("DEN", "BOS", "2026-07-12", 0) -> "opt_DEN-BOS-20260712-0"
 */

const OFFER_ID_RE = /^opt_([A-Z0-9]+)-([A-Z0-9]+)-(\d{8})-(\d+)$/;

/** Encode an offer id from origin/dest/date/index. Date is "YYYY-MM-DD". */
export function encodeOfferId(
  origin: string,
  dest: string,
  date: string,
  index: number
): string {
  const compactDate = date.replace(/-/g, '');
  return `opt_${origin}-${dest}-${compactDate}-${index}`;
}

/** Decode an offer id back to its parts. Throws on a malformed id. */
export function decodeOfferId(id: string): {
  origin: string;
  dest: string;
  date: string;
  index: number;
} {
  const m = OFFER_ID_RE.exec(id);
  if (!m) {
    throw new Error(`decodeOfferId: malformed offer id "${id}"`);
  }
  const [, origin, dest, compactDate, indexStr] = m;
  const date = `${compactDate.slice(0, 4)}-${compactDate.slice(4, 6)}-${compactDate.slice(6, 8)}`;
  return { origin, dest, date, index: Number(indexStr) };
}
