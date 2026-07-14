/**
 * T7 — precedence of the resource-server payTo resolver. Pure (env passed in),
 * so we test the MERCHANT_ADDRESS → AVM_ADDRESS → placeholder fallback chain
 * directly, without module resets.
 */

import { describe, expect, it } from 'vitest';
import { resolveMerchantAddress, PLACEHOLDER_ADDRESS } from '../../packages/server/src/config.js';

const MERCHANT = 'MERCHANT2OI7ZBD2U27ISERZC4S6LKM6WMFJPZQ4MYNJDZ2VNBNMBA67RA22A';
const BUYER = 'BUYERTENQL36EFG5CKDRR7UML7MJ22I3QV6LC7P2L3ECKOO6VYS3BEKJLSU';

describe('resolveMerchantAddress (payTo precedence)', () => {
  it('uses MERCHANT_ADDRESS when set (distinct merchant — real fund movement)', () => {
    expect(resolveMerchantAddress({ MERCHANT_ADDRESS: MERCHANT, AVM_ADDRESS: BUYER })).toBe(MERCHANT);
  });

  it('falls back to AVM_ADDRESS (self-pay) when MERCHANT_ADDRESS is unset', () => {
    expect(resolveMerchantAddress({ AVM_ADDRESS: BUYER })).toBe(BUYER);
  });

  it('treats an empty MERCHANT_ADDRESS as unset', () => {
    expect(resolveMerchantAddress({ MERCHANT_ADDRESS: '   ', AVM_ADDRESS: BUYER })).toBe(BUYER);
  });

  it('falls back to the hermetic placeholder when neither is set', () => {
    expect(resolveMerchantAddress({})).toBe(PLACEHOLDER_ADDRESS);
  });

  it('trims surrounding whitespace', () => {
    expect(resolveMerchantAddress({ MERCHANT_ADDRESS: `  ${MERCHANT}  ` })).toBe(MERCHANT);
  });
});
