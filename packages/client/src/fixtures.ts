import { StructuredResponseSchema } from '@x402-flight-scaffold/shared';
import type { AgentEvent, StructuredResponse } from '@x402-flight-scaffold/shared';

/** The hero prompt — the first suggested chip and the landing placeholder echo. */
export const HERO_PROMPT =
  'Find me a one-way flight from Denver to Boston on July 12th, leaving early morning, ' +
  'nonstop if you can. I care most about low carbon emissions, then price, then departure time.';

/**
 * The composed terminal payload for the DEN→BOS demo. Money fields here are
 * FORMATTED USD strings ("$0.10", "$0.05", "$0.01") — distinct from the ATOMIC
 * micro-USDC strings in step events. Validated against the shared schema below.
 */
const DEN_BOS_RESPONSE: StructuredResponse = {
  summary:
    "Found 4 options from Denver to Boston on Jul 12. Two were nonstop, so I confirmed both " +
    "within your allowance. I'm recommending the JetBlue 11:16 nonstop — it's the lowest-carbon " +
    'option and the cheapest of the two confirmed, though it leaves mid-morning rather than early.',
  constraints: {
    origin: 'DEN',
    destination: 'BOS',
    departureDate: '2025-07-12',
    tripType: 'one-way',
    preferredDepartureWindow: 'early-morning',
    maxStops: 0,
    priorities: ['carbon', 'price', 'departure']
  },
  recommendation: {
    flightId: 'den-bos-b6-2843',
    reason:
      'Best on your top priority (carbon) and cheaper than the other nonstop; direct routing keeps emissions down.'
  },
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
    {
      id: 'den-bos-b6-2843',
      airline: 'JetBlue Airways',
      flightNumbers: ['B6 2843'],
      departureAirport: 'DEN',
      arrivalAirport: 'BOS',
      departureTime: '11:16',
      arrivalTime: '15:35',
      durationMinutes: 259,
      stops: 0,
      priceBand: 'medium',
      enriched: true,
      price: { amount: '214', currency: 'USD' },
      carbon: { kgCo2e: 182, label: 'low', estimated: true },
      score: 98,
      badges: ['Nonstop', 'Lowest CO₂'],
      explanation:
        'Best on your top priority (carbon) and cheaper than the other nonstop; direct routing keeps emissions down.'
    },
    {
      id: 'den-bos-ua-3390',
      airline: 'United Airlines',
      flightNumbers: ['UA 3390'],
      departureAirport: 'DEN',
      arrivalAirport: 'BOS',
      departureTime: '20:31',
      arrivalTime: '00:49',
      durationMinutes: 258,
      stops: 0,
      priceBand: 'medium',
      enriched: true,
      price: { amount: '247', currency: 'USD' },
      carbon: { kgCo2e: 180, label: 'low', estimated: true },
      score: 86,
      badges: ['Nonstop'],
      explanation: 'Also nonstop and low-carbon, but a late-evening departure and a higher fare.'
    },
    {
      id: 'den-bos-ua-1940',
      airline: 'United Airlines',
      flightNumbers: ['UA 1940', 'UA 3802'],
      departureAirport: 'DEN',
      arrivalAirport: 'BOS',
      departureTime: '09:49',
      arrivalTime: '15:25',
      durationMinutes: 336,
      stops: 1,
      priceBand: 'medium',
      enriched: false,
      price: null,
      carbon: null,
      score: 52,
      badges: ['Earliest'],
      explanation:
        "Skipped confirmation — a connection makes it weaker on carbon, so it wasn't worth a paid lookup."
    },
    {
      id: 'den-bos-ua-7944',
      airline: 'United Airlines',
      flightNumbers: ['UA 7944', 'UA 3642'],
      departureAirport: 'DEN',
      arrivalAirport: 'BOS',
      departureTime: '13:28',
      arrivalTime: '19:41',
      durationMinutes: 373,
      stops: 1,
      priceBand: 'high',
      enriched: false,
      price: null,
      carbon: null,
      score: 9,
      badges: [],
      explanation: 'Lowest match — a connection and a high fare band. Not worth confirming.'
    }
  ]
};

// Fail fast: a malformed fixture should blow up at module load, not in a test.
StructuredResponseSchema.parse(DEN_BOS_RESPONSE);

/**
 * A realistic event stream for the DEN→BOS demo. Step money is ATOMIC
 * micro-USDC strings; the `done` payload carries FORMATTED USD strings.
 *   - search_flights: paid 10000 micro ($0.01)
 *   - enrich_offers ×2: paid 40000 micro ($0.04)
 * Live accumulation (10000 + 40000 = 50000 → $0.05) equals
 * `done.payment.spent` ("$0.05").
 */
export const DEN_BOS_FIXTURE: AgentEvent[] = [
  {
    type: 'step',
    stepNumber: 1,
    toolCalls: ['search_flights'],
    toolResults: [{ tool: 'search_flights', status: 'ok', paidMicroUsdc: '10000' }],
    totalTokens: 642,
    text: 'Searching DEN→BOS for July 12 morning departures so I have candidates to compare.'
  },
  {
    type: 'step',
    stepNumber: 2,
    toolCalls: ['enrich_offers'],
    toolResults: [{ tool: 'enrich_offers', status: 'ok', paidMicroUsdc: '40000', count: 2 }],
    totalTokens: 1184,
    text: 'Confirming the two nonstops — low carbon matters most, and two of four fits the allowance.'
  },
  {
    type: 'done',
    response: DEN_BOS_RESPONSE
  }
];
