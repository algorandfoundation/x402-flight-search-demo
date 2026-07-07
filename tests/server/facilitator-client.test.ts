import { describe, expect, it, vi } from 'vitest';
import type { FacilitatorClient } from '@x402/core/server';
import type { Network } from '@x402/core/types';
import { FailoverFacilitatorClient } from '../../packages/server/src/facilitator.js';

const network = 'algorand:test' as Network;

function supported() {
  return { kinds: [], extensions: [], signers: {} };
}

function client(overrides: Partial<FacilitatorClient>): FacilitatorClient {
  return {
    getSupported: vi.fn(async () => supported()),
    verify: vi.fn(async () => ({ isValid: true })),
    settle: vi.fn(async () => ({ success: true, transaction: 'PRIMARY_TX', network })),
    ...overrides
  };
}

describe('FailoverFacilitatorClient', () => {
  it('uses the primary facilitator when verify and settle succeed', async () => {
    const primary = client({});
    const fallback = client({});
    const failover = new FailoverFacilitatorClient(primary, fallback);

    await expect(failover.verify({} as never, {} as never)).resolves.toEqual({ isValid: true });
    await expect(failover.settle({} as never, {} as never)).resolves.toMatchObject({
      success: true,
      transaction: 'PRIMARY_TX'
    });

    expect(fallback.verify).not.toHaveBeenCalled();
    expect(fallback.settle).not.toHaveBeenCalled();
  });

  it('falls back when the primary facilitator throws or returns non-success', async () => {
    const primary = client({
      getSupported: vi.fn(async () => {
        throw new Error('primary unavailable');
      }),
      verify: vi.fn(async () => ({ isValid: false, invalidReason: 'primary rejected' })),
      settle: vi.fn(async () => ({
        success: false,
        transaction: '',
        network,
        errorReason: 'primary rejected'
      }))
    });
    const fallback = client({
      settle: vi.fn(async () => ({ success: true, transaction: 'FALLBACK_TX', network }))
    });
    const failover = new FailoverFacilitatorClient(primary, fallback);

    await expect(failover.getSupported()).resolves.toEqual(supported());
    await expect(failover.verify({} as never, {} as never)).resolves.toEqual({ isValid: true });
    await expect(failover.settle({} as never, {} as never)).resolves.toMatchObject({
      success: true,
      transaction: 'FALLBACK_TX'
    });

    expect(fallback.getSupported).toHaveBeenCalledOnce();
    expect(fallback.verify).toHaveBeenCalledOnce();
    expect(fallback.settle).toHaveBeenCalledOnce();
  });
});
