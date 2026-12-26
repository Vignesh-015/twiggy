import { describe, expect, it } from 'vitest';
import {
  isAllCitiesQuery,
  normalizeCityInput,
  normalizeCuisineInput,
} from '../../src/shared/catalog-match.js';

describe('case- and whitespace-insensitive city & cuisine matching', () => {
  it('normalizes canonical cities and aliases ignoring case and extra spaces', () => {
    expect(normalizeCityInput('  bengaluru  ')).toBe('Bengaluru');
    expect(normalizeCityInput('  bAnGaLoRe ')).toBe('Bengaluru');
    expect(normalizeCityInput('  BOMBAY  ')).toBe('Mumbai');
    expect(normalizeCityInput('mumbai')).toBe('Mumbai');
    expect(normalizeCityInput('  new   delhi  ')).toBe('Delhi');
    expect(normalizeCityInput('madras')).toBe('Chennai');
    expect(normalizeCityInput('  HYDERABAD ')).toBe('Hyderabad');
    expect(normalizeCityInput(' pUnE ')).toBe('Pune');
  });

  it('rejects unknown or empty cities', () => {
    expect(normalizeCityInput('Gotham')).toBeNull();
    expect(normalizeCityInput('London')).toBeNull();
    expect(normalizeCityInput('   ')).toBeNull();
  });

  it('handles "all" cities query ignoring case and spaces', () => {
    expect(isAllCitiesQuery('  ALL  ')).toBe(true);
    expect(isAllCitiesQuery('all')).toBe(true);
    expect(isAllCitiesQuery('Bengaluru')).toBe(false);
  });

  it('normalizes cuisines ignoring case and extra spaces', () => {
    expect(normalizeCuisineInput('  south   indian ')).toBe('South Indian');
    expect(normalizeCuisineInput('NORTH INDIAN')).toBe('North Indian');
    expect(normalizeCuisineInput('  biryani  ')).toBe('Biryani');
    expect(normalizeCuisineInput('street  food')).toBe('Street Food');
    expect(normalizeCuisineInput('italian')).toBeNull();
  });
});

