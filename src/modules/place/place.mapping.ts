import type { Cuisine, Dietary, PriceLevel } from '../context/context.types.js';

/**
 * Provider values → controlled selections (data decision §6). Not used by the MVP seed;
 * it lets a real provider be plugged in later without touching the ranking rules.
 * Principles: hard-constraint tags list a value only when the source positively states it;
 * an unmapped preference value contributes 0 points and never excludes a place.
 */

const GOOGLE_PRICE_LEVELS: Record<string, PriceLevel> = {
  PRICE_LEVEL_INEXPENSIVE: 'BUDGET',
  PRICE_LEVEL_MODERATE: 'MODERATE',
  PRICE_LEVEL_EXPENSIVE: 'PREMIUM',
  PRICE_LEVEL_VERY_EXPENSIVE: 'PREMIUM',
};

export function mapGooglePriceLevel(value: string | null | undefined): PriceLevel | null {
  return (value && GOOGLE_PRICE_LEVELS[value]) || null;
}

/** [prefix or exact Google place type, cuisine] – first matching rule per type wins. */
const GOOGLE_TYPE_RULES: ReadonlyArray<readonly [string, Cuisine]> = [
  ['vietnamese_', 'VIETNAMESE'],
  ['chinese_', 'CHINESE'],
  ['japanese_', 'JAPANESE'],
  ['sushi_', 'JAPANESE'],
  ['ramen_restaurant', 'JAPANESE'],
  ['korean_', 'KOREAN'],
  ['thai_', 'THAI'],
  ['indian_restaurant', 'INDIAN'],
  ['italian_', 'ITALIAN'],
  ['pizza_restaurant', 'ITALIAN'],
  ['american_restaurant', 'AMERICAN'],
  ['hamburger_restaurant', 'AMERICAN'],
  ['steak_house', 'AMERICAN'],
  ['fast_food_restaurant', 'FAST_FOOD'],
  ['barbecue_restaurant', 'BBQ_HOTPOT'],
  ['cafe', 'CAFE_DESSERT'],
  ['bakery', 'CAFE_DESSERT'],
  ['dessert_shop', 'CAFE_DESSERT'],
  ['ice_cream_shop', 'CAFE_DESSERT'],
];

/** Distinct mapped cuisines (at most 3, in first-seen order); unmapped types are dropped. */
export function mapGoogleTypesToCuisines(types: readonly string[]): Cuisine[] {
  const result: Cuisine[] = [];
  for (const type of types) {
    const rule = GOOGLE_TYPE_RULES.find(([key]) => type === key || type.startsWith(key));
    if (rule && !result.includes(rule[1])) result.push(rule[1]);
  }
  return result.slice(0, 3);
}

/** OSM `diet:*` tags: only `yes` and `only` count; `limited`, `no` or missing do not. */
export function mapOsmDietary(tags: Readonly<Record<string, string | undefined>>): Dietary[] {
  const supported = (key: string) => tags[key] === 'yes' || tags[key] === 'only';
  const result: Dietary[] = [];
  if (supported('diet:vegetarian')) result.push('VEGETARIAN');
  if (supported('diet:vegan')) result.push('VEGAN');
  if (supported('diet:halal')) result.push('HALAL');
  if (supported('diet:gluten_free')) result.push('GLUTEN_FREE');
  return result;
}
