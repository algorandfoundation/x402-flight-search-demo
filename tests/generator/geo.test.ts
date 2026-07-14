import { describe, expect, it } from 'vitest';
import { haversineKm } from '@x402-flight-scaffold/generator';

describe('geo: haversineKm', () => {
  it('matches the known DEN<->BOS great-circle distance within 2%', () => {
    const expected = 2834; // km
    const d = haversineKm('DEN', 'BOS');
    expect(Math.abs(d - expected) / expected).toBeLessThanOrEqual(0.02);
  });

  it('is symmetric', () => {
    const ab = haversineKm('DEN', 'BOS');
    const ba = haversineKm('BOS', 'DEN');
    // Symmetric up to floating point noise.
    expect(Math.abs(ab - ba)).toBeLessThan(1e-6);
  });

  it('throws on an unknown IATA code', () => {
    expect(() => haversineKm('ZZZ', 'BOS')).toThrow();
    expect(() => haversineKm('DEN', 'ZZZ')).toThrow();
  });
});
