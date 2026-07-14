import { describe, expect, it } from 'vitest';
import { encodeOfferId, decodeOfferId } from '@x402-flight-scaffold/generator';

describe('ids: encodeOfferId / decodeOfferId', () => {
  it('encodes to the canonical opt_ format', () => {
    expect(encodeOfferId('DEN', 'BOS', '2026-07-12', 2)).toMatch(
      /^opt_DEN-BOS-20260712-2$/
    );
  });

  it('round-trips encode -> decode', () => {
    const id = encodeOfferId('DEN', 'BOS', '2026-07-12', 2);
    expect(decodeOfferId(id)).toEqual({
      origin: 'DEN',
      dest: 'BOS',
      date: '2026-07-12',
      index: 2
    });
  });

  it('throws on a malformed id', () => {
    expect(() => decodeOfferId('garbage')).toThrow();
  });
});
