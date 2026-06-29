/**
 * Cheapest-available model fallback (Phase 7 resilience).
 *
 * Wraps an ORDERED pool of language models (cost-ascending: cheapest first) in a
 * single `LanguageModelV3`. Each underlying call (`doGenerate`/`doStream`) tries
 * the models in order and, on a RETRYABLE provider error (HTTP 429 "oversubscribed"
 * / RESOURCE_EXHAUSTED, 503, or any `APICallError.isRetryable`), falls through to
 * the next model. Non-retryable errors (400/401/404/…) rethrow immediately — a
 * malformed request must surface its real error, not burn the whole chain.
 *
 * Why a MODEL-level wrapper (not a retry around `runFlightAgent`): the fallback
 * happens INSIDE one `doGenerate`, so the agent's tool loop and x402 payments are
 * never re-run on a model failure — there is zero risk of double-paying for a
 * search/enrich just because the model was rate-limited mid-conversation.
 *
 * "Cheapest available" emerges from a per-model COOLDOWN: a model that returns a
 * retryable error is skipped for `cooldownMs` so we don't waste a round-trip
 * re-probing a known-oversubscribed model on every step (search → enrich → final
 * each hit the model). Once the cooldown elapses the cheapest model is preferred
 * again. If EVERY model is cooling we still try them (last resort) rather than
 * hard-fail.
 *
 * NO inter-call sleep: we fail fast from one model to the next (each raw model
 * does a single HTTP call and throws). The only "don't hang" knob the wrapper
 * relies on living elsewhere is `generateText({ maxRetries: 0 })` — otherwise the
 * SDK's own backoff would re-run this whole wrapper up to 2× with multi-second
 * delays. See `flight-agent.ts`.
 *
 * Side-effect-free on import: no env, no console, no network, no clock read until
 * a call is made (and the clock is injectable for tests).
 */

import { APICallError } from 'ai';
import type { LanguageModelV3, LanguageModelV3CallOptions } from '@ai-sdk/provider';

export interface FallbackModelOptions {
  /**
   * How long (ms) to skip a model after it returns a retryable error.
   * Default 30_000. A cooling model is only retried once this elapses, or as a
   * last resort when every model is cooling.
   */
  cooldownMs?: number;
  /** Injectable clock (ms epoch). Defaults to `Date.now`. Tests pass a fake. */
  now?: () => number;
  /**
   * Observability hook, fired once per underlying model attempt. Lets the
   * composition root log which model actually served each call (essential for
   * verifying fallback fires live, not just that errors disappeared).
   */
  onAttempt?: (info: FallbackAttempt) => void;
}

export interface FallbackAttempt {
  /** Model id that was attempted. */
  modelId: string;
  /** Index of the model in the pool (0 = primary/cheapest). */
  index: number;
  /** Whether the attempt succeeded. */
  ok: boolean;
  /** The error thrown when `ok` is false. */
  error?: unknown;
  /** True when this attempt was a fallback (not the first one tried). */
  fellBack: boolean;
}

/**
 * A retryable failure means "this model is unavailable right now — try another."
 * 429 (rate limit / quota / oversubscribed) and 503 (overloaded) are the
 * oversubscription signals; `isRetryable` covers the provider's own marking.
 * Everything else (4xx auth/validation) is a real error and must NOT fall through.
 */
export function isFallbackableError(err: unknown): boolean {
  if (APICallError.isInstance(err)) {
    return err.isRetryable === true || err.statusCode === 429 || err.statusCode === 503;
  }
  return false;
}

/**
 * Build a single `LanguageModelV3` that fronts an ordered pool of models,
 * falling through on retryable errors and preferring the cheapest non-cooling
 * model. `models[0]` is the primary (cheapest); identity (provider/modelId/
 * supportedUrls) is reported from it.
 */
export function createFallbackModel(
  models: LanguageModelV3[],
  opts: FallbackModelOptions = {}
): LanguageModelV3 {
  if (models.length === 0) {
    throw new Error('createFallbackModel requires at least one model');
  }
  const cooldownMs = opts.cooldownMs ?? 30_000;
  const now = opts.now ?? Date.now;
  const onAttempt = opts.onAttempt;

  // coolUntil[i] = epoch ms before which model i should be skipped (0 = ready).
  const coolUntil = models.map(() => 0);

  async function run<T>(call: (model: LanguageModelV3) => PromiseLike<T>): Promise<T> {
    const t = now();
    // Ready models first (cheapest order preserved), cooling ones only as a last
    // resort — so we always land on the cheapest currently-available model.
    const indices = models.map((_, i) => i);
    const order = [
      ...indices.filter((i) => coolUntil[i] <= t),
      ...indices.filter((i) => coolUntil[i] > t)
    ];

    let attempts = 0;
    let lastError: unknown;
    for (const i of order) {
      const model = models[i];
      const fellBack = attempts > 0;
      attempts += 1;
      try {
        const result = await call(model);
        coolUntil[i] = 0; // recovered → eligible again immediately
        onAttempt?.({ modelId: model.modelId, index: i, ok: true, fellBack });
        return result;
      } catch (err) {
        lastError = err;
        onAttempt?.({ modelId: model.modelId, index: i, ok: false, error: err, fellBack });
        if (!isFallbackableError(err)) {
          throw err; // real error — surface it, don't burn the rest of the chain
        }
        coolUntil[i] = now() + cooldownMs; // oversubscribed → cool off, try next
      }
    }
    // Every model was tried and all failed with retryable errors.
    throw lastError;
  }

  return {
    specificationVersion: 'v3',
    provider: models[0].provider,
    modelId: models[0].modelId,
    supportedUrls: models[0].supportedUrls,
    doGenerate: (options: LanguageModelV3CallOptions) => run((m) => m.doGenerate(options)),
    doStream: (options: LanguageModelV3CallOptions) => run((m) => m.doStream(options))
  };
}
