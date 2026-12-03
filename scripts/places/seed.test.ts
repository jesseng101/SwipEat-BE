import { describe, expect, it } from 'vitest';

import type { CatalogPlace } from './catalog.js';
import {
  MAX_PER_BRAND,
  mapCuisines,
  selectSeed,
  toSeedDrafts,
  type Band,
  type Preset,
  type PresetPlan,
} from './seed.js';

const preset: Preset = { id: 'p-1', code: 'p1', label: 'Preset', lat: 10, lng: 106 };
const KM_PER_DEGREE = 111.195;

let nextId = 1;
/** A catalog place `km` north of the preset; eligible (rated, many reviews, one cuisine) by default. */
function place(km: number, override: Partial<CatalogPlace> = {}): CatalogPlace {
  const id = nextId++;
  return {
    source: 'shopeefood',
    sourceId: String(id),
    name: `Place ${id}`,
    address: `${id} Street`,
    lat: preset.lat + km / KM_PER_DEGREE,
    lng: preset.lng,
    rating: 4.5,
    reviewCount: 100,
    avgPriceVnd: null,
    categories: ['Quán ăn'],
    cuisines: ['Món Việt'],
    photoUrl: null,
    url: `https://example.test/${id}`,
    dietary: [],
    osmId: null,
    ...override,
  };
}

const plan = (bands: Band[], extra: Partial<PresetPlan> = {}): PresetPlan => ({
  preset,
  bands,
  vegetarian: 0,
  unrated: 0,
  ...extra,
});
const ids = (selected: { place: CatalogPlace }[]) => selected.map((s) => s.place.sourceId);

describe('mapCuisines', () => {
  const cuisinesOf = (override: Partial<CatalogPlace>) => mapCuisines(place(1, override));

  it('maps source labels to codes, without duplicates', () => {
    expect(cuisinesOf({ cuisines: ['Món Việt', 'Món Miền Nam'] })).toEqual(['VIETNAMESE']);
    expect(cuisinesOf({ cuisines: ['Món Hàn', 'Châu Mỹ'] })).toEqual(['KOREAN', 'AMERICAN']);
    expect(cuisinesOf({ cuisines: ['Bánh Pizza'] })).toEqual(['ITALIAN']);
  });

  it('drops vague or unknown labels', () => {
    expect(cuisinesOf({ cuisines: ['Món Á', 'Quốc tế', 'Đặc biệt'] })).toEqual([]);
  });

  it('adds CAFE_DESSERT from the café and bakery categories, after the labels', () => {
    expect(cuisinesOf({ cuisines: ['Món Việt'], categories: ['Café/Dessert'] })).toEqual([
      'VIETNAMESE',
      'CAFE_DESSERT',
    ]);
    expect(cuisinesOf({ cuisines: [], categories: ['Tiệm bánh'] })).toEqual(['CAFE_DESSERT']);
  });

  it('infers BBQ_HOTPOT and FAST_FOOD from whole words in the name', () => {
    expect(cuisinesOf({ cuisines: [], name: 'Lẩu Thái Cô Ba' })).toEqual(['BBQ_HOTPOT']);
    expect(cuisinesOf({ cuisines: [], name: 'Gà Rán KFC - Nguyễn Trãi' })).toEqual(['FAST_FOOD']);
    expect(cuisinesOf({ cuisines: [], name: 'Nướng Ngói 123' })).toEqual(['BBQ_HOTPOT']);
  });

  it('does not read "bánh nướng" (baked cake) as barbecue, nor match inside a longer word', () => {
    expect(cuisinesOf({ cuisines: [], name: 'Viva Bakery - Bánh Nướng Ngàn Lớp' })).toEqual([]);
    expect(cuisinesOf({ cuisines: [], name: 'Lẩuxyz' })).toEqual([]);
  });

  it('keeps at most 3 tags', () => {
    expect(cuisinesOf({ cuisines: ['Món Việt', 'Món Trung Hoa', 'Món Nhật', 'Món Hàn'] })).toEqual([
      'VIETNAMESE',
      'CHINESE',
      'JAPANESE',
    ]);
  });
});

