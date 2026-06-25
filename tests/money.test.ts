import { describe, expect, it } from 'vitest';
import { usdToMicro, microToUsd, formatUsd } from '@x402-flight-scaffold/shared';

describe('money: usdToMicro', () => {
  it('parses $-prefixed dollar strings to micro-USDC BigInt', () => {
    expect(usdToMicro('$0.002')).toBe(2000n);
    expect(usdToMicro('$0.01')).toBe(10000n);
  });

  it('parses bare dollar strings (no $)', () => {
    expect(usdToMicro('0.04')).toBe(40000n);
  });

  it('throws on garbage input', () => {
    expect(() => usdToMicro('abc')).toThrow();
  });
});

describe('money: microToUsd', () => {
  it('renders micro-USDC BigInt to a trimmed decimal string', () => {
    expect(microToUsd(2000n)).toBe('0.002');
    expect(microToUsd(10000n)).toBe('0.01');
  });

  it('renders zero as "0"', () => {
    expect(microToUsd(0n)).toBe('0');
  });
});

describe('money: formatUsd', () => {
  it('renders micro-USDC BigInt to a $-prefixed string', () => {
    expect(formatUsd(10000n)).toBe('$0.01');
  });
});

describe('money: round-trip', () => {
  it('usdToMicro(microToUsd(x)) === x for several values', () => {
    const values = [2000n, 10000n, 40000n, 1n, 123456n, 1000000n];
    for (const x of values) {
      expect(usdToMicro(microToUsd(x))).toBe(x);
    }
  });
});
