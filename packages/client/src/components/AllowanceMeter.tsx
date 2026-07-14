import { formatUsd, usdToMicro } from '@x402-flight-scaffold/shared';
import type { PaymentCall, PaymentSummary, StoppedReason } from '@x402-flight-scaffold/shared';

export interface AllowanceMeterProps {
  /**
   * AUTHORITATIVE payment summary once the `done` event has arrived. When
   * present it fully drives the meter (figures, ledger rows, settle status) —
   * the live figure is REPLACED, never added on top.
   */
  payment?: PaymentSummary;
  /** LIVE accumulated spend in atomic micro-USDC, used only while running. */
  liveSpentMicro?: bigint;
  /** Formatted cap, e.g. "$0.10". Falls back to the demo cap. */
  cap?: string;
  /** A short tx stub for the settle row, e.g. "K7QF…H2A". */
  txStub?: string;
}

const SETTLE_COPY: Record<StoppedReason, { text: string; tone: string }> = {
  completed: { text: 'Completed', tone: '' },
  budget_reached: { text: 'Stopped — budget reached', tone: 'warn' },
  insufficient_funds: { text: 'Stopped — insufficient funds', tone: 'bad' }
};

/** Pick the meter segment colour class for a paid tool. */
function segClass(tool: string): 'search' | 'enrich' {
  return tool.startsWith('search') ? 'search' : 'enrich';
}

function ledgerLabel(call: PaymentCall): string {
  return call.count && call.count > 1 ? `${call.tool} ×${call.count}` : call.tool;
}

export function AllowanceMeter({
  payment,
  liveSpentMicro = 0n,
  cap = '$0.10',
  txStub = 'K7QF…H2A'
}: AllowanceMeterProps) {
  // Resolve the spend figure + cap from whichever source is authoritative.
  const capLabel = payment?.cap ?? cap;
  const capMicro = usdToMicro(capLabel);
  const spentMicro = payment ? usdToMicro(payment.spent) : liveSpentMicro;
  const spentLabel = payment ? payment.spent : formatUsd(spentMicro);

  // Ledger rows: from the authoritative summary when done, otherwise nothing
  // (the running meter shows only the segmented bar + aggregate figure).
  const calls = payment?.calls ?? [];

  // Segment widths as a % of the cap, computed from the ledger rows.
  const segments = calls.map((call) => {
    const micro = usdToMicro(call.price);
    const pct = capMicro > 0n ? Number((micro * 10000n) / capMicro) / 100 : 0;
    return { cls: segClass(call.tool), pct };
  });
  // While running (no ledger yet) show one aggregate teal segment.
  if (segments.length === 0 && spentMicro > 0n) {
    const pct = capMicro > 0n ? Number((spentMicro * 10000n) / capMicro) / 100 : 0;
    segments.push({ cls: 'enrich', pct });
  }
  const usedPct = segments.reduce((acc, s) => acc + s.pct, 0);
  const gapPct = Math.max(0, 100 - usedPct);

  const settle = payment ? SETTLE_COPY[payment.stoppedReason] : null;
  const settledCount = calls.length;

  return (
    <div className="allowance" aria-label="Agent allowance">
      <div className="top">
        <span className="label">Agent allowance</span>
        <span className="figure">
          <b>{spentLabel}</b> <span className="cap">/ {capLabel} spent</span>
        </span>
      </div>
      <div className="meter">
        {segments.map((s, i) => (
          <span key={i} className={`seg ${s.cls}`} style={{ width: `${s.pct}%` }} />
        ))}
        <span className="seg gap" style={{ width: `${gapPct}%` }} />
      </div>
      {calls.length > 0 ? (
        <div className="ledger">
          {calls.map((call) => (
            <div className="row" key={`${call.tool}-${call.count ?? ''}`}>
              <span className="lhs">
                <span className={`swatch ${segClass(call.tool)}`} aria-hidden="true" />
                <span className="tool">{ledgerLabel(call)}</span>
              </span>
              <span className="amt">{call.price}</span>
            </div>
          ))}
          {settle ? (
            <div className="foot">
              <span className={`status ${settle.tone}`}>
                <span className="pip" aria-hidden="true" />
                {settle.text} — {settledCount} paid {settledCount === 1 ? 'call' : 'calls'} settled
              </span>
              <span className="txid">tx ·· {txStub}</span>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
