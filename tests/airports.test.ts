import { describe, expect, it } from 'vitest';
import {
  isSupportedAirport,
  supportedAirportCodes,
  supportedAirportsList,
  AIRPORTS
} from '@x402-flight-scaffold/shared';
import { haversineKm } from '@x402-flight-scaffold/generator';

describe('airports: supported network (single source of truth)', () => {
  it('includes the newly added Toronto / Berlin / Dublin', () => {
    expect(isSupportedAirport('YYZ')).toBe(true);
    expect(isSupportedAirport('BER')).toBe(true);
    expect(isSupportedAirport('DUB')).toBe(true);
    expect(AIRPORTS.YYZ.city).toBe('Toronto');
    expect(AIRPORTS.BER.city).toBe('Berlin');
    expect(AIRPORTS.DUB.city).toBe('Dublin');
  });

  it('rejects an off-network code', () => {
    expect(isSupportedAirport('HND')).toBe(false);
    expect(isSupportedAirport('')).toBe(false);
  });

  it('lists every supported airport as "City (CODE)"', () => {
    const list = supportedAirportsList();
    expect(list).toContain('Toronto (YYZ)');
    expect(list).toContain('Dublin (DUB)');
    expect(supportedAirportCodes()).toContain('DEN');
  });

  it('great-circle distance works for the new transatlantic + cross-border routes', () => {
    // JFK→DUB is a real transatlantic hop (~5,100 km); YYZ→BER ~6,500 km.
    expect(haversineKm('JFK', 'DUB')).toBeGreaterThan(4500);
    expect(haversineKm('JFK', 'DUB')).toBeLessThan(5600);
    expect(haversineKm('DEN', 'YYZ')).toBeGreaterThan(2000);
  });
});