describe('selectSeed', () => {
  it('only picks rated places with enough reviews and a mapped cuisine', () => {
    const good = place(0.5);
    const unrated = place(0.5, { rating: null });
    const fewReviews = place(0.5, { reviewCount: 5 });
    const noCuisine = place(0.5, { cuisines: [] });

    const picked = selectSeed(
      [good, unrated, fewReviews, noCuisine],
      [plan([{ fromKm: 0, toKm: 1, take: 10 }])],
    );

    expect(ids(picked)).toEqual([good.sourceId]);
  });

  it('fills the bands in order and stops at each quota, best rated first', () => {
    const inFirst = [
      place(0.2, { rating: 4.1 }),
      place(0.4, { rating: 4.9 }),
      place(0.6, { rating: 4.5 }),
    ];
    const inSecond = place(1.05);

    const picked = selectSeed(
      [...inFirst, inSecond],
      [
        plan([
          { fromKm: 0, toKm: 1, take: 2 },
          { fromKm: 1, toKm: 2, take: 5 },
        ]),
      ],
    );

    expect(ids(picked)).toEqual([inFirst[1]!.sourceId, inFirst[2]!.sourceId, inSecond.sourceId]);
  });

  it('spreads a band over cuisines instead of taking the best-rated cuisine only', () => {
    const vietnamese = Array.from({ length: 6 }, () => place(0.5, { rating: 4.9 }));
    const japanese = [place(0.5, { cuisines: ['Món Nhật'], rating: 4.2 })];

    const picked = selectSeed(
      [...vietnamese, ...japanese],
      [plan([{ fromKm: 0, toKm: 1, take: 3 }])],
    );

    expect(ids(picked)).toContain(japanese[0]!.sourceId);
  });

  it('keeps at most MAX_PER_BRAND branches of one chain', () => {
    const kfc = Array.from({ length: 4 }, (_, i) =>
      place(0.5, { name: `Gà Rán KFC - Chi nhánh ${i}` }),
    );
    const other = place(0.5, { name: 'Phở Hòa', rating: 3.9 });

    const picked = selectSeed([...kfc, other], [plan([{ fromKm: 0, toKm: 1, take: 10 }])]);

    expect(picked.filter((p) => p.place.name.startsWith('Gà Rán KFC'))).toHaveLength(MAX_PER_BRAND);
    expect(ids(picked)).toContain(other.sourceId);
  });

  it('picks a place once even when two presets would take it', () => {
    const near = place(0.5);
    const twin: Preset = { ...preset, id: 'p-2', code: 'p2' };

    const picked = selectSeed(
      [near],
      [
        plan([{ fromKm: 0, toKm: 1, take: 5 }]),
        { ...plan([{ fromKm: 0, toKm: 1, take: 5 }]), preset: twin },
      ],
    );

    expect(picked).toHaveLength(1);
    expect(picked[0]!.preset.id).toBe('p-1');
  });

  it('reserves vegetarian places, even outside the bands', () => {
    const chay = place(4, { categories: ['Ăn chay'], dietary: ['vegetarian'] });

    const picked = selectSeed(
      [chay, place(0.5)],
      [plan([{ fromKm: 0, toKm: 1, take: 5 }], { vegetarian: 1 })],
    );

    expect(ids(picked)).toContain(chay.sourceId);
  });

  it('reserves unrated places near the preset for the missing-rating scenario', () => {
    const unrated = place(2, { rating: null, reviewCount: 0 });
    const farUnrated = place(6, { rating: null, reviewCount: 0 });

    const picked = selectSeed(
      [unrated, farUnrated],
      [plan([{ fromKm: 0, toKm: 1, take: 5 }], { unrated: 2 })],
    );

    expect(ids(picked)).toEqual([unrated.sourceId]);
  });

  it('keeps places that name themselves halal near a preset, even unrated and untagged', () => {
    const halal = place(5, { name: 'Quán Ăn HALAL Food', rating: null, cuisines: [] });
    const farHalal = place(30, { name: 'Halal Far Away', rating: null, cuisines: [] });

    const picked = selectSeed([halal, farHalal], [plan([{ fromKm: 0, toKm: 1, take: 5 }])]);

    expect(ids(picked)).toEqual([halal.sourceId]);
    expect(picked[0]!.hints.join()).toContain('halal');
  });

  it('gives the same picks whatever the input order', () => {
    const places = Array.from({ length: 12 }, (_, i) =>
      place(0.1 * (i + 1), {
        rating: 4 + (i % 5) / 10,
        cuisines: i % 2 ? ['Món Nhật'] : ['Món Việt'],
      }),
    );
    const bands = [{ fromKm: 0, toKm: 2, take: 6 }];

    const forward = ids(selectSeed(places, [plan(bands)]));
    const backward = ids(selectSeed([...places].reverse(), [plan(bands)]));

    expect(backward).toEqual(forward);
  });
});

describe('toSeedDrafts', () => {
  const [draft, second] = toSeedDrafts(
    selectSeed(
      [place(0.2, { dietary: ['vegetarian'], cuisines: ['Món Nhật'], rating: 4.8 }), place(0.4)],
      [plan([{ fromKm: 0, toKm: 1, take: 5 }])],
    ),
  );

  it('numbers ids per preset', () => {
    expect(draft!.placeId).toBe('seed-p1-001');
    expect(second!.placeId).toBe('seed-p1-002');
  });

  it('follows the normalized Place shape with upper-case dietary codes', () => {
    expect(draft).toMatchObject({
      cuisineTags: ['JAPANESE'],
      dietarySupportTags: ['VEGETARIAN'],
      allergenAccommodationTags: [],
      priceLevel: null,
      rating: 4.8,
      metadataSource: 'TEAM_SEED',
    });
  });

  it('leaves the curated fields empty and lists them in todo', () => {
    expect(draft).toMatchObject({ photoUrl: null, menuPreview: null, menuUrl: null });
    expect(draft!.todo).toEqual([
      'photoUrl',
      'menuPreview',
      'priceLevel',
      'allergenAccommodationTags',
    ]);
  });

  it('keeps the source details for the curators', () => {
    expect(draft!.source).toMatchObject({ name: 'shopeefood', nearestPreset: 'p-1' });
    expect(draft!.source.distanceKm).toBeCloseTo(0.2, 1);
  });
});
