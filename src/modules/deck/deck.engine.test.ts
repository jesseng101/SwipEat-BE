import { describe, expect, it } from 'vitest';

import type { Allergy, Cuisine, Dietary, PriceLevel } from '../context/context.types.js';
import type { Place } from '../place/place.types.js';
import {
  generateMasterDeck,
  haversineMeters,
  type DeckEngineInput,
  type EngineCriteria,
  type GeoPoint,
} from './deck.engine.js';

const REF: GeoPoint = { latitude: 10.7733495, longitude: 106.6596319 };
/** Metres per degree of latitude for the engine's earth radius. */
const METERS_PER_DEGREE = (Math.PI / 180) * 6_371_000;

/** A point `km` due north of the reference point. */
function northOf(km: number): GeoPoint {
  return { latitude: REF.latitude + (km * 1000) / METERS_PER_DEGREE, longitude: REF.longitude };
}

function place(id: string, overrides: Partial<Place> & { km?: number } = {}): Place {
  const { km = 1, ...rest } = overrides;
  return {
    placeId: id,
    name: `Place ${id}`,
    photoUrl: '/places/placeholder.jpg',
    address: 'Demo address',
    ...northOf(km),
    cuisineTags: ['VIETNAMESE'],
    priceLevel: 'MODERATE',
    typicalPriceVnd: null,
    rating: 4,
    menuPreview: 'Demo menu',
    menuUrl: null,
    dietarySupportTags: [],
    allergenAccommodationTags: [],
    metadataSource: 'TEAM_SEED',
    ...rest,
  };
}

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

function run(
  places: Place[],
  participants: EngineCriteria[] = [criteria()],
  extra: Partial<DeckEngineInput> = {},
) {
  return generateMasterDeck({ referencePoint: REF, criteria: participants, places, ...extra });
}

function ids(result: ReturnType<typeof run>): string[] {
  return result.outcome === 'DECK' ? result.places.map((p) => p.placeId) : [];
}

describe('haversineMeters', () => {
  it('is zero for the same point and symmetric', () => {
    expect(haversineMeters(REF, REF)).toBe(0);
    const other = northOf(2);
    expect(haversineMeters(REF, other)).toBeCloseTo(haversineMeters(other, REF), 6);
  });

  it('measures one degree of latitude as about 111.19 km', () => {
    const d = haversineMeters({ latitude: 0, longitude: 0 }, { latitude: 1, longitude: 0 });
    expect(d).toBeCloseTo(111_194.93, 0);
  });
});

describe('effective radius (BR-10, AC-05.1)', () => {
  const places = [place('a', { km: 2.5 }), place('b', { km: 4 }), place('c', { km: 7 })];

  it('uses the smallest submitted radius', () => {
    const result = run(places, [
      criteria({ radiusKm: 5 }),
      criteria({ radiusKm: 3 }),
      criteria({ radiusKm: 10 }),
    ]);
    expect(result.effectiveRadiusKm).toBe(3);
    expect(ids(result)).toEqual(['a']);
  });

  it('keeps a place just inside the radius and drops one just outside', () => {
    const result = run(
      [place('in', { km: 2.99 }), place('out', { km: 3.01 })],
      [criteria({ radiusKm: 3 })],
    );
    expect(ids(result)).toEqual(['in']);
  });

  it('measures the distance from the reference point', () => {
    const south = { latitude: REF.latitude - 0.01, longitude: REF.longitude }; // about 1.1 km
    expect(ids(run([place('s', south)], [criteria({ radiusKm: 1 })]))).toEqual([]);
    expect(ids(run([place('s', south)], [criteria({ radiusKm: 3 })]))).toEqual(['s']);
  });
});

