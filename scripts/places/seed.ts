/**
 * Draft of the EPIC 2 seed dataset (docs/place-data-decision.md): picks places around the five
 * preset reference points from the crawled catalog and maps them to the normalized Place shape.
 * Pure functions, no I/O – the CLI is build-seed.ts.
 *
 * The draft only carries what the source states. Fields the decision requires the team to curate
 * (photo, menu preview, price level, allergen accommodation) stay empty and are listed in `todo`.
 */
import type { Cuisine, Dietary, PriceLevel } from '../../src/modules/context/context.types.js';
import { distanceM, normalizeName, type CatalogPlace } from './catalog.js';

export interface Preset {
  id: string;
  /** Short code used in placeIds, e.g. "hcmut1" → "seed-hcmut1-001". */
  code: string;
  label: string;
  lat: number;
  lng: number;
}

/** Distance band `[fromKm, toKm)` around a preset and how many places to take from it. */
export interface Band {
  fromKm: number;
  toKm: number;
  take: number;
}

export interface PresetPlan {
  preset: Preset;
  bands: Band[];
  /** Places tagged vegetarian to reserve within VEGETARIAN_RESERVE_KM before the bands are filled. */
  vegetarian: number;
  /** Places without a rating (no reviews yet) to reserve within UNRATED_RESERVE_KM, for the "missing rating" scenario. */
  unrated: number;
}

export interface SeedPlaceDraft {
  placeId: string;
  name: string;
  address: string;
  latitude: number;
  longitude: number;
  cuisineTags: Cuisine[];
  priceLevel: PriceLevel | null;
  rating: number | null;
  photoUrl: string | null;
  menuPreview: string | null;
  menuUrl: string | null;
  dietarySupportTags: Dietary[];
  allergenAccommodationTags: never[];
  metadataSource: 'TEAM_SEED';
  /** Required Place fields still to be filled by the team. */
  todo: string[];
  /** What the source said, for the curators – never used by the engine. */
  source: {
    name: 'shopeefood';
    id: string;
    url: string;
    photoUrl: string | null;
    cuisines: string[];
    categories: string[];
    reviewCount: number;
    nearestPreset: string;
    distanceKm: number;
    hints: string[];
  };
}

/** A pick needs this many reviews, so "4.9 from one review" does not outrank a well-known place. */
export const MIN_REVIEWS = 20;
export const VEGETARIAN_RESERVE_KM = 5;
export const UNRATED_RESERVE_KM = 3;
/** Places that name themselves halal are always kept when this close to a preset (few exist). */
export const HALAL_NAME_KM = 8;
export const MAX_CUISINE_TAGS = 3;
/** Branches of one chain kept per seed – five KFCs would crowd out other places. */
export const MAX_PER_BRAND = 2;

/** ShopeeFood cuisine label → SwipEat cuisine (place-data-decision §4.3). Other labels are dropped. */
const CUISINE_BY_LABEL: Record<string, Cuisine> = {
  ...Object.fromEntries(
    [
      'Món Việt',
      'Món Miền Nam',
      'Món Bắc',
      'Món Miền Trung',
      'Hà Nội',
      'Món Huế',
      'Tây Nguyên',
      'Miền Tây',
      'Miền Đông',
      'Nha Trang',
      'Món Quảng',
      'Bình Định',
      'Đà Lạt',
      'Đặc sản vùng',
    ].map((label) => [label, 'VIETNAMESE' as const]),
  ),
  'Món Trung Hoa': 'CHINESE',
  'Đài Loan': 'CHINESE',
  'Món Nhật': 'JAPANESE',
  'Món Hàn': 'KOREAN',
  'Món Thái': 'THAI',
  'Món Ấn Độ': 'INDIAN',
  Ý: 'ITALIAN',
  'Bánh Pizza': 'ITALIAN',
  Mỹ: 'AMERICAN',
  'Châu Mỹ': 'AMERICAN',
};

const CAFE_CATEGORIES = new Set(['Café/Dessert', 'Tiệm bánh']);

