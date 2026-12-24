import { OPEN_HOURS_REGEX } from './dataset-schemas.js';

export type Clock = () => Date;

export const systemClock: Clock = () => new Date();

export interface ParsedOpenHours {
  openMinutes: number;
  closeMinutes: number;
  crossesMidnight: boolean;
}

/**
 * Parses an "HH:MM-HH:MM" string into minutes since midnight.
 * Returns null if the format is invalid so callers can fail closed.
 */
export function parseOpenHours(openHours: string): ParsedOpenHours | null {
  const match = OPEN_HOURS_REGEX.exec(openHours.trim());
  if (!match) {
    return null;
  }

  const openHour = Number(match[1]);
  const openMin = Number(match[2]);
  const closeHour = Number(match[3]);
  const closeMin = Number(match[4]);

  const openMinutes = openHour * 60 + openMin;
  const closeMinutes = closeHour * 60 + closeMin;

  return {
    openMinutes,
    closeMinutes,
    crossesMidnight: closeMinutes <= openMinutes,
  };
}

/**
 * Returns the current hour and minute in Asia/Kolkata (IST, UTC+05:30).
 */
export function getIstMinutesSinceMidnight(date: Date): number {
  const formatter = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  const parts = formatter.formatToParts(date);
  const hour = Number(parts.find((p) => p.type === 'hour')?.value ?? '0');
  const minute = Number(parts.find((p) => p.type === 'minute')?.value ?? '0');
  return (hour % 24) * 60 + minute;
}

/**
 * Returns true if the given time (in IST) falls within [open, close).
 * Handles overnight ranges like "18:00-02:00". Fails closed on bad input.
 */
export function isWithinOpenHours(
  openHours: string,
  clock: Clock = systemClock,
): boolean {
  const parsed = parseOpenHours(openHours);
  if (!parsed) {
    return false;
  }

  const nowMinutes = getIstMinutesSinceMidnight(clock());

  if (!parsed.crossesMidnight) {
    return nowMinutes >= parsed.openMinutes && nowMinutes < parsed.closeMinutes;
  }

  // Overnight window (e.g. 18:00-02:00): open from 18:00..23:59 or 00:00..01:59
  // Special case: openMinutes === closeMinutes means 24h open.
  if (parsed.openMinutes === parsed.closeMinutes) {
    return true;
  }

  return nowMinutes >= parsed.openMinutes || nowMinutes < parsed.closeMinutes;
}

/**
 * A restaurant can accept orders only when its DB flag `is_open` is true
 * AND the current IST time falls within its `open_hours`.
 */
export function isRestaurantOpenNow(
  restaurant: { is_open: boolean; open_hours: string },
  clock: Clock = systemClock,
): boolean {
  if (!restaurant.is_open) {
    return false;
  }
  return isWithinOpenHours(restaurant.open_hours, clock);
}

