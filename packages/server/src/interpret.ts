import type { FlightSearchQuery } from '@x402-flight-scaffold/shared';

export async function interpretMessage(_message: string): Promise<FlightSearchQuery> {
  // TODO: Replace with Vercel AI SDK structured output.
  // The model should resolve cities to IATA codes and return a complete FlightSearchQuery.
  return {
    origin: 'DEN',
    destination: 'BOS',
    departureDate: '2026-07-12',
    passengers: 1
  };
}
