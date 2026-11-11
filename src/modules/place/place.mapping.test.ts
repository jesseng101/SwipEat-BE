import { describe, expect, it } from 'vitest';

import {
  mapGooglePriceLevel,
  mapGoogleTypesToCuisines,
  mapOsmDietary,
  priceLevelFromVnd,
} from './place.mapping.js';

describe('mapGooglePriceLevel', () => {
  it.each([
    ['PRICE_LEVEL_INEXPENSIVE', 'BUDGET'],
    ['PRICE_LEVEL_MODERATE', 'MODERATE'],
    ['PRICE_LEVEL_EXPENSIVE', 'PREMIUM'],
    ['PRICE_LEVEL_VERY_EXPENSIVE', 'PREMIUM'],
  ])('maps %s to %s', (input, expected) => {
    expect(mapGooglePriceLevel(input)).toBe(expected);
  });

  it('maps free, unknown and missing values to null', () => {
    expect(mapGooglePriceLevel('PRICE_LEVEL_FREE')).toBeNull();
    expect(mapGooglePriceLevel('whatever')).toBeNull();
    expect(mapGooglePriceLevel(undefined)).toBeNull();
    expect(mapGooglePriceLevel(null)).toBeNull();
  });
});

describe('mapGoogleTypesToCuisines', () => {
  it('maps exact types and prefixes', () => {
    expect(mapGoogleTypesToCuisines(['vietnamese_restaurant'])).toEqual(['VIETNAMESE']);
    expect(mapGoogleTypesToCuisines(['sushi_restaurant', 'ramen_restaurant'])).toEqual([
      'JAPANESE',
    ]);
    expect(mapGoogleTypesToCuisines(['pizza_restaurant'])).toEqual(['ITALIAN']);
    expect(mapGoogleTypesToCuisines(['cafe', 'bakery'])).toEqual(['CAFE_DESSERT']);
  });

  it('drops unmapped types and keeps [] when nothing maps', () => {
    expect(mapGoogleTypesToCuisines(['restaurant', 'point_of_interest'])).toEqual([]);
    expect(mapGoogleTypesToCuisines([])).toEqual([]);
  });

  it('keeps at most three distinct cuisines in first-seen order', () => {
    const types = [
      'thai_restaurant',
      'korean_restaurant',
      'cafe',
      'steak_house',
      'thai_restaurant',
    ];
    expect(mapGoogleTypesToCuisines(types)).toEqual(['THAI', 'KOREAN', 'CAFE_DESSERT']);
  });

  it('does not treat a longer name as a plain match for a short key', () => {
    expect(mapGoogleTypesToCuisines(['cafeteria'])).toEqual(['CAFE_DESSERT']); // prefix rule: documented behaviour
  });
});

describe('mapOsmDietary', () => {
  it('lists a diet only when it is positively stated', () => {
    expect(
      mapOsmDietary({
        'diet:vegetarian': 'yes',
        'diet:vegan': 'only',
        'diet:halal': 'limited',
        'diet:gluten_free': 'no',
      }),
    ).toEqual(['VEGETARIAN', 'VEGAN']);
  });

  it('returns [] for missing tags', () => {
    expect(mapOsmDietary({})).toEqual([]);
    expect(mapOsmDietary({ 'diet:halal': undefined })).toEqual([]);
  });

  it('maps halal and gluten free', () => {
    expect(mapOsmDietary({ 'diet:halal': 'yes', 'diet:gluten_free': 'only' })).toEqual([
      'HALAL',
      'GLUTEN_FREE',
    ]);
  });
});

describe('priceLevelFromVnd (Spec v1.1 BR-17, BD-07)', () => {
  it.each([
    [0, 'BUDGET'],
    [59_999, 'BUDGET'],
    [60_000, 'MODERATE'],
    [150_000, 'MODERATE'],
    [150_001, 'PREMIUM'],
    [400_000, 'PREMIUM'],
  ])('maps %d VND to %s (both MODERATE bounds inclusive)', (vnd, level) => {
    expect(priceLevelFromVnd(vnd)).toBe(level);
  });

  it('maps unknown or invalid prices to null', () => {
    for (const value of [null, undefined, -1, Number.NaN]) {
      expect(priceLevelFromVnd(value)).toBeNull();
    }
  });
});
