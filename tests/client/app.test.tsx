// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { App, HERO_PROMPT, replayTransport } from '@x402-flight-scaffold/client';
import type { AgentTransport } from '@x402-flight-scaffold/client';
import type { AgentEvent, Flight, StructuredResponse } from '@x402-flight-scaffold/shared';

afterEach(() => {
  cleanup();
});

// ---------------------------------------------------------------------------
// Fixture builders — small, schema-shaped variants for the adversarial cases.
// ---------------------------------------------------------------------------

function flight(over: Partial<Flight> & Pick<Flight, 'id'>): Flight {
  return {
    airline: 'United Airlines',
    flightNumbers: ['UA 100'],
    departureAirport: 'DEN',
    arrivalAirport: 'BOS',
    departureTime: '09:00',
    arrivalTime: '13:00',
    durationMinutes: 240,
    stops: 0,
    priceBand: 'medium',
    enriched: false,
    price: null,
    carbon: null,
    score: 50,
    badges: [],
    explanation: 'A flight.',
    ...over
  };
}

const BASE_CONSTRAINTS = {
  origin: 'DEN',
  destination: 'BOS',
  departureDate: '2025-07-12',
  tripType: 'one-way' as const,
  maxStops: 0,
  priorities: ['carbon', 'price']
};

// Submit a prompt through the live composer the way the smoke test does.
async function submit(user: ReturnType<typeof userEvent.setup>, prompt: string) {
  const input = screen.getByRole('textbox', { name: /flight search prompt/i });
  await user.type(input, prompt);
  await user.click(screen.getByRole('button', { name: /search/i }));
}

// ---------------------------------------------------------------------------
// 1. Candidate vs enriched vs recommended rendering.
// ---------------------------------------------------------------------------

describe('flight card rendering (candidate / enriched / recommended)', () => {
  // 4 flights: recommended+enriched, second enriched, two un-enriched candidates.
  const RESPONSE: StructuredResponse = {
    summary: 'Four options found.',
    constraints: BASE_CONSTRAINTS,
    recommendation: { flightId: 'rec1', reason: 'Lowest carbon and cheapest nonstop.' },
    payment: {
      currency: 'USDC',
      cap: '$0.10',
      spent: '$0.05',
      calls: [
        { tool: 'search_flights', price: '$0.01' },
        { tool: 'enrich_offers', count: 2, price: '$0.04' }
      ],
      stoppedReason: 'completed'
    },
    flights: [
      flight({
        id: 'rec1',
        airline: 'JetBlue Airways',
        flightNumbers: ['B6 2843'],
        enriched: true,
        price: { amount: '214', currency: 'USD' },
        carbon: { kgCo2e: 182, label: 'low', estimated: true },
        badges: ['Nonstop', 'Lowest CO₂'],
        explanation: 'Lowest carbon and cheapest nonstop.'
      }),
      flight({
        id: 'enr2',
        airline: 'United Airlines',
        flightNumbers: ['UA 3390'],
        enriched: true,
        price: { amount: '247', currency: 'USD' },
        carbon: { kgCo2e: 180, label: 'low', estimated: true }
      }),
      flight({ id: 'cand1', flightNumbers: ['UA 1940'], stops: 1, enriched: false }),
      flight({ id: 'cand2', flightNumbers: ['UA 7944'], stops: 1, enriched: false })
    ]
  };
  const STREAM: AgentEvent[] = [{ type: 'done', response: RESPONSE }];

  it('renders the recommended card with airline, confirmed price, pill, and reason', async () => {
    const user = userEvent.setup();
    render(<App transport={replayTransport(STREAM)} />);
    await submit(user, 'find flights');

    const recPill = await screen.findByText('Recommended');
    const recCard = recPill.closest('.card') as HTMLElement;
    expect(recCard).not.toBeNull();
    expect(within(recCard).getByText(/JetBlue/i)).toBeDefined();
    expect(within(recCard).getByText('$214')).toBeDefined();
    expect(within(recCard).getByText(/Lowest carbon and cheapest nonstop/i)).toBeDefined();
  });

  it('renders a second enriched card with its price and a CO₂ chip', async () => {
    const user = userEvent.setup();
    const { container } = render(<App transport={replayTransport(STREAM)} />);
    await submit(user, 'find flights');
    await screen.findByText('Recommended');

    // The non-recommended enriched card (UA $247, 180 kg CO₂e).
    const priceEl = screen.getByText('$247');
    const enrCard = priceEl.closest('.card') as HTMLElement;
    expect(enrCard).not.toBeNull();
    // Not the recommended one.
    expect(within(enrCard).queryByText('Recommended')).toBeNull();
    // CO₂ chip shows the confirmed estimate, not the pending placeholder.
    expect(within(enrCard).getByText(/180 kg CO₂e/i)).toBeDefined();
    expect(within(enrCard).queryByText(/CO₂ not confirmed/i)).toBeNull();

    // No `.enriched` class exists; "enriched" === a non-candidate card.
    expect(container.querySelectorAll('.card').length).toBe(4);
    expect(container.querySelectorAll('.card.candidate').length).toBe(2);
  });

  it('renders un-enriched candidate cards with no price and "not confirmed" placeholders', async () => {
    const user = userEvent.setup();
    const { container } = render(<App transport={replayTransport(STREAM)} />);
    await submit(user, 'find flights');
    await screen.findByText('Recommended');

    const candidates = Array.from(
      container.querySelectorAll('.card.candidate')
    ) as HTMLElement[];
    expect(candidates.length).toBe(2);
    for (const card of candidates) {
      expect(within(card).getByText(/price not confirmed/i)).toBeDefined();
      expect(within(card).getByText(/CO₂ not confirmed/i)).toBeDefined();
      // No dollar price rendered on a candidate.
      expect(within(card).queryByText(/^\$\d/)).toBeNull();
    }
  });
});