describe('dietary hard constraints (BR-09, AC-05.2)', () => {
  const dietary = (id: string, tags: Dietary[]) => place(id, { dietarySupportTags: tags });

  it('excludes a place without the verified tag', () => {
    const result = run(
      [dietary('none', []), dietary('halal', ['HALAL'])],
      [criteria({ dietary: ['HALAL'] })],
    );
    expect(ids(result)).toEqual(['halal']);
  });

  it('lets VEGAN satisfy VEGETARIAN but not the other way round', () => {
    const places = [dietary('veg', ['VEGETARIAN']), dietary('vegan', ['VEGAN'])];
    expect(ids(run(places, [criteria({ dietary: ['VEGETARIAN'] })])).sort()).toEqual([
      'veg',
      'vegan',
    ]);
    expect(ids(run(places, [criteria({ dietary: ['VEGAN'] })]))).toEqual(['vegan']);
  });

  it('applies one participant constraint to the whole group', () => {
    const places = [dietary('plain', []), dietary('gf', ['GLUTEN_FREE'])];
    const result = run(places, [criteria(), criteria({ dietary: ['GLUTEN_FREE'] }), criteria()]);
    expect(ids(result)).toEqual(['gf']);
  });

  it('requires every selected value, across participants too', () => {
    const places = [
      dietary('both', ['HALAL', 'GLUTEN_FREE']),
      dietary('halalOnly', ['HALAL']),
      dietary('gfOnly', ['GLUTEN_FREE']),
    ];
    const result = run(places, [
      criteria({ dietary: ['HALAL'] }),
      criteria({ dietary: ['GLUTEN_FREE'] }),
    ]);
    expect(ids(result)).toEqual(['both']);
  });
});

describe('allergy hard constraints (BR-09, NFR-07)', () => {
  const allergen = (id: string, tags: Allergy[]) => place(id, { allergenAccommodationTags: tags });

  it('excludes places with unknown allergy safety', () => {
    const result = run(
      [allergen('unknown', []), allergen('safe', ['PEANUTS'])],
      [criteria({ allergies: ['PEANUTS'] })],
    );
    expect(ids(result)).toEqual(['safe']);
  });

  it('excludes a place that only lists other allergens', () => {
    const result = run(
      [allergen('other', ['MILK', 'EGGS'])],
      [criteria({ allergies: ['PEANUTS'] })],
    );
    expect(result.outcome).toBe('NO_MATCH');
  });

  it('needs every selected allergy to be accommodated', () => {
    const places = [allergen('one', ['PEANUTS']), allergen('both', ['PEANUTS', 'SOY'])];
    const result = run(places, [criteria({ allergies: ['PEANUTS', 'SOY'] })]);
    expect(ids(result)).toEqual(['both']);
  });

  it('does not filter anyone when nobody selected an allergy', () => {
    expect(ids(run([allergen('unknown', [])]))).toEqual(['unknown']);
  });
});

describe('preference scoring (BR-11, BR-16)', () => {
  it('returns each place score aligned with the ranking, outside the Place Card (Spec §8.3)', () => {
    const places = [
      place('mod', { priceLevel: 'MODERATE', cuisineTags: ['THAI'] }),
      place('prem', { priceLevel: 'PREMIUM' }),
      place('none', { priceLevel: 'BUDGET', cuisineTags: ['KOREAN'] }),
    ];
    const result = run(places, [
      criteria({ budget: 'MODERATE', cuisines: ['THAI'] }),
      criteria({ budget: 'MODERATE' }),
      criteria({ budget: 'PREMIUM' }),
    ]);
    if (result.outcome !== 'DECK') throw new Error('expected a deck');
    expect(ids(result)).toEqual(['mod', 'prem', 'none']);
    expect(result.scores).toEqual([3, 1, 0]);
    for (const card of result.places) expect(card).not.toHaveProperty('totalScore');
  });

  it('gives one budget point per participant whose budget matches', () => {
    const places = [
      place('mod', { priceLevel: 'MODERATE' }),
      place('prem', { priceLevel: 'PREMIUM' }),
    ];
    const result = run(places, [
      criteria({ budget: 'MODERATE' }),
      criteria({ budget: 'MODERATE' }),
      criteria({ budget: 'PREMIUM' }),
    ]);
    expect(ids(result)).toEqual(['mod', 'prem']); // 2 points vs 1
  });

  it('gives one cuisine point per participant when any selected cuisine matches', () => {
    const places = [
      place('viet', { cuisineTags: ['VIETNAMESE'] }),
      place('thai', { cuisineTags: ['THAI'] }),
      place('both', { cuisineTags: ['THAI', 'VIETNAMESE'] }),
    ];
    // Participant 1 likes VIETNAMESE or THAI (still 1 point on "both"); participant 2 likes THAI.
    const result = run(places, [
      criteria({ cuisines: ['VIETNAMESE', 'THAI'] }),
      criteria({ cuisines: ['THAI'] }),
    ]);
    expect(ids(result)).toEqual(['both', 'thai', 'viet']); // 2, 2, 1 – thai/both tie falls to rating, distance, id
  });

  it('contributes nothing for NO_PREFERENCE', () => {
    const places = [place('a', { rating: 3 }), place('b', { rating: 5 })];
    const result = run(places, [
      criteria({ budget: 'NO_PREFERENCE', cuisines: ['NO_PREFERENCE'] }),
    ]);
    expect(ids(result)).toEqual(['b', 'a']); // pure rating order
  });

  it('never excludes a place for missing price or non-matching preferences', () => {
    const places = [
      place('noPrice', { priceLevel: null }),
      place('wrong', { priceLevel: 'PREMIUM', cuisineTags: ['ITALIAN'] }),
    ];
    const result = run(places, [criteria({ budget: 'BUDGET', cuisines: ['VIETNAMESE'] })]);
    expect(ids(result).sort()).toEqual(['noPrice', 'wrong']);
  });

  it('gives no budget point to a place with an unknown price', () => {
    const places = [
      place('noPrice', { priceLevel: null, rating: 5 }),
      place('match', { priceLevel: 'BUDGET', rating: 1 }),
    ];
    const result = run(places, [criteria({ budget: 'BUDGET' })]);
    expect(ids(result)).toEqual(['match', 'noPrice']);
  });
});

