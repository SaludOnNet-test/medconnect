/**
 * landingMetadata.js — <title> and meta description for the
 * /especialistas/[especialidad]/[ciudad] landings.
 *
 * 2026-12-23: GSC (21-nov → 20-dic) showed these landings at a 0.3 % CTR.
 * The old title led with "desde €4", which is the Med Connect priority
 * fee, not the price of the consultation; searchers comparing private
 * prices read it as a bait price. The title now leads with the cheapest
 * real consultation in the city (from the SaludOnNet catalogue, synced
 * monthly), and the description explains the priority fee for patients
 * who have insurance.
 *
 * Google truncates titles around 60 characters, so the brand suffix is
 * only appended when it fits.
 */

const TITLE_SOFT_LIMIT = 60;
const BRAND_SUFFIX = ' | Med Connect';

export function buildLandingTitle({ specialty, city, minPrice }) {
  const base = minPrice
    ? `${specialty.plural} en ${city}: consulta desde ${minPrice} € · Cita en 24-72h`
    : `${specialty.plural} en ${city} — Cita en 24-72h`;
  return base.length + BRAND_SUFFIX.length <= TITLE_SOFT_LIMIT ? `${base}${BRAND_SUFFIX}` : base;
}

export function buildLandingDescription({ specialty, city, clinicCount, minPrice }) {
  const centres = clinicCount && clinicCount >= 3 ? ` en ${clinicCount} centros` : '';
  const insuranceAndRefund = '¿Tienes seguro? Úsalo con una tarifa de prioridad desde 4 €. Reembolso íntegro si no encontramos hueco.';
  // Google shows ~155 characters: lead with the price when there is one.
  if (minPrice) {
    return `Consulta privada de ${specialty.articleName} en ${city} desde ${minPrice} €${centres}, con cita en 24-72h. ${insuranceAndRefund}`;
  }
  return `${specialty.shortDesc(city)} ${insuranceAndRefund}`;
}

export function buildLandingTitleAndDescription({ specialty, city, clinicCount, minPrice }) {
  return {
    title: buildLandingTitle({ specialty, city, minPrice }),
    description: buildLandingDescription({ specialty, city, clinicCount, minPrice }),
  };
}
