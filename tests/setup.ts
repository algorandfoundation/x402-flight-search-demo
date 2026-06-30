/**
 * Global test setup. Keeps the offline gate hermetic: force the deterministic
 * mock provider so the suite never reaches the live Duffel API, even if a
 * developer has DUFFEL_TEST_TOKEN exported in their shell. Tests that exercise
 * the Duffel path inject a DuffelProvider with a stubbed fetch instead.
 */
process.env.FLIGHT_PROVIDER = 'mock';
