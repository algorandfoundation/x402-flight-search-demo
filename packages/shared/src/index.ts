export type FlightSearchQuery = {
  origin: string;
  destination: string;
  departureDate: string;
  passengers?: number;
};

export type PaymentRequirements = {
  price: string;
  network: string;
  asset: string;
  payTo: string;
  facilitator: string;
};

export type FlightSearchResult = {
  summary: string;
  flights: unknown[];
};
