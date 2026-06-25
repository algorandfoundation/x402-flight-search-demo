// Throwaway stub type (replaced in a later phase; do not build on this).
type FlightSearchQuery = {
  origin: string;
  destination: string;
  departureDate: string;
  passengers?: number;
};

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
