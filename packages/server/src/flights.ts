// Throwaway stub types (replaced in a later phase; do not build on this).
type FlightSearchQuery = {
  origin: string;
  destination: string;
  departureDate: string;
  passengers?: number;
};
type FlightSearchResult = {
  summary: string;
  flights: unknown[];
};

export async function searchFlights(query: FlightSearchQuery): Promise<FlightSearchResult> {
  // TODO: Replace with a real provider integration.
  return {
    summary: `Flight search provider stub for ${query.origin} to ${query.destination}.`,
    flights: []
  };
}
