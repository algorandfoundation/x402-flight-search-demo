import type { CarbonLabel, Flight } from '@x402-flight-scaffold/shared';

export interface FlightCardProps {
  flight: Flight;
  isRecommended: boolean;
}

/** Two-letter logo glyph from the airline name (e.g. "JetBlue" → "JE"). */
function logoGlyph(flight: Flight): string {
  const first = flight.flightNumbers[0];
  if (first) {
    const code = first.split(/\s+/)[0];
    if (code) {
      return code.slice(0, 2).toUpperCase();
    }
  }
  return flight.airline.slice(0, 2).toUpperCase();
}

function formatDuration(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${h}h ${m}m`;
}

function stopsLabel(stops: number): string {
  if (stops === 0) {
    return 'Nonstop';
  }
  return stops === 1 ? '1 stop' : `${stops} stops`;
}

const CARBON_CLASS: Record<CarbonLabel, string> = {
  low: 'low',
  medium: 'med',
  high: 'high'
};

export function FlightCard({ flight, isRecommended }: FlightCardProps) {
  const isCandidate = !flight.enriched;
  const nonstop = flight.stops === 0;

  const cardClass = ['card', isRecommended ? 'rec' : '', isCandidate ? 'candidate' : '']
    .filter(Boolean)
    .join(' ');

  return (
    <div className={cardClass}>
      {isRecommended ? <span className="rec-pill">Recommended</span> : null}

      <div className="crow1">
        <div className="airline">
          <div className="logo">{logoGlyph(flight)}</div>
          <div>
            <div className="nm">{flight.airline}</div>
            <div className="fn">{flight.flightNumbers.join(' · ')}</div>
          </div>
        </div>
        <div className="badges">
          {flight.badges.map((b) => {
            const teal = b === 'Nonstop' || b.startsWith('Lowest');
            return (
              <span key={b} className={teal ? 'badge teal' : 'badge'}>
                {b}
              </span>
            );
          })}
        </div>
      </div>

      <div className="route">
        <div className="ep dep">
          <span className="t">{flight.departureTime}</span>
          <span className="ap">{flight.departureAirport}</span>
        </div>
        <div className="leg">
          <span className="dur">{formatDuration(flight.durationMinutes)}</span>
          <div className="line">
            {!nonstop ? <span className="stopdot" aria-hidden="true" /> : null}
            <span className="plane" aria-hidden="true">
              ✈
            </span>
          </div>
          <span className={nonstop ? 'stops nonstop' : 'stops'}>{stopsLabel(flight.stops)}</span>
        </div>
        <div className="ep arr">
          <span className="t">{flight.arrivalTime}</span>
          <span className="ap">{flight.arrivalAirport}</span>
        </div>
      </div>

      <div className="crow3">
        <div className="price">
          {flight.price ? (
            <span className="v">${flight.price.amount}</span>
          ) : (
            <span className="v pending">price not confirmed</span>
          )}
          <span className="band">{flight.priceBand} price band</span>
        </div>
        <div className="chips">
          {flight.carbon ? (
            <span className={`co2 ${CARBON_CLASS[flight.carbon.label]}`}>
              <span className="leaf" aria-hidden="true" />
              {flight.carbon.kgCo2e} kg CO₂e · {flight.carbon.label}
            </span>
          ) : (
            <span className="co2 pending">
              <span className="leaf" aria-hidden="true" />
              CO₂ not confirmed
            </span>
          )}
          <span className="scorechip">
            score <b>{flight.score}</b>
          </span>
        </div>
      </div>

      <div className="why">
        <span className="i" aria-hidden="true">
          {isRecommended ? '★' : '·'}
        </span>
        <span>{flight.explanation}</span>
      </div>
    </div>
  );
}