/** Whole-word name matches for cuisines ShopeeFood has no label for (never exclude – preference only). */
const CUISINE_BY_NAME: [Cuisine, RegExp][] = [
  ['BBQ_HOTPOT', wordsRegExp(['lẩu', 'nướng', 'bbq', 'hotpot', 'nhúng'])],
  [
    'FAST_FOOD',
    wordsRegExp([
      'gà rán',
      'burger',
      'kfc',
      'lotteria',
      'jollibee',
      'popeyes',
      'mcdonald',
      'texas chicken',
    ]),
  ],
];

/** `(^|non-letter)(a|b)(non-letter|$)` – `\b` does not understand Vietnamese letters. */
function wordsRegExp(words: string[]): RegExp {
  return new RegExp(`(^|[^\\p{L}])(${words.join('|')})([^\\p{L}]|$)`, 'iu');
}

/** Up to MAX_CUISINE_TAGS cuisines: source labels first, then category, then the name. */
export function mapCuisines(
  place: Pick<CatalogPlace, 'name' | 'cuisines' | 'categories'>,
): Cuisine[] {
  const tags: Cuisine[] = [];
  const add = (cuisine: Cuisine | undefined) => {
    if (cuisine && !tags.includes(cuisine)) tags.push(cuisine);
  };

  for (const label of place.cuisines) add(CUISINE_BY_LABEL[label]);
  if (place.categories.some((category) => CAFE_CATEGORIES.has(category))) add('CAFE_DESSERT');
  // "bánh nướng" is baked cake, not barbecue.
  const name = place.name.normalize('NFC').replace(/bánh nướng/giu, ' ');
  for (const [cuisine, pattern] of CUISINE_BY_NAME) if (pattern.test(name)) add(cuisine);

  return tags.slice(0, MAX_CUISINE_TAGS);
}

interface Candidate {
  place: CatalogPlace;
  cuisineTags: Cuisine[];
}

export interface Selection extends Candidate {
  preset: Preset;
  distanceKm: number;
  hints: string[];
}

/** Better first: rating, then number of reviews, then id (so equal places never reorder). */
function byQuality(a: Candidate, b: Candidate): number {
  return (
    (b.place.rating ?? 0) - (a.place.rating ?? 0) ||
    b.place.reviewCount - a.place.reviewCount ||
    Number(a.place.sourceId) - Number(b.place.sourceId)
  );
}

/** Takes `take` items cycling over the primary cuisines, so no cuisine fills a whole band. */
function takeDiverse<T extends Candidate>(
  items: T[],
  take: number,
  accept: (item: T, taken: T[]) => boolean,
): T[] {
  const groups = new Map<Cuisine, T[]>();
  for (const item of [...items].sort(byQuality)) {
    const cuisine = item.cuisineTags[0]!;
    groups.set(cuisine, [...(groups.get(cuisine) ?? []), item]);
  }
  const queues = [...groups.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([, list]) => list);

  const taken: T[] = [];
  while (taken.length < take && queues.some((queue) => queue.length > 0)) {
    for (const queue of queues) {
      const next = queue.shift();
      if (next && taken.length < take && accept(next, taken)) taken.push(next);
    }
  }
  return taken;
}

/** "Gà Rán KFC - Nguyễn Trãi" → "ga ran kfc": the chain, without the branch. */
const brandOf = (name: string) => normalizeName(name.split(' - ')[0] ?? name);

const isHalalName = (name: string) => normalizeName(name).split(' ').includes('halal');

/**
 * Picks places for every preset, in plan order. A place is picked once (its nearest earlier
 * preset that wanted it). Eligible: rated, at least MIN_REVIEWS reviews and one mapped cuisine.
 */
