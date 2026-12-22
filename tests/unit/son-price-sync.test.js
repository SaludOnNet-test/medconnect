import { describe, it, expect } from 'vitest';
import { computeSyncPlan, parseProviderId, SYNC_NOTE_MARKER, MIN_SON_PROVIDERS, MIN_SON_PRICES } from '../../scripts/lib/son-price-sync.mjs';

// Pad SON with filler providers so the sanity floors pass.
function filler() {
  const sonPrices = [];
  const sonProducts = [];
  for (let i = 0; i < MIN_SON_PRICES; i += 1) {
    const pid = 100000 + (i % MIN_SON_PROVIDERS);
    sonPrices.push({ ProviderId: `clon-${pid}`, ServiceForSaleId: `s-${i}`, Price: 10 });
  }
  for (let i = 0; i < MIN_SON_PROVIDERS; i += 1) sonProducts.push({ ProviderId: `clon-${100000 + i}`, ProcedureId: 'x' });
  return { sonPrices, sonProducts };
}

describe('son-price-sync', () => {
  it('parses provider ids', () => {
    expect(parseProviderId('clon-1227')).toBe(1227);
    expect(parseProviderId('abc')).toBe(null);
  });

  it('updates, removes, inserts, closes and reopens', () => {
    const { sonPrices, sonProducts } = filler();
    sonPrices.push(
      { ProviderId: 'clon-1', ServiceForSaleId: 'a', Price: 51 },
      { ProviderId: 'clon-1', ServiceForSaleId: 'b', Price: 30 },
      { ProviderId: 'clon-1', ServiceForSaleId: 'pack-9', Price: 99 },
      { ProviderId: 'clon-3', ServiceForSaleId: 'z', Price: 20 },
    );
    sonProducts.push(
      { ProviderId: 'clon-1', ProcedureId: 'a', ProcedureName: 'A' },
      { ProviderId: 'clon-1', PackId: 'pack-9', PackName: 'Pack 9', SpecialtyId: 'orl', SpecialtyName: 'ORL' },
      { ProviderId: 'clon-3', ProcedureId: 'z' },
    );
    const clinics = [
      { id: 1, son_id: 1, partnership_status: 'pending' },
      { id: 2, son_id: 2, partnership_status: 'pending' },
      { id: 3, son_id: 3, partnership_status: 'closed', partnership_notes: `${SYNC_NOTE_MARKER} old` },
      { id: 4, son_id: 4, partnership_status: 'closed', partnership_notes: 'manual' },
      ...Array.from({ length: 20 }, (_, i) => ({ id: 100000 + i, son_id: 100000 + i, partnership_status: 'pending' })),
    ];
    const procedures = [
      { clinic_id: 1, procedure_slug: 'a', price: 46 },
      { clinic_id: 1, procedure_slug: 'b', price: 30 },
      { clinic_id: 1, procedure_slug: 'gone', price: 10 },
      { clinic_id: 2, procedure_slug: 'q', price: 10 },
    ];
    const plan = computeSyncPlan({ sonPrices, sonProducts, clinics, procedures });
    expect(plan.errors).toEqual([]);
    expect(plan.priceUpdates).toEqual([{ clinicId: 1, slug: 'a', oldPrice: 46, newPrice: 51 }]);
    expect(plan.removals.map((r) => r.slug)).toEqual(['gone']); // clinic 2 is being closed, its rows stay
    expect(plan.inserts).toEqual([{ clinicId: 1, slug: 'pack-9', name: 'Pack 9', specialtySlug: 'orl', specialtyName: 'ORL', price: 99 }]);
    expect(plan.toClose.map((c) => c.id)).toEqual([2]);
    expect(plan.toReopen.map((c) => c.id)).toEqual([3]); // 4 was closed by hand: stays closed
  });

  it('aborts on a partial SON read', () => {
    const plan = computeSyncPlan({
      sonPrices: [{ ProviderId: 'clon-1', ServiceForSaleId: 'a', Price: 1 }],
      sonProducts: [{ ProviderId: 'clon-1', ProcedureId: 'a' }],
      clinics: [{ id: 1, son_id: 1, partnership_status: 'pending' }],
      procedures: [],
    });
    expect(plan.errors.length).toBeGreaterThan(0);
  });

  it('refuses to close too many clinics at once', () => {
    const { sonPrices, sonProducts } = filler();
    const clinics = Array.from({ length: 10 }, (_, i) => ({ id: i + 1, son_id: i + 1, partnership_status: 'pending' }));
    const plan = computeSyncPlan({ sonPrices, sonProducts, clinics, procedures: [] });
    expect(plan.errors.some((e) => e.includes('Would close'))).toBe(true);
  });

  it('updates renamed clinics from SON', () => {
    const { sonPrices, sonProducts } = filler();
    sonPrices.push({ ProviderId: 'clon-548', ServiceForSaleId: 'g', Price: 62, ProviderName: 'Innova Fertility', Address: 'Calle Colón de Larreategui, 47' });
    sonProducts.push({ ProviderId: 'clon-548', ProcedureId: 'g' });
    const clinics = [
      { id: 548, son_id: 548, name: 'Clínica Ginecológica Elcano', address: 'Calle Colón de Larreategui, 47', partnership_status: 'pending' },
      ...Array.from({ length: 20 }, (_, i) => ({ id: 100000 + i, son_id: 100000 + i, partnership_status: 'pending' })),
    ];
    const plan = computeSyncPlan({ sonPrices, sonProducts, clinics, procedures: [] });
    expect(plan.detailUpdates).toEqual([{ id: 548, oldName: 'Clínica Ginecológica Elcano', name: 'Innova Fertility', address: null }]);
  });
});
