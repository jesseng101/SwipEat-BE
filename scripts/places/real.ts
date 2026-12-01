/**
 * Turns the seed draft (build-seed.ts + crawl-menus.ts) into loadable Place rows, filling what
 * the source does not give. Pure functions, no I/O – the CLI is import-real.ts.
 *
 * Filled values:
 * - photoUrl: the FE placeholder of the first cuisine (provider photos are never hot-linked).
 * - typicalPriceVnd / priceLevel without a menu price: median of the picked places that share the
 *   first cuisine (of all picked places when none does); the row is marked SHOPEEFOOD_EST.
 * - menuPreview without a menu: a fixed "not available" text.
 * - dietary: only what the place's own name states.
 * Never filled: allergenAccommodationTags (no source; guessing could harm someone) and rating.
 */
import type { Dietary } from '../../src/modules/context/context.types.js';
import type { Place } from '../../src/modules/place/place.types.js';
import { normalizeName } from './catalog.js';
import { priceLevelOf } from './menu.js';
import type { SeedPlaceDraft } from './seed.js';

export const SOURCE_MENU = 'SHOPEEFOOD';
export const SOURCE_ESTIMATED = 'SHOPEEFOOD_EST';
export const NO_MENU_TEXT = 'Chưa có thông tin thực đơn';

/** "chay" is matched with its diacritics intact, so "chạy" / "cháy" do not count. */
export function dietaryFromName(name: string): Dietary[] {
  const words = ` ${name
    .normalize('NFC')
    .toLowerCase()
    .split(/[^\p{L}]+/u)
    .join(' ')} `;
  const has = (word: string) => words.includes(` ${word} `);
  const tags: Dietary[] = [];
  // A name that also offers "mặn" (meat) dishes does not prove a vegetarian kitchen.
  if (!has('mặn')) {
    if (has('vegan') || has('thuần chay')) tags.push('VEGAN');
    if (tags.length > 0 || has('chay') || has('vegetarian') || has('veggie'))
      tags.push('VEGETARIAN');
  }
  if (normalizeName(name).split(' ').includes('halal')) tags.push('HALAL');
  return tags;
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? sorted[middle]!
    : Math.round((sorted[middle - 1]! + sorted[middle]!) / 2);
}

const clip = (text: string, max: number) =>
  text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`;

/** `prices` maps a ShopeeFood id to the typical main-dish price read from its menu. */
export function toRealPlaces(drafts: SeedPlaceDraft[], prices: Map<string, number>): Place[] {
  const known = (list: SeedPlaceDraft[]) =>
    list.flatMap((d) => (prices.has(d.source.id) ? [prices.get(d.source.id)!] : []));
  const overall = median(known(drafts));

  return drafts.map((draft) => {
    const cuisine = draft.cuisineTags[0];
    const fromMenu = prices.get(draft.source.id);
    const price =
      fromMenu ?? median(known(drafts.filter((d) => d.cuisineTags[0] === cuisine))) ?? overall;

    return {
      // "real-" keeps these apart from the demo rows, which use the "seed-" prefix.
      placeId: draft.placeId.replace(/^seed-/, 'real-'),
      name: clip(draft.name, 120),
      photoUrl: `/places/placeholder-${(cuisine ?? 'VIETNAMESE').toLowerCase().replace(/_/g, '-')}.svg`,
      address: clip(draft.address, 255),
      latitude: draft.latitude,
      longitude: draft.longitude,
      cuisineTags: draft.cuisineTags,
      priceLevel: priceLevelOf(price),
      typicalPriceVnd: price,
      rating: draft.rating === null ? null : Math.round(draft.rating * 10) / 10,
      menuPreview: clip(draft.menuPreview ?? NO_MENU_TEXT, 255),
      menuUrl: draft.source.url.length <= 500 ? draft.source.url : null,
      dietarySupportTags: dietaryFromName(draft.name),
      allergenAccommodationTags: [],
      metadataSource: fromMenu === undefined ? SOURCE_ESTIMATED : SOURCE_MENU,
    };
  });
}