// ---------------------------------------------------------------------------
// 2. Money-unit REPLACE — live sum DIFFERS from done.payment.spent.
// ---------------------------------------------------------------------------

describe('allowance meter: done.payment REPLACES live spend', () => {
  // Live steps sum to 10000 + 40000 = 50000 micro ($0.05), but the
  // authoritative done.payment.spent is deliberately $0.07 (a different value).
  const RESPONSE: StructuredResponse = {
    summary: 'Done.',
    constraints: BASE_CONSTRAINTS,
    recommendation: { flightId: 'rec1', reason: 'Best option.' },
    payment: {
      currency: 'USDC',
      cap: '$0.10',
      spent: '$0.07',
      // Ledger prices deliberately avoid $0.05 / $0.12 so the only source of
      // those would be a live-add bug, not a ledger row.
      calls: [
        { tool: 'search_flights', price: '$0.03' },
        { tool: 'enrich_offers', count: 2, price: '$0.04' }
      ],
      stoppedReason: 'completed'
    },
    flights: [
      flight({
        id: 'rec1',
        airline: 'JetBlue Airways',
        flightNumbers: ['B6 1'],
        enriched: true,
        price: { amount: '214', currency: 'USD' },
        carbon: { kgCo2e: 182, label: 'low', estimated: true }
      })
    ]
  };
  const STREAM: AgentEvent[] = [
    {
      type: 'step',
      stepNumber: 1,
      toolCalls: ['search_flights'],
      toolResults: [{ tool: 'search_flights', status: 'ok', paidMicroUsdc: '10000' }]
    },
    {
      type: 'step',
      stepNumber: 2,
      toolCalls: ['enrich_offers'],
      toolResults: [{ tool: 'enrich_offers', status: 'ok', paidMicroUsdc: '40000', count: 2 }]
    },
    { type: 'done', response: RESPONSE }
  ];

  it('shows the authoritative $0.07, never the live $0.05 nor atomic 50000', async () => {
    const user = userEvent.setup();
    render(<App transport={replayTransport(STREAM)} />);
    await submit(user, 'find flights');

    // Wait for the terminal cards to render so the stream is fully drained.
    await screen.findByText('Recommended');
    const meter = await screen.findByLabelText(/agent allowance/i);

    expect(within(meter).getAllByText('$0.07').length).toBeGreaterThan(0);
    // Live figure is REPLACED, not added — $0.05 and $0.12 must not appear.
    expect(within(meter).queryByText('$0.05')).toBeNull();
    expect(within(meter).queryByText('$0.12')).toBeNull();
    // Never the raw atomic value.
    expect(within(meter).queryByText(/50000/)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// 3. Live spend BEFORE done — the live meter branch (formatUsd path).
// ---------------------------------------------------------------------------

describe('allowance meter: live spend while running (before done)', () => {
  it('shows the formatted live accumulated USD ($0.05) mid-stream', async () => {
    // A transport that yields the two paid steps then HANGS (never emits done).
    const liveThenHang: AgentTransport = () =>
      (async function* () {
        yield {
          type: 'step',
          stepNumber: 1,
          toolCalls: ['search_flights'],
          toolResults: [{ tool: 'search_flights', status: 'ok', paidMicroUsdc: '10000' }]
        } as AgentEvent;
        yield {
          type: 'step',
          stepNumber: 2,
          toolCalls: ['enrich_offers'],
          toolResults: [
            { tool: 'enrich_offers', status: 'ok', paidMicroUsdc: '40000', count: 2 }
          ]
        } as AgentEvent;
        // Pause indefinitely: the live branch should be showing $0.05 now.
        await new Promise<void>(() => {});
      })();

    const user = userEvent.setup();
    render(<App transport={liveThenHang} />);
    await submit(user, 'find flights');

    const meter = await screen.findByLabelText(/agent allowance/i);
    // 10000 + 40000 = 50000 micro → "$0.05", formatted, not atomic.
    expect(await within(meter).findByText('$0.05')).toBeDefined();
    expect(within(meter).queryByText(/50000/)).toBeNull();
    // No terminal artefacts yet: no recommendation, no settle status.
    expect(screen.queryByText('Recommended')).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// 4. Degraded — budget_reached.
// ---------------------------------------------------------------------------

describe('degraded: budget_reached done', () => {
  // Only the search ran; one enriched offer; recommendation is in flights.
  const RESPONSE: StructuredResponse = {
    summary: 'Stopped early after hitting the budget.',
    constraints: BASE_CONSTRAINTS,
    recommendation: { flightId: 'rec1', reason: 'Only confirmed option within budget.' },
    payment: {
      currency: 'USDC',
      cap: '$0.10',
      spent: '$0.10',
      // Must have >=1 call: the settle/stoppedReason row only renders when calls > 0.
      calls: [
        { tool: 'search_flights', price: '$0.01' },
        { tool: 'enrich_offers', count: 1, price: '$0.02' }
      ],
      stoppedReason: 'budget_reached'
    },
    flights: [
      flight({
        id: 'rec1',
        airline: 'JetBlue Airways',
        flightNumbers: ['B6 1'],
        enriched: true,
        price: { amount: '214', currency: 'USD' },
        carbon: { kgCo2e: 182, label: 'low', estimated: true }
      }),
      flight({ id: 'cand1', flightNumbers: ['UA 1940'], stops: 1, enriched: false })
    ]
  };
  const STREAM: AgentEvent[] = [
    {
      type: 'step',
      stepNumber: 1,
      toolCalls: ['search_flights'],
      toolResults: [{ tool: 'search_flights', status: 'ok', paidMicroUsdc: '10000' }]
    },
    { type: 'done', response: RESPONSE }
  ];

  it('surfaces the stopped/degraded state, still renders flights, no crash', async () => {
    const user = userEvent.setup();
    const { container } = render(<App transport={replayTransport(STREAM)} />);
    await submit(user, 'find flights');

    // The stoppedReason surfaces in the meter settle row.
    const meter = await screen.findByLabelText(/agent allowance/i);
    expect(within(meter).getByText(/budget reached/i)).toBeDefined();

    // Flights still render; recommendation matches a rendered card.
    const recPill = await screen.findByText('Recommended');
    const recCard = recPill.closest('.card') as HTMLElement;
    expect(within(recCard).getByText(/JetBlue/i)).toBeDefined();
    expect(container.querySelectorAll('.card').length).toBe(2);
    // No error banner — this is a degraded success, not a failure.
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// 5. Degraded — error stream.
// ---------------------------------------------------------------------------

describe('degraded: error stream', () => {
  const STREAM: AgentEvent[] = [
    {
      type: 'step',
      stepNumber: 1,
      toolCalls: ['search_flights'],
      toolResults: [{ tool: 'search_flights', status: 'ok', paidMicroUsdc: '10000' }]
    },
    { type: 'error', reason: 'facilitator unreachable after retries' }
  ];

  it('renders a role="alert" banner with the reason and no bogus recommendation', async () => {
    const user = userEvent.setup();
    render(<App transport={replayTransport(STREAM)} />);
    await submit(user, 'find flights');

    const alert = await screen.findByRole('alert');
    expect(within(alert).getByText(/facilitator unreachable after retries/i)).toBeDefined();
    // No terminal response → no recommendation pill, no flight cards.
    expect(screen.queryByText('Recommended')).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// 6. Suggested-prompt click path.
// ---------------------------------------------------------------------------

describe('suggested-prompt chip path', () => {
  // Reuse a minimal done so a card appears after the chip click.
  const RESPONSE: StructuredResponse = {
    summary: 'Found it.',
    constraints: BASE_CONSTRAINTS,
    recommendation: { flightId: 'rec1', reason: 'Best.' },
    payment: {
      currency: 'USDC',
      cap: '$0.10',
      spent: '$0.05',
      calls: [{ tool: 'search_flights', price: '$0.01' }],
      stoppedReason: 'completed'
    },
    flights: [
      flight({
        id: 'rec1',
        airline: 'JetBlue Airways',
        flightNumbers: ['B6 1'],
        enriched: true,
        price: { amount: '214', currency: 'USD' },
        carbon: { kgCo2e: 182, label: 'low', estimated: true }
      })
    ]
  };
  const STREAM: AgentEvent[] = [{ type: 'done', response: RESPONSE }];

  it('clicking a suggested chip transitions to conversation and streams a card', async () => {
    const user = userEvent.setup();
    render(<App transport={replayTransport(STREAM)} />);

    // Landing: a suggested chip exists. The hero chip carries DEN→BOS text.
    const chip = screen.getByRole('button', { name: /DEN→BOS/i });
    await user.click(chip);

    // After the chip, the conversation renders and a card appears.
    const recPill = await screen.findByText('Recommended');
    expect(recPill.closest('.card')).not.toBeNull();
    // The landing composer's suggested chip is gone (we left the landing view).
    expect(screen.queryByRole('button', { name: /DEN→BOS/i })).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// 7. Accessibility — composer label + submit control.
// ---------------------------------------------------------------------------

describe('accessibility', () => {
  it('exposes the composer input by accessible name and the submit by role', () => {
    render(<App transport={replayTransport([])} />);
    expect(screen.getByRole('textbox', { name: /flight search prompt/i })).toBeDefined();
    expect(screen.getByLabelText(/flight search prompt/i)).toBeDefined();
    expect(screen.getByRole('button', { name: /search/i })).toBeDefined();
    // HERO_PROMPT is still a usable constant for callers (sanity).
    expect(HERO_PROMPT.length).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// 8. Agent reasoning narration in the trace.
// ---------------------------------------------------------------------------

describe('agent reasoning trace', () => {
  const STREAM: AgentEvent[] = [
    {
      type: 'step',
      stepNumber: 1,
      toolCalls: ['search_flights'],
      toolResults: [{ tool: 'search_flights', status: 'ok', paidMicroUsdc: '10000' }],
      text: 'Searching DEN to BOS first to get candidates to compare.'
    },
    {
      type: 'step',
      stepNumber: 2,
      toolCalls: ['enrich_offers'],
      toolResults: [{ tool: 'enrich_offers', status: 'ok', paidMicroUsdc: '40000', count: 2 }],
      text: 'Enriching the two nonstops since low carbon matters most.'
    }
  ];

  it('renders the model per-step reasoning text alongside the tool/cost lines', async () => {
    const user = userEvent.setup();
    render(<App transport={replayTransport(STREAM)} />);
    await submit(user, 'find flights');

    // Both reasoning narrations are shown.
    expect(await screen.findByText(/Searching DEN to BOS first/i)).toBeDefined();
    expect(screen.getByText(/Enriching the two nonstops/i)).toBeDefined();
    // The tool + cost lines still render too.
    expect(screen.getAllByText(/search_flights/i).length).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// 9. Always-on wallet balance in the top rail.
// ---------------------------------------------------------------------------

describe('live wallet balance', () => {
  it('polls the injected balance source and shows it in the top rail', async () => {
    const balanceSource = async () => ({
      address: 'NAFQTENQL36EFG5CKDRR7UML7MJ22I3QV6LC7P2L3ECKOO6VYS3BEKJLSU',
      usdcMicro: '320000',
      usdc: '0.32'
    });
    render(<App transport={replayTransport([])} balanceSource={balanceSource} />);
    const wallet = await screen.findByLabelText(/agent wallet balance/i);
    expect(await within(wallet).findByText('$0.32')).toBeDefined();
  });

  it('shows a placeholder when no balance source is provided', () => {
    render(<App transport={replayTransport([])} />);
    const wallet = screen.getByLabelText(/agent wallet balance/i);
    expect(within(wallet).getByText('—')).toBeDefined();
  });
});

// ---------------------------------------------------------------------------
// 10. Multi-turn conversation (chat log + follow-up composer + new conversation).
// ---------------------------------------------------------------------------

describe('multi-turn conversation', () => {
  function doneWith(summary: string): AgentEvent {
    return {
      type: 'done',
      response: {
        summary,
        constraints: BASE_CONSTRAINTS,
        recommendation: { flightId: 'm1', reason: 'r' },
        payment: {
          currency: 'USDC',
          cap: '$0.10',
          spent: '$0.05',
          calls: [{ tool: 'search_flights', price: '$0.01' }],
          stoppedReason: 'completed'
        },
        flights: [
          flight({
            id: 'm1',
            enriched: true,
            price: { amount: '200', currency: 'USD' },
            carbon: { kgCo2e: 150, label: 'low', estimated: true }
          })
        ]
      }
    };
  }

  // A transport that yields a distinct done per call (one per turn).
  function transportFor(summaries: string[]): AgentTransport {
    let i = 0;
    return () =>
      (async function* () {
        const s = summaries[Math.min(i, summaries.length - 1)];
        i += 1;
        yield doneWith(s);
      })();
  }

  it('keeps prior turns in the log and exposes a follow-up composer', async () => {
    const user = userEvent.setup();
    render(<App transport={transportFor(['first turn result', 'second turn result'])} />);
    await submit(user, 'find DEN to BOS');
    expect(await screen.findByText('first turn result')).toBeDefined();

    // Follow-up composer is present once the turn settles.
    const input = screen.getByRole('textbox', { name: /flight search prompt/i });
    await user.type(input, 'now nonstop only');
    await user.click(screen.getByRole('button', { name: /search/i }));

    expect(await screen.findByText('second turn result')).toBeDefined();
    // BOTH turns remain in the log.
    expect(screen.getByText('first turn result')).toBeDefined();
    expect(screen.getByText('second turn result')).toBeDefined();
  });

  it('a degraded follow-up turn renders as an error without dropping prior turns', async () => {
    const user = userEvent.setup();
    let n = 0;
    const transport: AgentTransport = () =>
      (async function* () {
        n += 1;
        if (n === 1) {
          yield doneWith('first turn result');
        } else {
          yield { type: 'error', reason: 'insufficient funds' };
        }
      })();
    render(<App transport={transport} />);
    await submit(user, 'find flights');
    await screen.findByText('first turn result');

    const input = screen.getByRole('textbox', { name: /flight search prompt/i });
    await user.type(input, 'confirm more');
    await user.click(screen.getByRole('button', { name: /search/i }));

    // The degraded turn renders an alert AND the first turn stays in the log.
    expect(await screen.findByRole('alert')).toBeDefined();
    expect(screen.getByText('first turn result')).toBeDefined();
  });

  it('new conversation clears the log back to the landing view', async () => {
    const user = userEvent.setup();
    render(<App transport={transportFor(['only turn'])} />);
    await submit(user, 'find flights');
    await screen.findByText('only turn');

    await user.click(screen.getByRole('button', { name: /new conversation/i }));
    expect(screen.queryByText('only turn')).toBeNull();
    // Landing composer is back.
    expect(screen.getByRole('button', { name: /search/i })).toBeDefined();
  });
});
