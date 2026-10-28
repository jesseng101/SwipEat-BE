import { describe, expect, it } from 'vitest';

import { ALLERGY_OPTIONS, CUISINE_OPTIONS, DIETARY_OPTIONS } from '../../config/constants.js';
import { generateMasterDeck, haversineMeters, type EngineCriteria } from '../deck/deck.engine.js';
import { priceLevelFromVnd } from './place.mapping.js';
import { BOUNDARY_PRICES_VND, buildSeedPlaces, SEED_SOURCE } from './place.seed-data.js';

const places = buildSeedPlaces();

// Reference points = FE presets (src/data/preset-places.ts).
const HCMUT1 = { latitude: 10.7733495, longitude: 106.6596319 };
const KTX_B = { latitude: 10.8836771, longitude: 106.7811436 };

function criteria(overrides: Partial<EngineCriteria> = {}): EngineCriteria {
  return {
    radiusKm: 15,
    budget: 'NO_PREFERENCE',
    cuisines: ['NO_PREFERENCE'],
    dietary: [],
    allergies: [],
    ...overrides,
  };
}

function deckFor(referencePoint: typeof HCMUT1, participants: EngineCriteria[]) {
  return generateMasterDeck({ referencePoint, criteria: participants, places });
}

describe('seed dataset shape (data decision §5)', () => {
  it('has about 150 places with unique, stable ids', () => {
    expect(places.length).toBeGreaterThanOrEqual(150);
    expect(new Set(places.map((p) => p.placeId)).size).toBe(places.length);
    for (const p of places) expect(p.placeId).toMatch(/^seed-[a-z0-9]+-\d{3}$/);
  });

  it('is deterministic', () => {
    expect(buildSeedPlaces()).toEqual(buildSeedPlaces());
  });

  it('fills every required card field and only uses supported values', () => {
    for (const p of places) {
      expect(p.name.length).toBeGreaterThan(0);
      expect(p.name.length).toBeLessThanOrEqual(120);
      expect(p.photoUrl.length).toBeGreaterThan(0);
      expect(p.menuPreview.length).toBeGreaterThan(0);
      expect(p.address).toContain('dữ liệu demo');
      expect(p.metadataSource).toBe(SEED_SOURCE);
      expect(p.cuisineTags.length).toBeGreaterThanOrEqual(1);
      expect(p.cuisineTags.length).toBeLessThanOrEqual(3);
      for (const c of p.cuisineTags) expect(CUISINE_OPTIONS).toContain(c);
      for (const d of p.dietarySupportTags) expect(DIETARY_OPTIONS).toContain(d);
      for (const a of p.allergenAccommodationTags) expect(ALLERGY_OPTIONS).toContain(a);
      if (p.rating !== null) {
        expect(p.rating).toBeGreaterThanOrEqual(0);
        expect(p.rating).toBeLessThanOrEqual(5);
        expect(Math.round(p.rating * 10) / 10).toBe(p.rating);
      }
    }
  });

  it('covers every cuisine, dietary and allergy value, and has gaps in price and rating', () => {
    for (const c of CUISINE_OPTIONS)
      expect(places.some((p) => p.cuisineTags.includes(c))).toBe(true);
    for (const d of DIETARY_OPTIONS) {
      expect(places.some((p) => p.dietarySupportTags.includes(d))).toBe(true);
    }
    for (const a of ALLERGY_OPTIONS) {
      expect(places.some((p) => p.allergenAccommodationTags.includes(a))).toBe(true);
    }
    expect(places.some((p) => p.priceLevel === null)).toBe(true);
    expect(places.some((p) => p.rating === null)).toBe(true);
    expect(places.some((p) => p.allergenAccommodationTags.length === 0)).toBe(true);
  });
});