describe('ranking order (BR-17)', () => {
  it('orders by score, then rating, then distance, then placeId', () => {
    const places = [
      place('d', { km: 1, rating: 4, priceLevel: 'BUDGET' }), // score 0
      place('c', { km: 1, rating: 5, priceLevel: 'BUDGET' }), // score 0, better rating
      place('a', { km: 2, rating: 4, priceLevel: 'MODERATE' }), // score 1, farther
      place('b', { km: 1, rating: 4, priceLevel: 'MODERATE' }), // score 1, closer
    ];
    const result = run(places, [criteria({ budget: 'MODERATE' })]);
    expect(ids(result)).toEqual(['b', 'a', 'c', 'd']);
  });

  it('sorts unrated places after every rated place', () => {
    const places = [
      place('unrated', { rating: null, km: 0.1 }),
      place('low', { rating: 0.5, km: 5 }),
      place('zero', { rating: 0, km: 5 }),
    ];
    expect(ids(run(places))).toEqual(['low', 'zero', 'unrated']);
  });

  it('breaks an exact tie with the placeId, ordinally', () => {
    const same = { km: 1, rating: 4.5 };
    const result = run([place('b', same), place('B', same), place('a', same)]);
    expect(ids(result)).toEqual(['B', 'a', 'b']); // uppercase sorts before lowercase
  });

  it('compares unrounded distances', () => {
    const result = run([place('far', { km: 1.04 }), place('near', { km: 1.01 })]);
    expect(ids(result)).toEqual(['near', 'far']);
    if (result.outcome === 'DECK') {
      expect(result.places.map((p) => p.distanceKm)).toEqual([1, 1]); // both display as 1.0 km
    }
  });
});

describe('deck size (BR-18, AC-05.3, AC-05.4)', () => {
  it('keeps the top 20 of more than 20 eligible places', () => {
    const places = Array.from({ length: 25 }, (_, i) =>
      place(`p${String(i).padStart(2, '0')}`, { rating: 3 + (i % 10) / 10, km: 1 + i / 100 }),
    );
    const result = run(places);
    expect(result.outcome).toBe('DECK');
    if (result.outcome !== 'DECK') return;
    expect(result.places).toHaveLength(20);
    expect(result.places.map((p) => p.rank)).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
    // Independent expectation: rating desc, then closer first (latitude grows with distance), then id.
    const expected = [...places]
      .sort(
        (a, b) =>
          (b.rating ?? 0) - (a.rating ?? 0) ||
          a.latitude - b.latitude ||
          (a.placeId < b.placeId ? -1 : 1),
      )
      .slice(0, 20)
      .map((p) => p.placeId);
    expect(ids(result)).toEqual(expected);
  });

  it('keeps all places when fewer than 20 are eligible', () => {
    const result = run([place('a'), place('b'), place('c', { km: 20 })]);
    expect(ids(result).sort()).toEqual(['a', 'b']);
  });
});

