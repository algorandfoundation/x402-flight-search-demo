/**
 * Offline unit tests for the cheapest-available model fallback wrapper.
 *
 * Fully offline: stub LanguageModelV3 instances whose `doGenerate` either resolves
 * a sentinel or throws a constructed `APICallError`. No network, no real provider.
 * Proves: 429/503/isRetryable falls through to the next model; non-retryable
 * (400) rethrows WITHOUT trying the next; all-fail throws the last error;
 * per-model cooldown skips a known-oversubscribed model and recovers after it
 * elapses (injected clock); single-model passthrough.
 */

import { describe, expect, it } from 'vitest';
import { APICallError } from 'ai';
import { createFallbackModel, isFallbackableError } from '@x402-flight-scaffold/agent';

type DoGenArg = Parameters<ReturnType<typeof createFallbackModel>['doGenerate']>[0];
const OPTS = {} as DoGenArg;

interface Calls {
  n: number;
}

/** A stub V3 model: counts calls and runs `behavior` on each doGenerate. */
function stub(id: string, behavior: () => Promise<unknown>, calls: Calls) {
  return {
    specificationVersion: 'v3' as const,
    provider: 'test',
    modelId: id,
    supportedUrls: {},
    doGenerate: () => {
      calls.n += 1;
      return behavior();
    },
    doStream: () => behavior()
  } as unknown as ReturnType<typeof createFallbackModel>;
}

function apiErr(statusCode: number, isRetryable: boolean): APICallError {
  return new APICallError({
    message: `status ${statusCode}`,
    url: 'https://generativelanguage.googleapis.com',
    requestBodyValues: {},
    statusCode,
    isRetryable
  });
}

const ok = (id: string) => async () => ({ served: id });
const served = (r: unknown) => (r as { served: string }).served;

describe('isFallbackableError', () => {
  it('429 / 503 / isRetryable are fallbackable; 400 and non-API errors are not', () => {
    expect(isFallbackableError(apiErr(429, false))).toBe(true); // oversubscribed
    expect(isFallbackableError(apiErr(503, false))).toBe(true); // overloaded
    expect(isFallbackableError(apiErr(500, true))).toBe(true); // provider-marked
    expect(isFallbackableError(apiErr(400, false))).toBe(false); // bad request
    expect(isFallbackableError(apiErr(401, false))).toBe(false); // auth
    expect(isFallbackableError(new Error('boom'))).toBe(false); // not an APICallError
  });
});

describe('createFallbackModel', () => {
  it('falls through to the next model on a 429 (oversubscribed)', async () => {
    const a = { n: 0 };
    const b = { n: 0 };
    const model = createFallbackModel([
      stub('A', async () => Promise.reject(apiErr(429, false)), a),
      stub('B', ok('B'), b)
    ]);

    const res = await model.doGenerate(OPTS);
    expect(served(res)).toBe('B');
    expect(a.n).toBe(1);
    expect(b.n).toBe(1);
  });

  it('rethrows a non-retryable (400) immediately without trying the next model', async () => {
    const a = { n: 0 };
    const b = { n: 0 };
    const model = createFallbackModel([
      stub('A', async () => Promise.reject(apiErr(400, false)), a),
      stub('B', ok('B'), b)
    ]);

    await expect(model.doGenerate(OPTS)).rejects.toMatchObject({ statusCode: 400 });
    expect(a.n).toBe(1);
    expect(b.n).toBe(0); // B never attempted
  });

  it('throws the last error when every model is oversubscribed', async () => {
    const a = { n: 0 };
    const b = { n: 0 };
    const model = createFallbackModel([
      stub('A', async () => Promise.reject(apiErr(429, false)), a),
      stub('B', async () => Promise.reject(apiErr(503, false)), b)
    ]);

    await expect(model.doGenerate(OPTS)).rejects.toMatchObject({ statusCode: 503 });
    expect(a.n).toBe(1);
    expect(b.n).toBe(1);
  });

  it('records attempts via onAttempt (fellBack flag identifies the fallback)', async () => {
    const attempts: Array<{ modelId: string; ok: boolean; fellBack: boolean }> = [];
    const model = createFallbackModel(
      [
        stub('A', async () => Promise.reject(apiErr(429, false)), { n: 0 }),
        stub('B', ok('B'), { n: 0 })
      ],
      { onAttempt: (x) => attempts.push({ modelId: x.modelId, ok: x.ok, fellBack: x.fellBack }) }
    );

    await model.doGenerate(OPTS);
    expect(attempts).toEqual([
      { modelId: 'A', ok: false, fellBack: false },
      { modelId: 'B', ok: true, fellBack: true }
    ]);
  });

  it('cooldown: a 429-ing model is skipped on the next call until it elapses', async () => {
    const a = { n: 0 };
    const b = { n: 0 };
    let clock = 1000;
    const model = createFallbackModel(
      [
        stub('A', async () => Promise.reject(apiErr(429, false)), a),
        stub('B', ok('B'), b)
      ],
      { cooldownMs: 30_000, now: () => clock }
    );

    // Call 1: A 429s → cooled until 31_000, B serves.
    expect(served(await model.doGenerate(OPTS))).toBe('B');
    expect(a.n).toBe(1);

    // Call 2 still within cooldown: A is SKIPPED (not re-probed), B serves directly.
    clock = 5000;
    expect(served(await model.doGenerate(OPTS))).toBe('B');
    expect(a.n).toBe(1); // A not attempted again
    expect(b.n).toBe(2);

    // Call 3 after cooldown elapses: cheapest A is preferred again (then 429s).
    clock = 40_000;
    expect(served(await model.doGenerate(OPTS))).toBe('B');
    expect(a.n).toBe(2); // A re-probed
  });

  it('single-model pool: passthrough success and rethrow on error', async () => {
    const a = { n: 0 };
    const okModel = createFallbackModel([stub('A', ok('A'), a)]);
    expect(served(await okModel.doGenerate(OPTS))).toBe('A');

    const failModel = createFallbackModel([
      stub('A', async () => Promise.reject(apiErr(429, false)), { n: 0 })
    ]);
    await expect(failModel.doGenerate(OPTS)).rejects.toMatchObject({ statusCode: 429 });
  });

  it('reports identity (provider/modelId/specVersion) from the primary model', () => {
    const model = createFallbackModel([
      stub('primary', ok('primary'), { n: 0 }),
      stub('fallback', ok('fallback'), { n: 0 })
    ]);
    expect(model.specificationVersion).toBe('v3');
    expect(model.modelId).toBe('primary');
    expect(model.provider).toBe('test');
  });

  it('throws when constructed with an empty pool', () => {
    expect(() => createFallbackModel([])).toThrow();
  });
});
