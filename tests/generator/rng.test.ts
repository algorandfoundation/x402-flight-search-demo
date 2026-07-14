import { describe, expect, it } from 'vitest';
import { seededRng, hashSeed } from '@x402-flight-scaffold/generator';

function firstN(rng: () => number, n: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < n; i++) out.push(rng());
  return out;
}

describe('rng: seededRng / hashSeed', () => {
  it('is deterministic: two fresh generators from the same seed produce the same first-5', () => {
    const a = seededRng(hashSeed('a'));
    const b = seededRng(hashSeed('a'));
    expect(firstN(a, 5)).toEqual(firstN(b, 5));
  });

  it('produces different sequences for different seeds', () => {
    const a = seededRng(hashSeed('a'));
    const b = seededRng(hashSeed('b'));
    expect(firstN(a, 5)).not.toEqual(firstN(b, 5));
  });

  it('emits all outputs in [0, 1)', () => {
    const rng = seededRng(hashSeed('a'));
    for (const v of firstN(rng, 100)) {
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
  });
});
