import { describe, it, expect } from 'vitest';
import { generateSlotsForClinic, isHoliday } from '@/lib/slot-validation';

describe('no-sale days (24-dic, 31-dic, 5-ene)', () => {
  it('treats them as holidays in every city and year', () => {
    for (const d of ['2026-12-24', '2026-12-31', '2027-01-05', '2027-12-24']) {
      expect(isHoliday(d, 'Bilbao')).toBe(true);
      expect(isHoliday(d)).toBe(true);
    }
    expect(isHoliday('2026-12-23', 'Bilbao')).toBe(false);
  });

  it('never generates slots on those days (fallback and real schedules)', () => {
    const now = new Date('2026-12-21T08:00:00+01:00');
    const schedules = [0, 1, 2, 3, 4].map((d) => ({ day_of_week: d, start_time: '10:00', end_time: '13:30', is_available: true }));
    for (let id = 1; id <= 200; id += 1) {
      for (const sch of [[], schedules]) {
        const { slots } = generateSlotsForClinic(id, sch, { city: 'Madrid', now });
        for (const s of slots) expect(['12-24', '12-31', '01-05']).not.toContain(s.date.slice(5));
      }
    }
  });
});
