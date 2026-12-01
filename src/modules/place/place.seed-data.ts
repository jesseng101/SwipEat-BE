import { CUISINE_OPTIONS } from '../../config/constants.js';
import type { Allergy, Cuisine, Dietary, PriceLevel } from '../context/context.types.js';
import { priceLevelFromVnd } from './place.mapping.js';
import type { Place } from './place.types.js';

/**
 * MVP place catalog (docs/place-data-decision.md §3, §7): a deterministic, team-managed demo dataset.
 *
 * IMPORTANT: these places are INVENTED demo data around the five create-room presets. Names and
 * addresses are fictional and every tag (price, dietary, allergen) is made up to exercise the
 * rules. Never present it as real allergy advice. Before a real release the team must replace it
 * with curated places, real photos (`photoUrl`) and verified tags.
 *
 * Everything below is derived by arithmetic from the index, so the same code always produces the
 * same places and QA can compute expected decks by hand (NFR-06).
 */

export const SEED_SOURCE = 'TEAM_SEED';

interface Cluster {
  key: string;
  latitude: number;
  longitude: number;
  /** Ring places generated around the preset (all inside 3 km) */
  count: number;
  area: string;
  /** Shifts the cuisine rotation so clusters do not look identical */
  cuisineOffset: number;
}

/** Same reference points as the FE presets (src/data/preset-places.ts). */
const CLUSTERS: readonly Cluster[] = [
  {
    key: 'hcmut1',
    latitude: 10.7733495,
    longitude: 106.6596319,
    count: 52,
    area: 'Lý Thường Kiệt, Quận 10',
    cuisineOffset: 0,
  },
  {
    key: 'hcmut2',
    latitude: 10.8797358,
    longitude: 106.8061911,
    count: 30,
    area: 'ĐHQG-HCM, Dĩ An',
    cuisineOffset: 4,
  },
  {
    key: 'ktxa',
    latitude: 10.8797952,
    longitude: 106.8085906,
    count: 20,
    area: 'Ký túc xá khu A, Dĩ An',
    cuisineOffset: 7,
  },
  {
    key: 'ktxb',
    latitude: 10.8836771,
    longitude: 106.7811436,
    count: 20,
    area: 'Ký túc xá khu B, Dĩ An',
    cuisineOffset: 2,
  },
  {
    key: 'nvh',
    latitude: 10.8752507,
    longitude: 106.8005292,
    count: 20,
    area: 'Nhà Văn hóa Sinh viên, Dĩ An',
    cuisineOffset: 9,
  },
];

