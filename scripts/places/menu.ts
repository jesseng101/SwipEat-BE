/**
 * Price level and menu preview of a place, from its menu (ShopeeFood `get_delivery_dishes`).
 * The list API (`get_infos`) no longer returns prices, but the menu has a price per dish.
 * Pure functions, no I/O – the crawler is crawl-menus.ts.
 */
import type { PriceLevel } from '../../src/modules/context/context.types.js';
import { normalizeName } from './catalog.js';
import type { SeedPlaceDraft } from './seed.js';

export interface Dish {
  id: number;
  name: string;
  price?: { value?: number };
  is_active?: boolean;
  is_available?: boolean;
  is_deleted?: boolean;
}

/** One entry of `reply.menu_infos`. */
export interface DishGroup {
  dish_type_name: string;
  /** Only set on the "Món Đang Giảm" pseudo-group that repeats discounted dishes. */
  is_group_discount?: boolean;
  dishes: Dish[];
}

/** Below this a dish is a drink, side or topping, not a main dish. */
export const MAIN_DISH_MIN_VND = 25_000;
/** place-data-decision §4.2: under 60,000 BUDGET, 60,000–150,000 MODERATE, over 150,000 PREMIUM. */
export const BUDGET_BELOW_VND = 60_000;
export const PREMIUM_ABOVE_VND = 150_000;
export const PREVIEW_DISHES = 3;
export const PREVIEW_DISH_MAX_CHARS = 40;

/** Deals, combos, drinks and extras are not what a place is known for. */
const NOT_A_MAIN_GROUP = /deal|giảm|combo|ưu đãi|khuyến mãi|thêm|nước|đồ uống|topping/iu;

/** Orderable dishes with a price, each once, from every group but the discount pseudo-group. */
export function usableDishes(groups: DishGroup[]): Dish[] {
  const dishes = new Map<number, Dish>();
  for (const group of groups) {
    if (group.is_group_discount) continue;
    for (const dish of group.dishes) {
      const orderable = dish.is_active !== false && dish.is_available !== false && !dish.is_deleted;
      if (orderable && (dish.price?.value ?? 0) > 0 && !dishes.has(dish.id))
        dishes.set(dish.id, dish);
    }
  }
  return [...dishes.values()];
}

/** Median price of the main dishes (all dishes when none reaches MAIN_DISH_MIN_VND); null for no dishes. */
export function typicalPriceVnd(dishes: Dish[]): number | null {
  const prices = dishes.map((dish) => dish.price!.value!).sort((a, b) => a - b);
  const mains = prices.filter((price) => price >= MAIN_DISH_MIN_VND);
  const pool = mains.length > 0 ? mains : prices;
  if (pool.length === 0) return null;

  const middle = Math.floor(pool.length / 2);
  return pool.length % 2 ? pool[middle]! : Math.round((pool[middle - 1]! + pool[middle]!) / 2);
}

export function priceLevelOf(priceVnd: number | null): PriceLevel | null {
  if (priceVnd === null) return null;
  if (priceVnd < BUDGET_BELOW_VND) return 'BUDGET';
  return priceVnd <= PREMIUM_ABOVE_VND ? 'MODERATE' : 'PREMIUM';
}

/**
 * "Cơm tấm sườn bì chả · Canh chua · Trà đá": the first dishes of the regular groups, in menu
 * order. Combos ("… + 1 Pepsi") and deal groups are skipped. Null when nothing qualifies.
 */
export function menuPreviewOf(groups: DishGroup[]): string | null {
  const names = new Map<string, string>();
  for (const group of groups) {
    if (group.is_group_discount || NOT_A_MAIN_GROUP.test(group.dish_type_name)) continue;
    for (const dish of usableDishes([group])) {
      const name = dish.name.replace(/\s+/g, ' ').trim();
      if (name.includes('+') || dish.price!.value! < MAIN_DISH_MIN_VND) continue;
      if (!names.has(normalizeName(name))) names.set(normalizeName(name), shorten(name));
    }
  }
  const preview = [...names.values()].slice(0, PREVIEW_DISHES);
  return preview.length > 0 ? preview.join(' · ') : null;
}

function shorten(name: string): string {
  return name.length <= PREVIEW_DISH_MAX_CHARS
    ? name
    : `${name.slice(0, PREVIEW_DISH_MAX_CHARS - 1).trimEnd()}…`;
}

/** The draft with the price level and menu preview the menu gives; fields it cannot give stay in `todo`. */
export function applyMenu(draft: SeedPlaceDraft, groups: DishGroup[]): SeedPlaceDraft {
  const price = typicalPriceVnd(usableDishes(groups));
  const priceLevel = priceLevelOf(price);
  const menuPreview = menuPreviewOf(groups);

  return {
    ...draft,
    priceLevel,
    menuPreview,
    todo: draft.todo.filter(
      (field) =>
        !(field === 'priceLevel' && priceLevel) && !(field === 'menuPreview' && menuPreview),
    ),
    source: {
      ...draft.source,
      hints: price
        ? [
            ...draft.source.hints,
            `price level from the menu: typical main dish ${price.toLocaleString('en-US')}đ`,
          ]
        : draft.source.hints,
    },
  };
}