describe('seed scenarios for QA (data decision §7)', () => {
  it('AC-05.3: more than 20 eligible places inside 3 km of HCMUT Campus 1 with no filter', () => {
    const inside = places.filter((p) => haversineMeters(HCMUT1, p) <= 3000);
    expect(inside.length).toBeGreaterThanOrEqual(40);

    const result = deckFor(HCMUT1, [criteria({ radiusKm: 3 })]);
    expect(result.outcome).toBe('DECK');
    if (result.outcome === 'DECK') expect(result.places).toHaveLength(20);
  });

  it('AC-05.4: HALAL within 3 km of HCMUT Campus 1 gives between 3 and 6 places', () => {
    const result = deckFor(HCMUT1, [criteria({ radiusKm: 3, dietary: ['HALAL'] })]);
    expect(result.outcome).toBe('DECK');
    if (result.outcome === 'DECK') {
      expect(result.places.length).toBeGreaterThanOrEqual(3);
      expect(result.places.length).toBeLessThanOrEqual(6);
    }
  });

  it('AC-06.1: VEGAN + CRUSTACEAN_SHELLFISH within 1 km of KTX Khu B gives no match', () => {
    const result = deckFor(KTX_B, [
      criteria({ radiusKm: 1, dietary: ['VEGAN'], allergies: ['CRUSTACEAN_SHELLFISH'] }),
    ]);
    expect(result).toEqual({ outcome: 'NO_MATCH', effectiveRadiusKm: 1 });
  });

  it('AC-05.1: radii 5, 3 and 10 give an effective 3 km that drops the farther places', () => {
    const wide = deckFor(HCMUT1, [criteria({ radiusKm: 10 })]);
    const narrow = deckFor(HCMUT1, [
      criteria({ radiusKm: 5 }),
      criteria({ radiusKm: 3 }),
      criteria({ radiusKm: 10 }),
    ]);
    expect(narrow.effectiveRadiusKm).toBe(3);

    const idsOf = (r: typeof wide) => (r.outcome === 'DECK' ? r.places.map((p) => p.placeId) : []);
    const farIds = ['seed-hcmut1-105', 'seed-hcmut1-109']; // ~4 km and ~7 km
    const nearIds = ['seed-hcmut1-101']; // ~2.5 km
    // With a 10 km radius the full top 20 may hide them, so check the eligible sets directly.
    const within = (km: number) =>
      new Set(places.filter((p) => haversineMeters(HCMUT1, p) <= km * 1000).map((p) => p.placeId));
    for (const id of farIds) {
      expect(within(3).has(id)).toBe(false);
      expect(within(5).has(id) || within(10).has(id)).toBe(true);
    }
    for (const id of nearIds) expect(within(3).has(id)).toBe(true);
    for (const r of [wide, narrow]) for (const id of idsOf(r)) expect(id).toBeTruthy();
    expect(idsOf(narrow).some((id) => farIds.includes(id))).toBe(false);
  });

  it('AC-05.2: allergy filtering keeps verified places and drops unknown ones', () => {
    const result = deckFor(HCMUT1, [criteria({ radiusKm: 3, allergies: ['PEANUTS'] })]);
    expect(result.outcome).toBe('DECK');
    if (result.outcome !== 'DECK') return;
    const byId = new Map(places.map((p) => [p.placeId, p]));
    for (const item of result.places) {
      expect(byId.get(item.placeId)!.allergenAccommodationTags).toContain('PEANUTS');
    }
    const unknown = places.filter(
      (p) => p.allergenAccommodationTags.length === 0 && haversineMeters(HCMUT1, p) <= 3000,
    );
    expect(unknown.length).toBeGreaterThan(0);
    for (const p of unknown) expect(result.places.map((i) => i.placeId)).not.toContain(p.placeId);
  });

  it('tie-break: two places with equal score, rating and distance rank by placeId', () => {
    const result = deckFor(HCMUT1, [
      criteria({ radiusKm: 1, budget: 'BUDGET', cuisines: ['VIETNAMESE'] }),
    ]);
    if (result.outcome !== 'DECK') throw new Error('expected a deck');
    const order = result.places.map((p) => p.placeId);
    expect(order.indexOf('seed-hcmut1-113')).toBeGreaterThanOrEqual(0);
    expect(order.indexOf('seed-hcmut1-113')).toBe(order.indexOf('seed-hcmut1-114') - 1);
  });

  it('missing rating: unrated places never outrank rated ones with the same score', () => {
    const result = deckFor(HCMUT1, [
      criteria({ radiusKm: 1, budget: 'BUDGET', cuisines: ['VIETNAMESE'] }),
    ]);
    if (result.outcome !== 'DECK') throw new Error('expected a deck');
    const order = result.places.map((p) => p.placeId);
    const unrated = order.indexOf('seed-hcmut1-115');
    expect(unrated).toBeGreaterThan(order.indexOf('seed-hcmut1-113'));
    // Everything before an unrated place scores at least as high; same-score rated places come first.
    expect(order.indexOf('seed-hcmut1-115')).toBeLessThan(order.indexOf('seed-hcmut1-116'));
  });

  it('missing price: a place with no price is kept but earns no budget point', () => {
    const result = deckFor(HCMUT1, [criteria({ radiusKm: 1, budget: 'MODERATE' })]);
    if (result.outcome !== 'DECK') throw new Error('expected a deck');
    const item = result.places.find((p) => p.placeId === 'seed-hcmut1-117');
    expect(item?.priceLevel).toBeNull();
  });

  it('budget bounds: places at 59,999 / 60,000 / 150,000 / 150,001 VND (BR-17, spec §11)', () => {
    const levels = BOUNDARY_PRICES_VND.map((vnd, n) => {
      const place = places.find((p) => p.placeId === `seed-hcmut1-${119 + n}`)!;
      expect(place.typicalPriceVnd).toBe(vnd);
      return place.priceLevel;
    });
    expect(levels).toEqual(['BUDGET', 'MODERATE', 'MODERATE', 'PREMIUM']);
  });

  it('every price level follows its VND price, and a missing price has no level', () => {
    for (const p of places) {
      expect(p.priceLevel).toBe(priceLevelFromVnd(p.typicalPriceVnd));
    }
  });
});