const NAME_STEMS: Record<Cuisine, readonly string[]> = {
  VIETNAMESE: [
    'Cơm Tấm Cô Ba',
    'Phở Nhà Mình',
    'Bún Bò Chợ Cũ',
    'Bánh Mì Hẻm Nhỏ',
    'Hủ Tiếu Sáu Lúa',
    'Cơm Gà Xối Mỡ',
    'Bún Riêu Cua Đồng',
    'Quán Cơm Bình Dân',
  ],
  CHINESE: [
    'Dimsum Hoa Viên',
    'Mì Vịt Tiềm Hai Tài',
    'Hoành Thánh Chú Tư',
    'Cơm Chiên Dương Châu',
    'Lẩu Hồng Kông Đại Phát',
    'Vịt Quay Lạp Xưởng',
    'Há Cảo Tứ Xuyên',
    'Bánh Bao Thọ Phát',
  ],
  JAPANESE: [
    'Sushi Kaze',
    'Ramen Tanuki',
    'Cơm Donburi Hanami',
    'Udon Sakura',
    'Bento Mori',
    'Takoyaki Nobu',
    'Izakaya Tsuki',
    'Katsu Sando Ichi',
  ],
  KOREAN: [
    'Tokbokki Gấu Nâu',
    'Kimbap Hàn Sơn',
    'Gà Rán Seoul Night',
    'Nướng Hàn Gangnam',
    'Mì Lạnh Busan',
    'Canh Kimchi Mẹ Nấu',
    'Bibimbap Daon',
    'Lẩu Quân Đội Haneul',
  ],
  THAI: [
    'Lẩu Thái Tomyum 9',
    'Pad Thai Bangkok Corner',
    'Cơm Thái Chiang Mai',
    'Gỏi Xoài Thái Lan',
    'Bò Nướng Thái Siam',
    'Xôi Xoài Mango Tango',
    'Mì Thái Krabi',
    'Chè Thái Lục Bảo',
  ],
  INDIAN: [
    'Curry House Mumbai',
    'Naan & Masala',
    'Biryani Delhi 88',
    'Tandoori Corner',
    'Thali Ganesh',
    'Dosa Chennai',
    'Masala Kitchen Punjab',
    'Samosa Bazaar',
  ],
  ITALIAN: [
    'Pizza Nonna Rosa',
    'Pasta Fresca Roma',
    'Mì Ý Trattoria Nhỏ',
    'Lasagna Bella Vita',
    'Pizza Lò Củi Napoli',
    'Risotto Verona',
    'Gelato & Panini Siena',
    'Spaghetti Trứ Danh',
  ],
  AMERICAN: [
    'Burger Phố Cổ',
    'Steak House Texas Mini',
    'BBQ Ribs Memphis',
    'Diner Route 66',
    'Hotdog Brooklyn',
    'Mac & Cheese Boston',
    'Sandwich Chicago Deli',
    'Wings & Fries Dallas',
  ],
  FAST_FOOD: [
    'Gà Rán Giòn Tan',
    'Burger Nhanh Express',
    'Khoai Tây Lắc Phô Mai',
    'Cơm Hộp Tiện Lợi',
    'Gà Sốt Cay Fast',
    'Sandwich Kẹp Nhanh',
    'Pizza Mini Hộp',
    'Combo Ăn Trưa 30 Phút',
  ],
  BBQ_HOTPOT: [
    'Lẩu Nướng Tại Bàn Ba Con Sói',
    'Nướng Ngói Đồng Quê',
    'Lẩu Bò Nhúng Dấm',
    'Lẩu Gà Lá É',
    'Nướng Than Hoa Sài Gòn',
    'Lẩu Cá Kèo',
    'Xiên Nướng Vỉa Hè',
    'Lẩu Mắm Miền Tây',
  ],
  CAFE_DESSERT: [
    'Trà Sữa Mây Chiều',
    'Chè Bà Năm',
    'Cà Phê Sân Vườn Gió',
    'Tiệm Bánh Nắng Mới',
    'Kem Dừa Bến Tre',
    'Sinh Tố Trái Cây Tươi',
    'Bánh Flan Cà Phê',
    'Yogurt Đá Sài Gòn',
  ],
};

