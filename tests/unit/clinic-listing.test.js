import { describe, it, expect } from 'vitest';
import { listedClinicCondition, isClinicClosed, CLOSED_PARTNERSHIP_STATUS } from '@/lib/clinicListing';

describe('clinicListing', () => {
  it('builds an aliased predicate that excludes closed clinics', () => {
    expect(listedClinicCondition('c')).toBe("(c.partnership_status IS NULL OR c.partnership_status <> 'closed')");
  });
  it('builds an unaliased predicate', () => {
    expect(listedClinicCondition(null)).toBe("(partnership_status IS NULL OR partnership_status <> 'closed')");
  });
  it('detects closed clinics only', () => {
    expect(isClinicClosed(CLOSED_PARTNERSHIP_STATUS)).toBe(true);
    expect(isClinicClosed('rejected')).toBe(false);
    expect(isClinicClosed(null)).toBe(false);
  });
});
