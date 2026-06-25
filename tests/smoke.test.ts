import { describe, expect, it } from 'vitest';
import { SearchToolInputSchema } from '@x402-flight-scaffold/shared';

describe('smoke', () => {
  it('is wired up', () => {
    expect(true).toBe(true);
  });

  it('resolves the shared workspace alias and parses a schema', () => {
    const input = SearchToolInputSchema.parse({
      searchIntentId: 'intent_smoke',
      message: 'Find a one-way flight from Denver to Boston on July 12',
      constraints: {
        origin: 'DEN',
        destination: 'BOS',
        departureDate: '2026-07-12',
        tripType: 'one-way',
        preferredDepartureWindow: 'early_morning',
        maxStops: 2,
        priorities: ['carbon', 'price', 'departure_time']
      }
    });
    expect(input.constraints.origin).toBe('DEN');
  });
});
