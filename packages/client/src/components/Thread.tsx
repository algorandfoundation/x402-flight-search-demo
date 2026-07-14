import type { AgentState } from '../state.js';
import { AgentTrace } from './AgentTrace.js';
import { AgentSummary } from './AgentSummary.js';
import { AllowanceMeter } from './AllowanceMeter.js';
import { FlightCard } from './FlightCard.js';
import { Disclaimer } from './Disclaimer.js';

export interface ThreadProps {
  state: AgentState;
}

export function Thread({ state }: ThreadProps) {
  const { message, trace, liveSpentMicro, response, error } = state;
  const recommendedId = response?.recommendation.flightId;

  // Confirmed-count for the cards header (enriched offers).
  const confirmed = response ? response.flights.filter((f) => f.enriched).length : 0;
  const total = response ? response.flights.length : 0;

  return (
    <section className="convo">
      <div className="thread">
        <div className="turn-user">
          <div className="bubble">{message}</div>
        </div>

        <div className="turn-agent">
          <AgentTrace steps={trace} />

          {response ? <AgentSummary summary={response.summary} /> : null}

          {/* Allowance meter: authoritative payment when done, else live spend. */}
          {response || liveSpentMicro > 0n ? (
            <AllowanceMeter payment={response?.payment} liveSpentMicro={liveSpentMicro} />
          ) : null}

          {error ? (
            <div className="agent-error" role="alert">
              <b>Something went wrong.</b> {error}
            </div>
          ) : null}

          {response ? (
            <>
              <div className="cards-head">
                <span className="eyebrow">
                  {total} options · {confirmed} confirmed
                </span>
                <span className="note">CO₂ estimated · simulated data</span>
              </div>

              <div className="cards">
                {response.flights.map((flight) => (
                  <FlightCard
                    key={flight.id}
                    flight={flight}
                    isRecommended={flight.id === recommendedId}
                  />
                ))}
              </div>

              <Disclaimer />
            </>
          ) : null}
        </div>
      </div>
    </section>
  );
}
