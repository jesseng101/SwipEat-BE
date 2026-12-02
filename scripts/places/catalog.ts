/**
 * Pure transforms from raw source records to catalog entries. No I/O, so they are unit-tested.
 *
 * The catalog keeps source values as they are (avg price in VND, source cuisine and category
 * labels). Mapping them to SwipEat's controlled selections (Budget/Moderate/Premium, cuisine
 * list) is the app's mapping layer, not this tooling.
 */
import type { DeliveryInfo } from './shopeefood.js';

/** Dietary values the catalog can assert from source data. Allergy safety is filled by hand. */
export type Dietary = 'vegetarian' | 'vegan' | 'halal';

export interface CatalogPlace {
  source: 'shopeefood';
  sourceId: string;
  name: string;
  address: string;
  lat: number;
  lng: number;
  /** 0–5 as shown by ShopeeFood; null when the place has no reviews. */
  rating: number | null;
  reviewCount: number;
  /** Average price per person in VND; null when the source does not show one. */
  avgPriceVnd: number | null;
  categories: string[];
  cuisines: string[];
  photoUrl: string | null;
  url: string;
  dietary: Dietary[];
  /** OSM element that contributed tags, e.g. "node/123". */
  osmId: string | null;
}

export interface OsmPlace {
  id: string;
  name: string;
  lat: number;
  lng: number;
  tags: Record<string, string>;
}

/** ShopeeFood category for vegetarian restaurants. */
const VEGETARIAN_CATEGORY = 'Ăn chay';
/** Categories that are not places to eat at. */
export const NON_FOOD_CATEGORIES = new Set(['Shop Online']);
/** An OSM element this close to a ShopeeFood place, with a matching name, is the same place. */
export const OSM_MATCH_RADIUS_M = 75;

/**
 * Converts one get_infos entry. Returns null for records that cannot be a catalog place:
 * not the food service, no usable coordinates, or only non-food categories.
 */
export function toCatalogPlace(info: DeliveryInfo): CatalogPlace | null {
  const coordinate = toCoordinate(info.position);
  if (info.foody_service_id !== 1 || !coordinate) return null;

  const categories = info.categories ?? [];
  if (categories.length > 0 && categories.every((c) => NON_FOOD_CATEGORIES.has(c))) return null;

  const reviewCount = info.rating?.total_review ?? 0;
  return {
    source: 'shopeefood',
    sourceId: String(info.restaurant_id),
    name: info.name.trim(),
    address: info.address.trim(),
    lat: coordinate.lat,
    lng: coordinate.lng,
    rating: reviewCount > 0 && info.rating?.avg ? info.rating.avg : null,
    reviewCount,
    avgPriceVnd: parsePriceVnd(info.price_range?.resource_args?.[0]),
    categories,
    cuisines: info.cuisines ?? [],
    photoUrl: largestPhoto(info.photos),
    url: info.url,
    dietary: categories.includes(VEGETARIAN_CATEGORY) ? ['vegetarian'] : [],
    osmId: null,
  };
}

/** "55k" → 55000, "1.2tr" → 1200000, "45.000đ" → 45000; anything else → null. */
export function parsePriceVnd(text: string | undefined): number | null {
  if (!text) return null;
  const match = /^([\d.,]+)\s*(k|tr|đ)?$/i.exec(text.trim());
  if (!match) return null;

  const [, digits = '', unit = 'đ'] = match;
  const lower = unit.toLowerCase();
  // "45.000đ" uses "." as a thousands separator; "1.2tr" / "1,5tr" use it as a decimal point.
  const amount =
    lower === 'đ' ? Number(digits.replace(/[.,]/g, '')) : Number(digits.replace(',', '.'));
  if (!Number.isFinite(amount) || amount <= 0) return null;

  const factor = lower === 'k' ? 1_000 : lower === 'tr' ? 1_000_000 : 1;
  return Math.round(amount * factor);
}

/** Lower-case, no diacritics, letters and digits only – for comparing names across sources. */
export function normalizeName(name: string): string {
  return name
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/đ/gi, 'd')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** Great-circle distance in metres (haversine). */
export function distanceM(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const a =
    Math.sin(toRad(lat2 - lat1) / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(toRad(lng2 - lng1) / 2) ** 2;
  return 2 * 6_371_000 * Math.asin(Math.sqrt(a));
}

/** Dietary values stated by OSM `diet:*` tags (`yes` or `only`). */
export function osmDietary(tags: Record<string, string>): Dietary[] {
  const states = (key: string) => tags[key] === 'yes' || tags[key] === 'only';
  const dietary: Dietary[] = [];
  if (states('diet:vegetarian')) dietary.push('vegetarian');
  if (states('diet:vegan')) dietary.push('vegan');
  if (states('diet:halal')) dietary.push('halal');
  return dietary;
}

/**
 * The OSM element describing the same place: within OSM_MATCH_RADIUS_M and one normalized name
 * contains the other. The nearest qualifying element wins; null when none qualifies.
 */
export function findOsmMatch(place: CatalogPlace, candidates: OsmPlace[]): OsmPlace | null {
  const name = normalizeName(place.name);
  let best: { osm: OsmPlace; distance: number } | null = null;

  for (const osm of candidates) {
    const distance = distanceM(place.lat, place.lng, osm.lat, osm.lng);
    if (distance > OSM_MATCH_RADIUS_M) continue;
    const osmName = normalizeName(osm.name);
    if (!osmName || !(name.includes(osmName) || osmName.includes(name))) continue;
    if (!best || distance < best.distance) best = { osm, distance };
  }
  return best?.osm ?? null;
}

/** Adds the dietary values of a matched OSM element. */
export function withOsmTags(place: CatalogPlace, osm: OsmPlace): CatalogPlace {
  const dietary = [...new Set([...place.dietary, ...osmDietary(osm.tags)])].sort();
  return { ...place, dietary, osmId: osm.id };
}

function toCoordinate(position: DeliveryInfo['position']): { lat: number; lng: number } | null {
  const lat = position?.latitude;
  const lng = position?.longitude;
  if (typeof lat !== 'number' || typeof lng !== 'number') return null;
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180 || (lat === 0 && lng === 0)) return null;
  return { lat, lng };
}

function largestPhoto(photos: DeliveryInfo['photos']): string | null {
  if (!photos || photos.length === 0) return null;
  return photos.reduce((best, photo) => (photo.width > best.width ? photo : best)).value;
}
