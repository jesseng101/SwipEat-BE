import { describe, expect, it } from 'vitest';

import {
  distanceM,
  findOsmMatch,
  normalizeName,
  osmDietary,
  parsePriceVnd,
  toCatalogPlace,
  withOsmTags,
  type CatalogPlace,
  type OsmPlace,
} from './catalog.js';
import type { DeliveryInfo } from './shopeefood.js';

/** Trimmed copy of a real get_infos record (saved in the Postman collection). */
const info: DeliveryInfo = {
  restaurant_id: 11349,
  delivery_id: 9003,
  foody_service_id: 1,
  name: 'Cơm Gà Xối Mỡ 142 - Ba Đình',
  address: '142 Ba Đình, P. 10, Quận 8, TP. HCM',
  url: 'https://shopeefood.vn/ho-chi-minh/com-ga-xoi-mo-142-ba-dinh',
  position: { latitude: 10.74826918, longitude: 106.66900057, is_verified: true },
  rating: { avg: 4.8, total_review: 1000 },
  price_range: { resource_args: ['55k'] },
  categories: ['Quán ăn'],
  cuisines: ['Món Việt'],
  photos: [
    { width: 60, value: 'https://images.foody.vn/s60.jpeg' },
    { width: 640, value: 'https://images.foody.vn/s640.jpeg' },
    { width: 120, value: 'https://images.foody.vn/s120.jpeg' },
  ],
};

const place = toCatalogPlace(info) as CatalogPlace;

describe('toCatalogPlace', () => {
  it('maps a get_infos record to a catalog place', () => {
    expect(place).toEqual({
      source: 'shopeefood',
      sourceId: '11349',
      name: 'Cơm Gà Xối Mỡ 142 - Ba Đình',
      address: '142 Ba Đình, P. 10, Quận 8, TP. HCM',
      lat: 10.74826918,
      lng: 106.66900057,
      rating: 4.8,
      reviewCount: 1000,
      avgPriceVnd: 55000,
      categories: ['Quán ăn'],
      cuisines: ['Món Việt'],
      photoUrl: 'https://images.foody.vn/s640.jpeg',
      url: 'https://shopeefood.vn/ho-chi-minh/com-ga-xoi-mo-142-ba-dinh',
      dietary: [],
      osmId: null,
    });
  });

  it('tags the "Ăn chay" category as vegetarian', () => {
    expect(toCatalogPlace({ ...info, categories: ['Ăn chay'] })?.dietary).toEqual(['vegetarian']);
  });

  it('has no rating when there are no reviews', () => {
    expect(toCatalogPlace({ ...info, rating: { avg: 0, total_review: 0 } })?.rating).toBeNull();
  });

  it.each([
    ['another service', { foody_service_id: 5 }],
    ['no coordinates', { position: {} }],
    ['0,0 coordinates', { position: { latitude: 0, longitude: 0 } }],
    ['only non-food categories', { categories: ['Shop Online'] }],
  ])('rejects a record with %s', (_case, override) => {
    expect(toCatalogPlace({ ...info, ...override })).toBeNull();
  });

  it('keeps a place with one food and one non-food category', () => {
    expect(toCatalogPlace({ ...info, categories: ['Shop Online', 'Quán ăn'] })).not.toBeNull();
  });
});

describe('parsePriceVnd', () => {
  it.each([
    ['55k', 55_000],
    ['101K', 101_000],
    ['1.2tr', 1_200_000],
    ['1,5tr', 1_500_000],
    ['45.000đ', 45_000],
    ['45000', 45_000],
  ])('%s → %d', (text, expected) => {
    expect(parsePriceVnd(text)).toBe(expected);
  });

  it.each([undefined, '', 'liên hệ', '0k', '-5k'])('%j → null', (text) => {
    expect(parsePriceVnd(text)).toBeNull();
  });
});

describe('normalizeName', () => {
  it('drops diacritics, đ, case and punctuation', () => {
    expect(normalizeName('Cơm Gà Xối Mỡ 142 - Ba Đình')).toBe('com ga xoi mo 142 ba dinh');
  });
});

describe('distanceM', () => {
  it('is about 111 m per 0.001° of latitude', () => {
    expect(distanceM(10.77, 106.66, 10.771, 106.66)).toBeCloseTo(111.2, 0);
  });
});

describe('osmDietary', () => {
  it('reads yes and only, ignores no and other keys', () => {
    expect(
      osmDietary({
        'diet:vegetarian': 'only',
        'diet:vegan': 'no',
        'diet:halal': 'yes',
        cuisine: 'x',
      }),
    ).toEqual(['vegetarian', 'halal']);
  });
});

describe('findOsmMatch', () => {
  const osm = (id: string, name: string, dLat: number): OsmPlace => ({
    id,
    name,
    lat: place.lat + dLat,
    lng: place.lng,
    tags: { 'diet:vegetarian': 'yes' },
  });

  it('matches a nearby element whose name is contained in the place name', () => {
    expect(findOsmMatch(place, [osm('node/1', 'Cơm gà xối mỡ 142', 0.0003)])?.id).toBe('node/1');
  });

  it('ignores elements beyond the match radius', () => {
    expect(findOsmMatch(place, [osm('node/1', 'Cơm gà xối mỡ 142', 0.001)])).toBeNull();
  });

  it('ignores nearby elements with another name', () => {
    expect(findOsmMatch(place, [osm('node/1', 'Phở Hòa', 0.0001)])).toBeNull();
  });

  it('picks the nearest of several matches', () => {
    const far = osm('node/far', 'Cơm gà xối mỡ 142', 0.0005);
    const near = osm('node/near', 'Cơm gà xối mỡ 142', 0.0001);
    expect(findOsmMatch(place, [far, near])?.id).toBe('node/near');
  });
});

describe('withOsmTags', () => {
  it('merges dietary values without duplicates and records the OSM id', () => {
    const vegetarian = { ...place, dietary: ['vegetarian' as const] };
    const merged = withOsmTags(vegetarian, {
      id: 'way/7',
      name: 'x',
      lat: 0,
      lng: 0,
      tags: { 'diet:vegetarian': 'yes', 'diet:vegan': 'only' },
    });
    expect(merged.dietary).toEqual(['vegan', 'vegetarian']);
    expect(merged.osmId).toBe('way/7');
  });
});
