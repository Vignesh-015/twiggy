import { CITIES, CUISINES, type City, type Cuisine } from './constants.js';

const CITY_ALIASES: Record<string, City> = {
  bengaluru: 'Bengaluru',
  bangalore: 'Bengaluru',
  mumbai: 'Mumbai',
  bombay: 'Mumbai',
  delhi: 'Delhi',
  'new delhi': 'Delhi',
  hyderabad: 'Hyderabad',
  pune: 'Pune',
  chennai: 'Chennai',
  madras: 'Chennai',
};

const CUISINE_BY_KEY: Record<string, Cuisine> = Object.fromEntries(
  CUISINES.map((c) => [normalizeWhitespaceLower(c), c]),
) as Record<string, Cuisine>;

export function normalizeWhitespaceLower(value: string): string {
  return value.trim().replace(/\s+/g, ' ').toLowerCase();
}

/**
 * Normalizes a city name ignoring case and surrounding/extra spaces.
 * Accepts common aliases: "Bangalore" -> "Bengaluru", "Bombay" -> "Mumbai",
 * "New Delhi" -> "Delhi", "Madras" -> "Chennai".
 * Returns null for unknown cities.
 */
export function normalizeCityInput(raw: string): City | null {
  const key = normalizeWhitespaceLower(raw);
  if (!key) return null;
  return CITY_ALIASES[key] ?? null;
}

/**
 * Returns true if the input equals "all" ignoring case and surrounding spaces.
 */
export function isAllCitiesQuery(raw: string): boolean {
  return normalizeWhitespaceLower(raw) === 'all';
}

/**
 * Normalizes a cuisine name ignoring case and surrounding/extra spaces.
 * Returns null if it does not match a known catalog cuisine.
 */
export function normalizeCuisineInput(raw: string): Cuisine | null {
  const key = normalizeWhitespaceLower(raw);
  if (!key) return null;
  return CUISINE_BY_KEY[key] ?? null;
}

export function getSupportedCitiesMessage(): string {
  return `Unsupported city. Supported cities: ${CITIES.join(', ')} (aliases: Bangalore, Bombay, New Delhi, Madras).`;
}

export function getSupportedCuisinesList(): readonly Cuisine[] {
  return CUISINES;
}

