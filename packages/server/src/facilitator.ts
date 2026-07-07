import {
  HTTPFacilitatorClient,
  type FacilitatorClient
} from '@x402/core/server';
import { config } from './config.js';

/**
 * Build the resource server's facilitator client.
 *
 * Default behavior remains unchanged: use only the primary hosted facilitator.
 * When FACILITATOR_FALLBACK_URL is set, the wrapper tries the primary first and
 * retries the fallback only when the primary throws or returns a non-successful
 * verify/settle response.
 */
export function createFacilitatorClient(): FacilitatorClient {
  const primary = new HTTPFacilitatorClient({ url: config.facilitatorUrl });
  if (!config.facilitatorFallbackUrl) {
    return primary;
  }
  return new FailoverFacilitatorClient(
    primary,
    new HTTPFacilitatorClient({ url: config.facilitatorFallbackUrl })
  );
}

type SupportedResponse = Awaited<ReturnType<FacilitatorClient['getSupported']>>;
type VerifyArgs = Parameters<FacilitatorClient['verify']>;
type VerifyResponse = Awaited<ReturnType<FacilitatorClient['verify']>>;
type SettleArgs = Parameters<FacilitatorClient['settle']>;
type SettleResponse = Awaited<ReturnType<FacilitatorClient['settle']>>;

export class FailoverFacilitatorClient implements FacilitatorClient {
  constructor(
    private readonly primary: FacilitatorClient,
    private readonly fallback: FacilitatorClient
  ) {}

  async getSupported(): Promise<SupportedResponse> {
    try {
      return await this.primary.getSupported();
    } catch (err) {
      warnFallback('getSupported', err);
      return this.fallback.getSupported();
    }
  }

  async verify(...args: VerifyArgs): Promise<VerifyResponse> {
    try {
      const response = await this.primary.verify(...args);
      if (isVerifySuccess(response)) {
        return response;
      }
      warnFallback('verify', response);
    } catch (err) {
      warnFallback('verify', err);
    }
    return this.fallback.verify(...args);
  }

  async settle(...args: SettleArgs): Promise<SettleResponse> {
    try {
      const response = await this.primary.settle(...args);
      if (isSettleSuccess(response)) {
        return response;
      }
      warnFallback('settle', response);
    } catch (err) {
      warnFallback('settle', err);
    }
    return this.fallback.settle(...args);
  }
}

function isVerifySuccess(response: VerifyResponse): boolean {
  return Boolean(
    response &&
      typeof response === 'object' &&
      'isValid' in response &&
      (response as { isValid?: unknown }).isValid === true
  );
}

function isSettleSuccess(response: SettleResponse): boolean {
  return Boolean(
    response &&
      typeof response === 'object' &&
      'success' in response &&
      (response as { success?: unknown }).success === true
  );
}

function warnFallback(method: string, value: unknown): void {
  const reason = value instanceof Error ? value.message : safeStringify(value);
  console.warn(`[server] primary facilitator ${method} did not succeed; trying fallback: ${reason}`);
}

function safeStringify(value: unknown): string {
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}
