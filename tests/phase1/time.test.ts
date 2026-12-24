import { describe, expect, it } from 'vitest';
import {
  getIstMinutesSinceMidnight,
  isRestaurantOpenNow,
  isWithinOpenHours,
  parseOpenHours,
} from '../../src/shared/time.js';

describe('IST open hours with injectable clock', () => {
  it('converts UTC timestamps to IST minutes correctly', () => {
    // 2026-12-24T08:30:00Z == 14:00 IST
    const date = new Date('2026-12-24T08:30:00.000Z');
    expect(getIstMinutesSinceMidnight(date)).toBe(14 * 60);
  });

  it('evaluates daytime windows (10:00-23:00 IST)', () => {
    // 04:29Z == 09:59 IST (closed)
    expect(isWithinOpenHours('10:00-23:00', () => new Date('2026-12-24T04:29:00.000Z'))).toBe(false);
    // 04:30Z == 10:00 IST (open)
    expect(isWithinOpenHours('10:00-23:00', () => new Date('2026-12-24T04:30:00.000Z'))).toBe(true);
    // 17:29Z == 22:59 IST (open)
    expect(isWithinOpenHours('10:00-23:00', () => new Date('2026-12-24T17:29:00.000Z'))).toBe(true);
    // 17:30Z == 23:00 IST (closed)
    expect(isWithinOpenHours('10:00-23:00', () => new Date('2026-12-24T17:30:00.000Z'))).toBe(false);
  });

  it('evaluates overnight windows (18:00-02:00 IST)', () => {
    // 08:39Z == 14:09 IST (closed)
    expect(isWithinOpenHours('18:00-02:00', () => new Date('2026-12-24T08:39:00.000Z'))).toBe(false);
    // 12:30Z == 18:00 IST (open)
    expect(isWithinOpenHours('18:00-02:00', () => new Date('2026-12-24T12:30:00.000Z'))).toBe(true);
    // 19:30Z == 01:00 IST next day (open)
    expect(isWithinOpenHours('18:00-02:00', () => new Date('2026-12-24T19:30:00.000Z'))).toBe(true);
    // 20:30Z == 02:00 IST next day (closed)
    expect(isWithinOpenHours('18:00-02:00', () => new Date('2026-12-24T20:30:00.000Z'))).toBe(false);
  });

  it('requires both is_open=true and open_hours match', () => {
    const noonIst = () => new Date('2026-12-24T06:30:00.000Z'); // 12:00 IST
    expect(isRestaurantOpenNow({ is_open: false, open_hours: '10:00-23:00' }, noonIst)).toBe(false);
    expect(isRestaurantOpenNow({ is_open: true, open_hours: '10:00-23:00' }, noonIst)).toBe(true);
    expect(isRestaurantOpenNow({ is_open: true, open_hours: '18:00-02:00' }, noonIst)).toBe(false);
  });

  it('fails closed on malformed open_hours', () => {
    expect(parseOpenHours('always')).toBeNull();
    expect(isWithinOpenHours('25:00-26:00', () => new Date('2026-12-24T06:30:00.000Z'))).toBe(false);
  });
});

