import type { TraceStep } from '../state.js';

export interface AgentTraceProps {
  steps: TraceStep[];
}

/** Human label for a tool result line, e.g. "enrich_offers ×2". */
function toolLabel(tool: string, count?: number): string {
  return count && count > 1 ? `${tool} ×${count}` : tool;
}

export function AgentTrace({ steps }: AgentTraceProps) {
  if (steps.length === 0) {
    return null;
  }
  return (
    <div className="trace">
      {steps.map((step) => (
        <div className="step" key={step.stepNumber}>
          {step.reasoning ? <div className="reason">{step.reasoning}</div> : null}
          {step.results.length > 0 ? (
            <div className="actions">
              {step.results.map((r, i) => (
                <span key={`${step.stepNumber}-${i}`}>
                  {i > 0 ? ', ' : null}
                  <span className="tool">{toolLabel(r.tool, r.count)}</span>
                </span>
              ))}
              {step.paidLabel ? <span className="cost">paid {step.paidLabel}</span> : null}
            </div>
          ) : null}
        </div>
      ))}
    </div>
  );
}