const MENU_PREVIEWS: Record<Cuisine, readonly string[]> = {
  VIETNAMESE: [
    'Cơm tấm sườn bì chả · Canh chua · Trà đá',
    'Phở tái nạm · Quẩy · Trà đá',
    'Bún bò Huế · Chả cua · Nước mía',
    'Bánh mì thịt nguội · Cà phê sữa đá',
  ],
  CHINESE: [
    'Dimsum tôm · Há cảo · Trà ô long',
    'Mì vịt tiềm · Hoành thánh · Trà nóng',
    'Cơm chiên Dương Châu · Canh bí đao',
    'Vịt quay · Bánh bao · Trà gừng',
  ],
  JAPANESE: [
    'Sushi cá hồi · Miso soup · Trà xanh',
    'Ramen shoyu · Gyoza · Trà lúa mạch',
    'Cơm donburi bò · Salad · Trà đá',
    'Udon tempura · Cơm trắng',
  ],
  KOREAN: [
    'Tokbokki phô mai · Kimbap · Trà đào',
    'Gà rán sốt Hàn · Bia không cồn',
    'Bibimbap · Canh kimchi · Trà lúa mạch',
    'Mì lạnh · Chả cá Hàn',
  ],
  THAI: [
    'Lẩu Thái hải sản · Rau nhúng · Trà đá',
    'Pad Thai · Gỏi xoài · Nước dừa',
    'Cơm gà Thái · Canh Tom Yum',
    'Xôi xoài · Chè Thái',
  ],
  INDIAN: [
    'Cà ri gà · Naan bơ tỏi · Lassi',
    'Biryani cừu · Raita · Trà masala',
    'Thali rau củ · Cơm · Papad',
    'Dosa nhân khoai · Chutney',
  ],
  ITALIAN: [
    'Pizza margherita · Salad · Nước chanh',
    'Mì Ý bò bằm · Bánh mì bơ tỏi',
    'Lasagna · Súp cà chua',
    'Risotto nấm · Nước ép cam',
  ],
  AMERICAN: [
    'Burger bò phô mai · Khoai chiên · Cola',
    'Steak bò · Khoai nghiền · Salad',
    'Sườn BBQ · Bắp nướng · Nước chanh',
    'Hotdog · Khoai lắc · Soda',
  ],
  FAST_FOOD: [
    'Gà rán 2 miếng · Khoai chiên · Pepsi',
    'Burger gà · Khoai tây · Trà đào',
    'Cơm hộp gà teriyaki · Canh',
    'Combo sandwich · Nước ngọt',
  ],
  BBQ_HOTPOT: [
    'Lẩu bò nhúng dấm · Rau · Trà đá',
    'Nướng thập cẩm · Rau sống · Bia hơi',
    'Lẩu gà lá é · Bún · Trà tắc',
    'Xiên nướng · Cơm cháy',
  ],
  CAFE_DESSERT: [
    'Trà sữa trân châu · Bánh flan',
    'Chè khúc bạch · Trà vải',
    'Cà phê muối · Bánh croissant',
    'Kem dừa · Sinh tố bơ',
  ],
};

/**
 * Typical spend per person (VND) for a price level, inside its BR-17 band and away from the
 * bounds; the boundary prices themselves are the scenario places 119–122.
 */
function typicalPriceFor(level: PriceLevel | null, index: number): number | null {
  switch (level) {
    case 'BUDGET':
      return 30_000 + ((index * 7) % 6) * 5_000; // 30k … 55k
    case 'MODERATE':
      return 70_000 + ((index * 11) % 8) * 10_000; // 70k … 140k
    case 'PREMIUM':
      return 180_000 + ((index * 13) % 6) * 20_000; // 180k … 280k
    default:
      return null;
  }
}

const PRICE_PATTERN: readonly (PriceLevel | null)[] = [
  null,
  'BUDGET',
  'BUDGET',
  'MODERATE',
  'MODERATE',
  'PREMIUM',
  'BUDGET',
];

/** Allergens each rotation slot can verifiably accommodate; slot 0 = nothing verified. */
const ALLERGEN_ROTATION: readonly (readonly Allergy[])[] = [
  [],
  ['PEANUTS'],
  ['PEANUTS', 'TREE_NUTS', 'SESAME'],
  ['MILK', 'EGGS', 'SOY', 'WHEAT'],
  ['SOY', 'SESAME'],
  ['MILK', 'EGGS'],
];

/** Ring indices of hcmut1 that are verified HALAL (exactly four places inside 3 km). */
const HCMUT1_HALAL_INDICES: ReadonlySet<number> = new Set([7, 19, 31, 43]);

/** Allergen overrides: the only places (none in ktxb) that accommodate FISH / CRUSTACEAN_SHELLFISH. */
const SEAFOOD_SAFE: Readonly<Record<string, readonly Allergy[]>> = {
  'seed-hcmut1-010': ['FISH', 'CRUSTACEAN_SHELLFISH', 'PEANUTS'],
  'seed-hcmut1-022': ['FISH', 'CRUSTACEAN_SHELLFISH', 'MILK'],
  'seed-ktxa-006': ['FISH', 'CRUSTACEAN_SHELLFISH', 'SOY'],
  'seed-hcmut2-011': ['FISH', 'SESAME'],
};

