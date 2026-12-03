import { describe, it, expect, vi, beforeEach } from 'vitest';
import { isWithinFetchWindow, isRecordFresh } from '@/utils/holidayService';

describe('holidayService helpers', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('membatasi fetch API eksternal maksimal 2 tahun (tahun ini & tahun depan)', () => {
    const refYear = 2026;
    expect(isWithinFetchWindow(2025, refYear)).toBe(false);
    expect(isWithinFetchWindow(2026, refYear)).toBe(true);
    expect(isWithinFetchWindow(2027, refYear)).toBe(true);
    expect(isWithinFetchWindow(2028, refYear)).toBe(false);
  });

  it('menganggap cache database fresh jika berumur kurang dari 1 tahun', () => {
    const now = new Date('2026-12-03T00:00:00Z').getTime();
    const sixMonthsAgo = new Date('2026-06-03T00:00:00Z').toISOString();
    const overOneYearAgo = new Date('2025-11-01T00:00:00Z').toISOString();

    expect(isRecordFresh(sixMonthsAgo, now)).toBe(true);
    expect(isRecordFresh(overOneYearAgo, now)).toBe(false);
    expect(isRecordFresh(null, now)).toBe(false);
  });
});
