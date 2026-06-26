import { HERO_PROMPT } from '../fixtures.js';

export interface SuggestedPromptsProps {
  onPick: (message: string) => void;
}

/** The hero DEN→BOS prompt is first; the rest are flavour. */
const PROMPTS: { label: string; value: string }[] = [
  {
    label: 'One-way DEN→BOS on Jul 12, early morning, nonstop, low carbon',
    value: HERO_PROMPT
  },
  {
    label: 'Cheapest SFO→JFK next Friday',
    value: 'Find me the cheapest one-way flight from San Francisco to New York next Friday.'
  },
  {
    label: 'Nonstop ORD→SEA, I care about emissions',
    value:
      'Find me a nonstop one-way flight from Chicago to Seattle. I care most about low carbon emissions.'
  }
];

export function SuggestedPrompts({ onPick }: SuggestedPromptsProps) {
  return (
    <div className="suggest">
      {PROMPTS.map((p) => (
        <button key={p.label} className="chip" type="button" onClick={() => onPick(p.value)}>
          <span className="k" aria-hidden="true">
            ↳
          </span>
          {p.label}
        </button>
      ))}
    </div>
  );
}
