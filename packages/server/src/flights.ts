import type { FlightSearchQuery, FlightSearchResult } from '@x402-flight-scaffold/shared';

export async function searchFlights(query: FlightSearchQuery): Promise<FlightSearchResult> {
  // TODO: Replace with a real provider integration.
  return {
    summary: `Flight search provider stub for ${query.origin} to ${query.destination}.`,
    flights: []
  };
}
