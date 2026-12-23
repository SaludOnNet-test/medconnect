import { describe, it, expect } from 'vitest';
import { buildLandingTitle, buildLandingDescription } from '../../src/lib/landingMetadata.js';
import { SPECIALTY_MAP } from '../../src/lib/seoData.js';
import { getLocalContent } from '../../src/lib/landingLocalContent.js';

const gine = SPECIALTY_MAP.ginecologia;
const otorrino = SPECIALTY_MAP.otorrinolaringologia;

describe('landing title', () => {
  it('leads with the real consultation price, not the priority fee', () => {
    const title = buildLandingTitle({ specialty: gine, city: 'Málaga', minPrice: 34 });
    expect(title).toContain('consulta desde 34 €');
    expect(title).not.toContain('€4');
  });

  it('drops the brand suffix when the title would pass ~60 characters', () => {
    const long = buildLandingTitle({ specialty: otorrino, city: 'Barcelona', minPrice: 33 });
    expect(long).not.toContain('Med Connect');
    const short = buildLandingTitle({ specialty: gine, city: 'Bilbao', minPrice: null });
    expect(short).toBe('Ginecólogos en Bilbao — Cita en 24-72h | Med Connect');
  });
});

describe('landing description', () => {
  it('puts the price first and explains the insurance fee', () => {
    const d = buildLandingDescription({ specialty: gine, city: 'Málaga', clinicCount: 14, minPrice: 34 });
    expect(d.startsWith('Consulta privada de ginecología en Málaga desde 34 € en 14 centros')).toBe(true);
    expect(d).toContain('tarifa de prioridad desde 4 €');
  });

  it('falls back to the specialty copy without a price', () => {
    const d = buildLandingDescription({ specialty: gine, city: 'Bilbao', clinicCount: 1, minPrice: null });
    expect(d.startsWith(gine.shortDesc('Bilbao'))).toBe(true);
  });
});

describe('local content batch 2026-12-23', () => {
  it.each(['ginecologia/malaga', 'oftalmologia/barcelona', 'oftalmologia/cordoba', 'psicologia/valencia', 'psicologia/madrid'])(
    '%s has intro, hospitals, price note and 3 FAQs',
    (key) => {
      const [s, c] = key.split('/');
      const lc = getLocalContent(s, c);
      expect(lc.localIntro).toHaveLength(2);
      expect(lc.hospitalReferences.length).toBeGreaterThanOrEqual(3);
      expect(lc.localPriceNote).toMatch(/€/);
      expect(lc.cityFaqs).toHaveLength(3);
    },
  );
});