describe('no matching places (BR-19, AC-06.1)', () => {
  it('returns NO_MATCH when nothing is eligible, with the effective radius', () => {
    const result = run([place('far', { km: 9 })], [criteria({ radiusKm: 3 })]);
    expect(result).toEqual({ outcome: 'NO_MATCH', effectiveRadiusKm: 3 });
  });

  it('returns NO_MATCH for an empty catalog', () => {
    expect(run([]).outcome).toBe('NO_MATCH');
  });

  it('does not relax constraints to find something', () => {
    const result = run(
      [place('close', { km: 0.5, dietarySupportTags: [] })],
      [criteria({ dietary: ['VEGAN'], allergies: ['SESAME'] })],
    );
    expect(result.outcome).toBe('NO_MATCH');
  });
});

describe('excluded places (rematch hook, BA §17)', () => {
  it('drops excluded ids before anything else', () => {
    const result = run([place('a'), place('b')], [criteria()], { excludedPlaceIds: ['a'] });
    expect(ids(result)).toEqual(['b']);
  });

  it('reports NO_MATCH when every place is excluded', () => {
    const result = run([place('a')], [criteria()], { excludedPlaceIds: ['a'] });
    expect(result.outcome).toBe('NO_MATCH');
  });
});

describe('determinism and snapshot (NFR-06, BR-20)', () => {
  const catalog = Array.from({ length: 30 }, (_, i) =>
    place(`p${String(i).padStart(2, '0')}`, {
      km: 0.3 + (i % 7) * 0.2,
      rating: i % 5 === 0 ? null : 3 + (i % 11) / 5,
      priceLevel: (['BUDGET', 'MODERATE', 'PREMIUM', null] as (PriceLevel | null)[])[i % 4]!,
      cuisineTags: [(['VIETNAMESE', 'THAI', 'ITALIAN'] as Cuisine[])[i % 3]!],
    }),
  );
  const group = [
    criteria({ budget: 'MODERATE', cuisines: ['THAI', 'ITALIAN'] }),
    criteria({ budget: 'BUDGET' }),
  ];

  it('gives the same deck whatever the order of the candidates', () => {
    const forward = run(catalog, group);
    const backward = run([...catalog].reverse(), group);
    const rotated = run([...catalog.slice(11), ...catalog.slice(0, 11)], group);
    expect(backward).toEqual(forward);
    expect(rotated).toEqual(forward);
    expect(run(catalog, group)).toEqual(forward);
  });

  it('does not mutate its input', () => {
    const frozen = catalog.map((p) => Object.freeze({ ...p }));
    expect(() => run(Object.freeze(frozen) as Place[], group)).not.toThrow();
  });

  it('copies the place data into the snapshot and never exposes a score', () => {
    const source = place('a', {
      km: 1.26,
      cuisineTags: ['THAI'],
      dietarySupportTags: ['HALAL'],
      allergenAccommodationTags: ['SOY'],
    });
    const result = run([source]);
    if (result.outcome !== 'DECK') throw new Error('expected a deck');
    const [item] = result.places;
    expect(item).toBeDefined();
    expect(item).toMatchObject({
      rank: 1,
      placeId: 'a',
      name: 'Place a',
      distanceKm: 1.3,
      metadataSource: 'TEAM_SEED',
    });
    expect(item!.cuisineTags).toEqual(['THAI']);
    expect(item!.cuisineTags).not.toBe(source.cuisineTags);
    expect(Object.keys(item!)).not.toContain('score');
    expect(Object.keys(item!)).not.toContain('totalScore');
  });
});

describe('input checks', () => {
  it('rejects a call without any criteria', () => {
    expect(() => run([place('a')], [])).toThrow(RangeError);
  });
});