export function selectSeed(places: CatalogPlace[], plans: PresetPlan[]): Selection[] {
  const candidates: Candidate[] = places.map((place) => ({
    place,
    cuisineTags: mapCuisines(place),
  }));
  const eligible = candidates.filter(
    (c) =>
      c.place.rating !== null && c.place.reviewCount >= MIN_REVIEWS && c.cuisineTags.length > 0,
  );
  const picked = new Map<string, Selection>();

  const withDistance = (list: Candidate[], preset: Preset) =>
    list
      .filter((c) => !picked.has(c.place.sourceId))
      .map((c) => ({
        ...c,
        distanceKm: distanceM(preset.lat, preset.lng, c.place.lat, c.place.lng) / 1000,
      }));
  const keep = (c: Candidate & { distanceKm: number }, preset: Preset, hints: string[] = []) =>
    picked.set(c.place.sourceId, { ...c, preset, hints });

  for (const { preset, bands, vegetarian, unrated } of plans) {
    const nearby = withDistance(eligible, preset);

    const reserved = nearby
      .filter((c) => c.place.dietary.includes('vegetarian') && c.distanceKm < VEGETARIAN_RESERVE_KM)
      .sort(byQuality)
      .slice(0, vegetarian);
    for (const c of reserved) keep(c, preset, ['source category: Ăn chay']);

    // Unrated places are not eligible above, so they come from the whole candidate list.
    const unratedNearby = withDistance(
      candidates.filter((c) => c.place.rating === null && c.cuisineTags.length > 0),
      preset,
    )
      .filter((c) => c.distanceKm < UNRATED_RESERVE_KM)
      .sort((a, b) => Number(a.place.sourceId) - Number(b.place.sourceId))
      .slice(0, unrated);
    for (const c of unratedNearby)
      keep(c, preset, ['no rating yet – on purpose (missing-rating scenario)']);

    for (const band of bands) {
      const inBand = nearby.filter(
        (c) =>
          !picked.has(c.place.sourceId) && c.distanceKm >= band.fromKm && c.distanceKm < band.toKm,
      );
      const underBrandCap = (c: Candidate, taken: Candidate[]) =>
        [...picked.values(), ...taken].filter(
          (x) => brandOf(x.place.name) === brandOf(c.place.name),
        ).length < MAX_PER_BRAND;
      for (const c of takeDiverse(inBand, band.take, underBrandCap)) keep(c, preset);
    }
  }

  // Few places call themselves halal: keep every one near a preset, even if unrated or untagged.
  for (const c of candidates.filter(
    (x) => isHalalName(x.place.name) && !picked.has(x.place.sourceId),
  )) {
    const nearest = plans
      .map(({ preset }) => ({
        preset,
        distanceKm: distanceM(preset.lat, preset.lng, c.place.lat, c.place.lng) / 1000,
      }))
      .sort((a, b) => a.distanceKm - b.distanceKm)[0]!;
    if (nearest.distanceKm <= HALAL_NAME_KM)
      keep({ ...c, distanceKm: nearest.distanceKm }, nearest.preset, [
        'name mentions halal – verify',
      ]);
  }

  return [...picked.values()];
}

const DIETARY_BY_CATALOG: Record<CatalogPlace['dietary'][number], Dietary> = {
  vegetarian: 'VEGETARIAN',
  vegan: 'VEGAN',
  halal: 'HALAL',
};

/** Normalized draft for the picks: ids numbered per preset in selection order. */
export function toSeedDrafts(picks: Selection[]): SeedPlaceDraft[] {
  const counters = new Map<string, number>();
  return picks.map(({ place, cuisineTags, preset, distanceKm, hints }) => {
    const n = (counters.get(preset.code) ?? 0) + 1;
    counters.set(preset.code, n);

    const todo = ['photoUrl', 'menuPreview', 'priceLevel', 'allergenAccommodationTags'];
    if (cuisineTags.length === 0) todo.push('cuisineTags');

    return {
      placeId: `seed-${preset.code}-${String(n).padStart(3, '0')}`,
      name: place.name,
      address: place.address,
      latitude: place.lat,
      longitude: place.lng,
      cuisineTags,
      priceLevel: null,
      rating: place.rating,
      photoUrl: null,
      menuPreview: null,
      menuUrl: null,
      dietarySupportTags: place.dietary.map((d) => DIETARY_BY_CATALOG[d]),
      allergenAccommodationTags: [],
      metadataSource: 'TEAM_SEED',
      todo,
      source: {
        name: 'shopeefood',
        id: place.sourceId,
        url: place.url,
        photoUrl: place.photoUrl,
        cuisines: place.cuisines,
        categories: place.categories,
        reviewCount: place.reviewCount,
        nearestPreset: preset.id,
        distanceKm: Math.round(distanceKm * 100) / 100,
        hints,
      },
    };
  });
}
