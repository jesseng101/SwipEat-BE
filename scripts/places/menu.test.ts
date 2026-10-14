import { describe, expect, it } from 'vitest';

import {
  PREVIEW_DISH_MAX_CHARS,
  applyMenu,
  menuPreviewOf,
  priceLevelOf,
  typicalPriceVnd,
  usableDishes,
  type Dish,
  type DishGroup,
} from './menu.js';
import type { SeedPlaceDraft } from './seed.js';

let nextId = 1;
const dish = (name: string, price: number, override: Partial<Dish> = {}): Dish => ({
  id: nextId++,
  name,
  price: { value: price },
  is_active: true,
  is_available: true,
  is_deleted: false,
  ...override,
});
const group = (name: string, dishes: Dish[], override: Partial<DishGroup> = {}): DishGroup => ({
  dish_type_name: name,
  dishes,
  ...override,
});

describe('usableDishes', () => {
  it('skips the discount pseudo-group, inactive, unavailable, deleted and unpriced dishes', () => {
    const regular = dish('Cơm tấm', 45_000);
    const dishes = usableDishes([
      group('Món Đang Giảm', [dish('Dup', 40_000)], { is_group_discount: true }),
      group('Cơm', [
        regular,
        dish('Off', 40_000, { is_active: false }),
        dish('Sold out', 40_000, { is_available: false }),
        dish('Gone', 40_000, { is_deleted: true }),
        dish('Free', 0),
        { id: 999, name: 'No price' },
      ]),
    ]);

    expect(dishes).toEqual([regular]);
  });

  it('keeps a dish listed in two groups once', () => {
    const shared = dish('Phở bò', 50_000);
    expect(usableDishes([group('A', [shared]), group('B', [shared])])).toHaveLength(1);
  });
});

describe('typicalPriceVnd', () => {
  it('is the median of the main dishes, ignoring drinks and sides', () => {
    const dishes = [
      dish('Cơm', 45_000),
      dish('Cơm sườn', 55_000),
      dish('Cơm gà', 65_000),
      dish('Pepsi', 12_000),
    ];
    expect(typicalPriceVnd(dishes)).toBe(55_000);
  });

  it('averages the two middle dishes of an even count', () => {
    expect(typicalPriceVnd([dish('A', 40_000), dish('B', 50_000)])).toBe(45_000);
  });

  it('falls back to all dishes when none is a main dish', () => {
    expect(typicalPriceVnd([dish('Trà', 10_000), dish('Cà phê', 20_000)])).toBe(15_000);
  });

  it('is null without dishes', () => {
    expect(typicalPriceVnd([])).toBeNull();
  });
});

describe('priceLevelOf', () => {
  it.each([
    [null, null],
    [30_000, 'BUDGET'],
    [59_999, 'BUDGET'],
    [60_000, 'MODERATE'],
    [150_000, 'MODERATE'],
    [150_001, 'PREMIUM'],
  ])('%s → %s', (price, level) => {
    expect(priceLevelOf(price)).toBe(level);
  });
});

describe('menuPreviewOf', () => {
  it('lists the first three regular dishes in menu order, without combos or deal groups', () => {
    const groups = [
      group('Món Đang Giảm', [dish('Dup', 40_000)], { is_group_discount: true }),
      group('DEAL KHAO TẾT - GIẢM 25K', [dish('Deal cơm', 90_000)]),
      group('Cơm Truyền Thống', [
        dish('Cơm sườn + 1 Pepsi', 70_000),
        dish('Cơm   sườn bì chả', 55_000),
        dish('Canh chua', 30_000),
        dish('Cơm sườn bì chả', 55_000),
        dish('Gà chiên', 60_000),
        dish('Cá kho', 60_000),
      ]),
      group('Nước ngọt', [dish('Trà đá', 5_000)]),
    ];

    expect(menuPreviewOf(groups)).toBe('Cơm sườn bì chả · Canh chua · Gà chiên');
  });

  it('shortens long names and is null when nothing qualifies', () => {
    const long = 'Cơm gà xối mỡ đặc biệt với trứng ốp la và rau củ muối chua ngọt';
    const preview = menuPreviewOf([group('Cơm', [dish(long, 50_000)])])!;
    expect(preview.length).toBeLessThanOrEqual(PREVIEW_DISH_MAX_CHARS);
    expect(preview.endsWith('…')).toBe(true);
    expect(long.startsWith(preview.slice(0, -1))).toBe(true);
    expect(menuPreviewOf([group('Nước', [dish('Trà', 10_000)])])).toBeNull();
  });
});

describe('applyMenu', () => {
  const draft = {
    todo: ['photoUrl', 'menuPreview', 'priceLevel', 'allergenAccommodationTags'],
    priceLevel: null,
    menuPreview: null,
    source: { hints: [] as string[] },
  } as unknown as SeedPlaceDraft;
  const groups = [group('Cơm', [dish('Cơm gà', 70_000), dish('Cơm sườn', 80_000)])];

  it('fills the price level and preview and drops them from todo', () => {
    const filled = applyMenu(draft, groups);

    expect(filled.priceLevel).toBe('MODERATE');
    expect(filled.menuPreview).toBe('Cơm gà · Cơm sườn');
    expect(filled.todo).toEqual(['photoUrl', 'allergenAccommodationTags']);
    expect(filled.source.hints[0]).toContain('75,000đ');
  });

  it('keeps what the menu cannot give in todo', () => {
    const filled = applyMenu(draft, []);

    expect(filled.priceLevel).toBeNull();
    expect(filled.todo).toContain('priceLevel');
    expect(filled.todo).toContain('menuPreview');
  });
});
