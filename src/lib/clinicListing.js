// Clinic listing status.
//
// `clinics.partnership_status = 'closed'` marks a clinic that must disappear
// from MedConnect entirely: no search result, no landing count, no slots and
// no new bookings. Used when a centre shuts down or is unpublished from
// SaludOnNet (e.g. Clínica Cellosa, closed 2026-10-26).
//
// Admin / ops queries deliberately do NOT apply this filter, so existing
// bookings and cases for a closed clinic stay visible to the team.

export const CLOSED_PARTNERSHIP_STATUS = 'closed';

/** SQL predicate that keeps only listed (not closed) clinics. */
export function listedClinicCondition(alias = 'c') {
  const col = alias ? `${alias}.partnership_status` : 'partnership_status';
  return `(${col} IS NULL OR ${col} <> '${CLOSED_PARTNERSHIP_STATUS}')`;
}

export function isClinicClosed(partnershipStatus) {
  return partnershipStatus === CLOSED_PARTNERSHIP_STATUS;
}
