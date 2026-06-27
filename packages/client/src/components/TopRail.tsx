import type { AgentBalance } from '../balance.js';

export interface TopRailProps {
  /** Live buyer-wallet balance; null until first read (or when no source). */
  balance?: AgentBalance | null;
}

export function TopRail({ balance }: TopRailProps) {
  return (
    <div className="rail">
      <div className="brand">
        <span className="dot" aria-hidden="true" /> Skylark
      </div>
      <div className="net">
        x402 · <b>Algorand TestNet</b> · USDC
        <span className="wallet" aria-label="Agent wallet balance">
          {' · wallet '}
          <b>{balance ? `$${balance.usdc}` : '—'}</b>
        </span>
      </div>
    </div>
  );
}
