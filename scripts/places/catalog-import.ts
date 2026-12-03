/**
 * Turns the whole catalog (build-catalog.ts output) into loadable Place rows. Pure functions, no
 * I/O: the CLI is import-catalog.ts.
 *
 * Unlike real.ts (the curated ~150 places) nothing is selected or ranked here: every catalog place
 * becomes a row, and the group picks the place, not the developer.
 *
 * - No price: priceLevel and typicalPriceVnd stay null (never earns a budget point, never
 *   excluded). Prices are not invented or estimated.
 * - photoUrl: the FE placeholder of the first cuisine (provider photos are never hot-linked).
 * - menuPreview: a fixed "not available" text; menuUrl is the ShopeeFood page of the place.
 * - dietary: only what the place names or its ShopeeFood category states.
 * - Never filled: allergenAccommodationTags (no source; guessing could harm someone).
 */
import type { Place } from '../../src/modules/place/place.types.js';
import type { CatalogPlace } from './catalog.js';
import { NO_MENU_TEXT, dietaryFromName } from './real.js';
import { mapCuisines } from './seed.js';

/** Marks rows from this importer; the curated rows use SHOPEEFOOD / SHOPEEFOOD_EST. */
export const SOURCE_CATALOG = 'SHOPEEFOOD_CATALOG';
/** Id prefix, apart from the demo rows ("seed-") and the curated rows ("real-"). */
export const CATALOG_ID_PREFIX = 'sf-';

const clip = (text: string, max: number) =>
  text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`;

const DIETARY_BY_CATALOG = { vegetarian: 'VEGETARIAN', vegan: 'VEGAN', halal: 'HALAL' } as const;

export function toCatalogRow(place: CatalogPlace): Place {
  const cuisineTags = mapCuisines(place);
  const dietary = new Set([
    ...place.dietary.map((d) => DIETARY_BY_CATALOG[d]),
    ...dietaryFromName(place.name),
  ]);
  return {
    placeId: `${CATALOG_ID_PREFIX}${place.sourceId}`,
    name: clip(place.name, 120),
    photoUrl: `/places/placeholder-${(cuisineTags[0] ?? 'VIETNAMESE').toLowerCase().replace(/_/g, '-')}.svg`,
    address: clip(place.address, 255),
    latitude: place.lat,
    longitude: place.lng,
    cuisineTags,
    priceLevel: null,
    typicalPriceVnd: null,
    rating: place.rating === null ? null : Math.round(place.rating * 10) / 10,
    menuPreview: NO_MENU_TEXT,
    menuUrl: place.url.length <= 500 ? place.url : null,
    dietarySupportTags: [...dietary],
    allergenAccommodationTags: [],
    metadataSource: SOURCE_CATALOG,
  };
}

export function toCatalogRows(places: CatalogPlace[]): Place[] {
  return places.map(toCatalogRow);
}
