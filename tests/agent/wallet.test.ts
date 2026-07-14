import { describe, expect, it } from 'vitest';
import algosdk from 'algosdk';
import {
  deriveAddress,
  evaluateReadiness,
  MIN_BALANCE_MICRO_ALGO,
  type ReadinessInput
} from '@x402-flight-scaffold/agent';

describe('wallet: deriveAddress', () => {
  it('round-trips: base64(sk) -> deriveAddress equals the account address', () => {
    const account = algosdk.generateAccount();
    const base64Key = Buffer.from(account.sk).toString('base64');
    // account.addr is an Address object in algosdk v3; deriveAddress returns a string.
    expect(deriveAddress(base64Key)).toBe(account.addr.toString());
  });

  it('is stable across many random accounts', () => {
    for (let i = 0; i < 5; i++) {
      const account = algosdk.generateAccount();
      const base64Key = Buffer.from(account.sk).toString('base64');
      expect(deriveAddress(base64Key)).toBe(account.addr.toString());
    }
  });

  it('throws on a wrong-length key (32 bytes instead of 64)', () => {
    const short = Buffer.from(new Uint8Array(32)).toString('base64');
    expect(() => deriveAddress(short)).toThrow(/64-byte key, got 32 bytes/);
  });

  it('throws on an empty key', () => {
    expect(() => deriveAddress('')).toThrow(/non-empty base64 string/);
  });
});

describe('wallet: evaluateReadiness', () => {
  // A baseline that is fully ready; individual cases override one field.
  const ready: ReadinessInput = {
    algoMicroAlgo: 300_000,
    usdcOptedIn: true,
    usdcMicroUsdc: 100_000,
    usdcThresholdMicroUsdc: 100_000
  };

  it('fully-ready case: all three checks ok, ready=true', () => {
    const report = evaluateReadiness(ready);
    expect(report.ready).toBe(true);
    expect(report.checks.map((c) => c.ok)).toEqual([true, true, true]);
    expect(report.summary).toContain('READY');
    // Fee-abstraction note is always present.
    expect(report.summary).toContain('NO ALGO for fees');
  });

  describe('ALGO min-balance boundary (default 200_000)', () => {
    const cases: Array<{ algo: number; ok: boolean; label: string }> = [
      { algo: 199_999, ok: false, label: 'below' },
      { algo: 200_000, ok: true, label: 'at' },
      { algo: 300_000, ok: true, label: 'above' }
    ];
    for (const { algo, ok, label } of cases) {
      it(`${label} min balance (${algo}) -> algoCheck.ok=${ok}`, () => {
        const report = evaluateReadiness({ ...ready, algoMicroAlgo: algo });
        const algoCheck = report.checks[0];
        expect(algoCheck.name).toBe('ALGO minimum balance');
        expect(algoCheck.ok).toBe(ok);
        expect(report.ready).toBe(ok);
        if (!ok) {
          expect(algoCheck.detail).toContain('short by');
          expect(algoCheck.detail).toContain('requires');
        }
      });
    }

    it('uses MIN_BALANCE_MICRO_ALGO = 200_000 as the constant', () => {
      expect(MIN_BALANCE_MICRO_ALGO).toBe(200_000);
    });
  });

  describe('USDC opt-in', () => {
    it('not opted-in -> optInCheck fails and ready=false', () => {
      const report = evaluateReadiness({ ...ready, usdcOptedIn: false });
      const optInCheck = report.checks[1];
      expect(optInCheck.name).toBe('USDC opt-in');
      expect(optInCheck.ok).toBe(false);
      expect(optInCheck.detail).toContain('not opted in');
      expect(report.ready).toBe(false);
    });

    it('opted-in -> optInCheck passes', () => {
      const report = evaluateReadiness({ ...ready, usdcOptedIn: true });
      expect(report.checks[1].ok).toBe(true);
    });
  });

  describe('USDC balance threshold boundary', () => {
    const threshold = 100_000;
    const cases: Array<{ usdc: number; ok: boolean; label: string }> = [
      { usdc: 99_999, ok: false, label: 'below' },
      { usdc: 100_000, ok: true, label: 'at' },
      { usdc: 150_000, ok: true, label: 'above' }
    ];
    for (const { usdc, ok, label } of cases) {
      it(`${label} threshold (${usdc}) -> usdcCheck.ok=${ok}`, () => {
        const report = evaluateReadiness({
          ...ready,
          usdcMicroUsdc: usdc,
          usdcThresholdMicroUsdc: threshold
        });
        const usdcCheck = report.checks[2];
        expect(usdcCheck.name).toBe('USDC balance');
        expect(usdcCheck.ok).toBe(ok);
        expect(report.ready).toBe(ok);
        if (!ok) {
          expect(usdcCheck.detail).toContain('short by');
          expect(usdcCheck.detail).toContain('requires');
        }
      });
    }
  });

  describe('single-failure cases (each check fails in isolation)', () => {
    it('only ALGO fails', () => {
      const report = evaluateReadiness({ ...ready, algoMicroAlgo: 0 });
      expect(report.checks.map((c) => c.ok)).toEqual([false, true, true]);
      expect(report.ready).toBe(false);
      expect(report.summary).toContain('ALGO minimum balance');
    });

    it('only opt-in fails', () => {
      const report = evaluateReadiness({ ...ready, usdcOptedIn: false });
      expect(report.checks.map((c) => c.ok)).toEqual([true, false, true]);
      expect(report.ready).toBe(false);
    });

    it('only USDC balance fails', () => {
      const report = evaluateReadiness({ ...ready, usdcMicroUsdc: 0 });
      expect(report.checks.map((c) => c.ok)).toEqual([true, true, false]);
      expect(report.ready).toBe(false);
    });
  });

  it('respects a custom minBalanceMicroAlgo override', () => {
    const report = evaluateReadiness({ ...ready, algoMicroAlgo: 250_000, minBalanceMicroAlgo: 500_000 });
    expect(report.checks[0].ok).toBe(false);
    expect(report.ready).toBe(false);
  });

  it('common fresh-wallet state (unfunded, not opted-in) does not throw and is not ready', () => {
    const report = evaluateReadiness({
      algoMicroAlgo: 0,
      usdcOptedIn: false,
      usdcMicroUsdc: 0,
      usdcThresholdMicroUsdc: 100_000
    });
    expect(report.ready).toBe(false);
    expect(report.checks.every((c) => !c.ok)).toBe(true);
    expect(report.summary).toContain('NOT READY');
  });
});
