/**
 * The always-on buyer-wallet balance display source.
 *
 * Mirrors the transport seam: components never see `fetch` or the endpoint —
 * they consume a `BalanceSource` (a `() => Promise<AgentBalance | null>`), so
 * tests inject a stub and the network/endpoint detail stays out of the
 * component layer. `null` means "couldn't read" (offline / error) — the UI
 * shows a placeholder rather than throwing.
 */

export interface AgentBalance {
  address: string;
  /** Atomic micro-USDC, decimal string. */
  usdcMicro: string;
  /** Formatted USDC, e.g. "0.32". */
  usdc: string;
}

export type BalanceSource = () => Promise<AgentBalance | null>;

export interface BalanceSourceOptions {
  /** Balance endpoint; Vite proxies /agent → the agent server. */
  endpoint?: string;
  /** Injectable fetch (tests pass a stub). */
  fetchImpl?: typeof fetch;
}

/** A live balance source that GETs the agent's `/agent/balance` endpoint. */
export function createBalanceSource(opts: BalanceSourceOptions = {}): BalanceSource {
  const endpoint = opts.endpoint ?? '/agent/balance';
  const doFetch = opts.fetchImpl ?? fetch;
  return async () => {
    try {
      const res = await doFetch(endpoint, { headers: { accept: 'application/json' } });
      if (!res.ok) {
        return null;
      }
      const body = (await res.json()) as Partial<AgentBalance>;
      if (body && typeof body.usdc === 'string' && typeof body.address === 'string') {
        return body as AgentBalance;
      }
      return null;
    } catch {
      return null;
    }
  };
}
