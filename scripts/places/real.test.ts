import { describe, expect, it } from 'vitest';

import {
  dietaryFromName,
  NO_MENU_TEXT,
  SOURCE_ESTIMATED,
  SOURCE_MENU,
  toRealPlaces,
} from './real.js';
import type { SeedPlaceDraft } from './seed.js';

const draft = (n: number, over: Partial<SeedPlaceDraft> = {}): SeedPlaceDraft => ({
  placeId: `seed-hcmut1-00${n}`,
  name: `Quán ${n}`,
  address: '1 Lý Thường Kiệt',
  latitude: 10.77,
  longitude: 106.66,
  cuisineTags: ['VIETNAMESE'],
  priceLevel: null,
  rating: 4.5,
  photoUrl: null,
  menuPreview: 'Cơm tấm',
  menuUrl: null,
  dietarySupportTags: ['VEGETARIAN'],
  allergenAccommodationTags: [],
  metadataSource: 'TEAM_SEED',
  todo: [],
  source: {
    name: 'shopeefood',
    id: String(n),
    url: `https://shopeefood.vn/ho-chi-minh/quan-${n}`,
    photoUrl: null,
    cuisines: [],
    categories: [],
    reviewCount: 50,
    nearestPreset: 'hcmut-1',
    distanceKm: 1,
    hints: [],
  },
  ...over,
});

describe('dietaryFromName', () => {
  it('lists only what the name states', () => {
    expect(dietaryFromName('Quán Cơm Chay Thanh Lương')).toEqual(['VEGETARIAN']);
    expect(dietaryFromName('Bà Xã Vegan')).toEqual(['VEGAN', 'VEGETARIAN']);
    expect(dietaryFromName('Safina Halal - Cá Viên')).toEqual(['HALAL']);
    expect(dietaryFromName('Gà Ủ Muối Hoa Tiêu')).toEqual([]);
    expect(dietaryFromName('Cơm Cháy Chà Bông')).toEqual([]);
    expect(dietaryFromName('Quán Chay & Mặn Cô Tư')).toEqual([]);
  });
});

describe('toRealPlaces', () => {
  const [priced, unpriced] = toRealPlaces(
    [draft(1), draft(2, { menuPreview: null })],
    new Map([['1', 45_000]]),
  );

  it('keeps menu prices and never fills allergens or source dietary tags', () => {
    expect(priced).toMatchObject({
      placeId: 'real-hcmut1-001',
      typicalPriceVnd: 45_000,
      priceLevel: 'BUDGET',
      metadataSource: SOURCE_MENU,
      allergenAccommodationTags: [],
      dietarySupportTags: [],
      photoUrl: '/places/placeholder-vietnamese.svg',
    });
  });

  it('estimates a missing price and marks the row', () => {
    expect(unpriced).toMatchObject({
      typicalPriceVnd: 45_000,
      metadataSource: SOURCE_ESTIMATED,
      menuPreview: NO_MENU_TEXT,
    });
  });
});
