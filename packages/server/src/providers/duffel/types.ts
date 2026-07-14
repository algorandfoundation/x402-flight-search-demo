/**
 * Minimal TypeScript shapes for the subset of the Duffel offer schema this demo
 * reads (offer search / shopping). Not exhaustive — just the fields the mapper
 * and client touch. See https://duffel.com/docs/api/v2/offers.
 */

export interface DuffelCarrier {
  iata_code: string;
  name: string;
}

export interface DuffelPlace {
  iata_code: string;
  name?: string;
}

export interface DuffelSegment {
  departing_at: string; // ISO 8601, no offset (naive local), e.g. "2026-07-30T22:27:00"
  arriving_at: string;
  marketing_carrier: DuffelCarrier;
  marketing_carrier_flight_number: string; // may have leading zeros, e.g. "0117"
  operating_carrier?: DuffelCarrier;
  distance?: string | null; // km as a string; OFTEN null in test data
  duration?: string | null; // ISO 8601 PT#H#M
}

export interface DuffelSlice {
  origin: DuffelPlace;
  destination: DuffelPlace;
  duration: string; // ISO 8601 PT#H#M (whole-slice, includes layovers)
  segments: DuffelSegment[];
}

export interface DuffelOffer {
  id: string; // opaque, e.g. "off_..."
  owner: DuffelCarrier;
  total_amount: string; // decimal string, e.g. "124.94"
  total_currency: string; // ISO 4217, e.g. "USD"
  total_emissions_kg?: string | null; // present but implausible in test mode — unused
  slices: DuffelSlice[];
  expires_at?: string; // ISO 8601; offers expire (drives cache TTL)
  live_mode?: boolean;
}

export interface DuffelOfferRequestResponse {
  data?: { offers?: DuffelOffer[] };
}
