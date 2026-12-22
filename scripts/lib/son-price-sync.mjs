// Pure diff logic for the monthly SaludOnNet → MedConnect catalogue sync.
// No I/O here so it can be unit-tested; scripts/sync-son-prices.mjs does
// the reading and writing.
//
// Keys:
//   SON  ProductMaps.ProviderId = 'clon-<n>'   ↔  MC clinics.son_id = <n>
//   SON  ProductMaps.ServiceForSaleId          ↔  MC clinic_procedures.procedure_slug
//   Price source is ProductMaps.Price (rule from SON development, 2026-11-11).

export const SYNC_NOTE_MARKER = '[son-sync]';

// Sanity floors: if SON returns less than this we assume a partial read and
// abort instead of delisting half the network.
export const MIN_SON_PROVIDERS = 2000;
export const MIN_SON_PRICES = 25000;
// Never close more than this share of the currently listed clinics in one run.
export const MAX_DELIST_SHARE = 0.25;

export function parseProviderId(value) {
  const n = parseInt(String(value ?? '').replace(/^clon-/, ''), 10);
  return Number.isInteger(n) && n > 0 ? n : null;
}

const keyOf = (providerId, slug) => `${providerId}|${slug}`;
const samePrice = (a, b) => Math.abs(Number(a) - Number(b)) < 0.005;

/**
 * @param {object} input
 * @param {Array<{ProviderId:string, ServiceForSaleId:string, Price:number}>} input.sonPrices
 * @param {Array<{ProviderId:string, ProcedureId?:string, ProcedureName?:string, PackId?:string, PackName?:string, SpecialtyId?:string, SpecialtyName?:string}>} input.sonProducts
 * @param {Array<{id:number, son_id:number|null, name?:string, partnership_status:string|null, partnership_notes:string|null}>} input.clinics
 * @param {Array<{clinic_id:number, procedure_slug:string, price:number|null}>} input.procedures
 */
export function computeSyncPlan({ sonPrices, sonProducts, clinics, procedures }) {
  const sonPriceByKey = new Map();
  const sonSlugsByProvider = new Map();
  const sonInfoByProvider = new Map();
  const sonPricedProviders = new Set();
  for (const r of sonPrices) {
    const pid = parseProviderId(r.ProviderId);
    if (!pid || !r.ServiceForSaleId || r.Price == null) continue;
    sonPriceByKey.set(keyOf(pid, r.ServiceForSaleId), Number(r.Price));
    sonPricedProviders.add(pid);
    if (r.ProviderName && !sonInfoByProvider.has(pid)) {
      sonInfoByProvider.set(pid, { name: String(r.ProviderName).trim(), address: r.Address ? String(r.Address).trim() : null });
    }
    if (!sonSlugsByProvider.has(pid)) sonSlugsByProvider.set(pid, new Set());
    sonSlugsByProvider.get(pid).add(r.ServiceForSaleId);
  }

  const productByKey = new Map();
  const publishedProviders = new Set();
  for (const p of sonProducts) {
    const pid = parseProviderId(p.ProviderId);
    if (!pid) continue;
    publishedProviders.add(pid);
    const slug = p.PackId || p.ProcedureId;
    if (slug && !productByKey.has(keyOf(pid, slug))) productByKey.set(keyOf(pid, slug), p);
  }

  const errors = [];
  if (sonPricedProviders.size < MIN_SON_PROVIDERS) errors.push(`SON returned only ${sonPricedProviders.size} priced providers (< ${MIN_SON_PROVIDERS})`);
  if (sonPriceByKey.size < MIN_SON_PRICES) errors.push(`SON returned only ${sonPriceByKey.size} prices (< ${MIN_SON_PRICES})`);

  const sonIdByClinic = new Map(clinics.map((c) => [c.id, c.son_id ?? c.id]));

  // 1. Prices: update changed, delete gone (only for clinics still published).
  const priceUpdates = [];
  const removals = [];
  const mcKeys = new Set();
  const clinicsWithPrices = new Set();
  for (const row of procedures) {
    const sonId = sonIdByClinic.get(row.clinic_id);
    if (sonId == null) continue;
    const key = keyOf(sonId, row.procedure_slug);
    mcKeys.add(key);
    if (row.price != null) clinicsWithPrices.add(row.clinic_id);
    if (sonPriceByKey.has(key)) {
      const newPrice = sonPriceByKey.get(key);
      if (row.price == null || !samePrice(row.price, newPrice)) {
        priceUpdates.push({ clinicId: row.clinic_id, slug: row.procedure_slug, oldPrice: row.price, newPrice });
      }
    } else if (publishedProviders.has(sonId)) {
      removals.push({ clinicId: row.clinic_id, slug: row.procedure_slug, oldPrice: row.price });
    }
  }

  // 2. New services for clinics we already sell (no new clinics activated).
  const inserts = [];
  for (const clinicId of clinicsWithPrices) {
    const sonId = sonIdByClinic.get(clinicId);
    for (const slug of sonSlugsByProvider.get(sonId) || []) {
      const key = keyOf(sonId, slug);
      if (mcKeys.has(key)) continue;
      const price = sonPriceByKey.get(key);
      const p = productByKey.get(key) || {};
      inserts.push({
        clinicId,
        slug,
        name: p.PackName || p.ProcedureName || slug,
        specialtySlug: p.SpecialtyId || null,
        specialtyName: p.SpecialtyName || null,
        price,
      });
    }
  }

  // 3. Listing: close clinics no longer published in SON; reopen the ones
  //    this sync closed earlier if they come back.
  const toClose = [];
  const toReopen = [];
  let listedCount = 0;
  for (const c of clinics) {
    const sonId = c.son_id ?? c.id;
    const published = publishedProviders.has(sonId);
    if (c.partnership_status === 'closed') {
      if (published && String(c.partnership_notes || '').startsWith(SYNC_NOTE_MARKER)) toReopen.push(c);
    } else {
      listedCount += 1;
      if (!published) toClose.push(c);
    }
  }
  // 4. Name / address: SON is the source (e.g. a clinic renamed after a
  //    change of owner). Only listed clinics; blank SON values are ignored.
  const detailUpdates = [];
  for (const c of clinics) {
    if (c.partnership_status === 'closed') continue;
    const info = sonInfoByProvider.get(c.son_id ?? c.id);
    if (!info) continue;
    const name = info.name && info.name !== String(c.name || '').trim() ? info.name : null;
    const address = info.address && info.address !== String(c.address || '').trim() ? info.address : null;
    if (name || address) detailUpdates.push({ id: c.id, oldName: c.name, name, address });
  }

  if (listedCount > 0 && toClose.length / listedCount > MAX_DELIST_SHARE) {
    errors.push(`Would close ${toClose.length} of ${listedCount} listed clinics (> ${MAX_DELIST_SHARE * 100}%)`);
  }

  return {
    errors,
    priceUpdates,
    removals,
    inserts,
    toClose,
    toReopen,
    detailUpdates,
    stats: {
      sonPrices: sonPriceByKey.size,
      sonPricedProviders: sonPricedProviders.size,
      sonPublishedProviders: publishedProviders.size,
      mcPricedClinics: clinicsWithPrices.size,
      mcProcedureRows: procedures.length,
      listedClinics: listedCount,
    },
  };
}