const LETTERS = ['A', 'B', 'C', 'D'] as const;

/** Scenario places seed-hcmut1-119 … -122 (BR-17 bounds). */
export const BOUNDARY_PRICES_VND = [59_999, 60_000, 150_000, 150_001] as const;

function pad(value: number): string {
  return String(value).padStart(3, '0');
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function round6(value: number): number {
  return Math.round(value * 1e6) / 1e6;
}

/** Point `distanceKm` away from the cluster centre in the given bearing (flat-earth, fine under 10 km). */
function offsetPoint(cluster: Cluster, distanceKm: number, bearingDeg: number) {
  const rad = (bearingDeg * Math.PI) / 180;
  const latitude = cluster.latitude + (distanceKm * Math.cos(rad)) / 111.32;
  const longitude =
    cluster.longitude +
    (distanceKm * Math.sin(rad)) / (111.32 * Math.cos((cluster.latitude * Math.PI) / 180));
  return { latitude: round6(latitude), longitude: round6(longitude) };
}

function dietaryFor(cuisine: Cuisine, index: number): Dietary[] {
  switch (cuisine) {
    case 'VIETNAMESE':
      if (index % 15 === 0) return ['VEGAN'];
      return index % 5 === 0 ? ['VEGETARIAN'] : [];
    case 'JAPANESE':
      return index % 4 === 0 ? ['VEGETARIAN'] : [];
    case 'INDIAN':
      return index % 2 === 0 ? ['VEGETARIAN'] : ['VEGAN', 'GLUTEN_FREE'];
    case 'CAFE_DESSERT':
      return index % 3 === 0 ? ['GLUTEN_FREE'] : [];
    default:
      return [];
  }
}

function buildPlace(
  cluster: Cluster,
  index: number,
  overrides: Partial<Place> & { distanceKm: number; bearingDeg: number },
): Place {
  const cuisine =
    overrides.cuisineTags?.[0] ??
    CUISINE_OPTIONS[(index + cluster.cuisineOffset) % CUISINE_OPTIONS.length]!;
  const second = CUISINE_OPTIONS[(index + cluster.cuisineOffset + 3) % CUISINE_OPTIONS.length]!;
  const cuisineTags: Cuisine[] =
    index % 4 === 0 && second !== cuisine ? [cuisine, second] : [cuisine];

  const stems = NAME_STEMS[cuisine];
  const round = Math.floor(index / stems.length);
  const name =
    round === 0 ? stems[index % stems.length]! : `${stems[index % stems.length]!} ${round + 1}`;
  const menus = MENU_PREVIEWS[cuisine];
  const rated = index % 9 !== 0;
  const placeId = `seed-${cluster.key}-${pad(index)}`;
  const { distanceKm, bearingDeg, ...rest } = overrides;
  const priceLevel =
    'priceLevel' in rest ? (rest.priceLevel ?? null) : PRICE_PATTERN[index % PRICE_PATTERN.length]!;

  return {
    placeId,
    name,
    photoUrl: `/places/placeholder-${cuisine.toLowerCase().replace(/_/g, '-')}.svg`,
    address: `Khu vực ${cluster.area}, TP.HCM (dữ liệu demo)`,
    ...offsetPoint(cluster, distanceKm, bearingDeg),
    cuisineTags,
    priceLevel,
    typicalPriceVnd: typicalPriceFor(priceLevel, index),
    rating: rated ? round1(3.4 + ((index * 7) % 17) / 10) : null,
    menuPreview: menus[index % menus.length]!,
    menuUrl: null,
    dietarySupportTags: dietaryFor(cuisine, index),
    allergenAccommodationTags: [...ALLERGEN_ROTATION[index % ALLERGEN_ROTATION.length]!],
    metadataSource: SEED_SOURCE,
    ...rest,
  };
}

/** Controlled test scenarios in hcmut1 (indices 101+), documented in docs/place-data-decision.md §7. */
function scenarioPlaces(cluster: Cluster): Place[] {
  const places: Place[] = [];
  const add = (index: number, distanceKm: number, bearingDeg: number, extra: Partial<Place> = {}) =>
    places.push(
      buildPlace(cluster, index, {
        distanceKm,
        bearingDeg,
        // Plain, fully predictable defaults for scenario places.
        cuisineTags: ['VIETNAMESE'],
        priceLevel: 'MODERATE',
        rating: 4.4,
        dietarySupportTags: [],
        allergenAccommodationTags: [],
        ...extra,
      }),
    );

  // Effective radius (AC-05.1): ~2.5 km, ~4 km and ~7 km from the preset.
  [101, 102, 103, 104].forEach((i, n) =>
    add(i, 2.5, 20 + n * 90, { name: `Quán Bán Kính 2,5 km ${LETTERS[n]}` }),
  );
  [105, 106, 107, 108].forEach((i, n) =>
    add(i, 4, 50 + n * 90, { name: `Quán Bán Kính 4 km ${LETTERS[n]}` }),
  );
  [109, 110, 111, 112].forEach((i, n) =>
    add(i, 7, 80 + n * 90, { name: `Quán Bán Kính 7 km ${LETTERS[n]}` }),
  );
  // Equal score, rating and distance: only the placeId tie-break separates them.
  add(113, 0.8, 45, { name: 'Quán Đồng Hạng A', priceLevel: 'BUDGET', rating: 4.9 });
  add(114, 0.8, 45, { name: 'Quán Đồng Hạng B', priceLevel: 'BUDGET', rating: 4.9 });
  // Unrated places that would rank first if a missing rating counted as high.
  add(115, 0.2, 300, { name: 'Quán Chưa Có Điểm A', priceLevel: 'BUDGET', rating: null });
  add(116, 0.2, 120, { name: 'Quán Chưa Có Điểm B', priceLevel: 'BUDGET', rating: null });
  // Unknown price: never earns a budget point, never excluded.
  add(117, 0.9, 200, { name: 'Quán Chưa Có Giá A', priceLevel: null, rating: 4.8 });
  add(118, 0.9, 330, { name: 'Quán Chưa Có Giá B', priceLevel: null, rating: 4.8 });
  // Budget bounds (Spec v1.1 BR-17, §11 QA): just below / exactly at / just above 60k and 150k.
  // Low rating and no constraint tags, so they never change the other scenarios.
  BOUNDARY_PRICES_VND.forEach((vnd, n) =>
    add(119 + n, 2.9, 15 + n * 90, {
      name: `Quán Biên Giá ${vnd.toLocaleString('vi-VN')}đ`,
      priceLevel: priceLevelFromVnd(vnd),
      typicalPriceVnd: vnd,
      rating: 3.4,
    }),
  );
  return places;
}

/** All demo places, ordered by placeId inside each cluster. Pure and deterministic. */
export function buildSeedPlaces(): Place[] {
  const places: Place[] = [];
  for (const cluster of CLUSTERS) {
    for (let index = 1; index <= cluster.count; index++) {
      const distanceKm = 0.25 + ((index * 3) % 13) * 0.2; // 0.25 … 2.65 km
      const bearingDeg = (index * 137.508) % 360; // golden angle: even spread
      const place = buildPlace(cluster, index, { distanceKm, bearingDeg });
      if (cluster.key === 'hcmut1' && HCMUT1_HALAL_INDICES.has(index)) {
        place.dietarySupportTags = ['HALAL'];
      }
      const seafood = SEAFOOD_SAFE[place.placeId];
      if (seafood) place.allergenAccommodationTags = [...seafood];
      places.push(place);
    }
    if (cluster.key === 'hcmut1') places.push(...scenarioPlaces(cluster));
  }
  return places;
}
