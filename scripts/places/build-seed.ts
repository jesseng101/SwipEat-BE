/**
 * Picks about 150 places around the five preset reference points from the crawled ShopeeFood
 * records and writes the draft seed the team curates (docs/place-data-decision.md §3, §7).
 *
 *   npx tsx scripts/places/build-seed.ts [--infos out/infos.jsonl] [--menus out/menus.jsonl]
 *     [--out out/places.seed.draft.json]
 *
 * With --menus (crawl-menus.ts output) the price level and menu preview are filled from the menus.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

import { distanceM, toCatalogPlace } from './catalog.js';
import { applyMenu, type DishGroup } from './menu.js';
import {
  selectSeed,
  toSeedDrafts,
  type Band,
  type Preset,
  type PresetPlan,
  type SeedPlaceDraft,
} from './seed.js';
import type { DeliveryInfo } from './shopeefood.js';

const outDir = join(import.meta.dirname, 'out');
const { values: args } = parseArgs({
  options: {
    infos: { type: 'string', default: join(outDir, 'infos.jsonl') },
    menus: { type: 'string', default: join(outDir, 'menus.jsonl') },
    out: { type: 'string', default: join(outDir, 'places.seed.draft.json') },
  },
});

const presets = JSON.parse(
  readFileSync(join(import.meta.dirname, 'presets.json'), 'utf8'),
) as Preset[];

/**
 * How many places per distance band. Campus 1 sits in the dense city and carries the "more than
 * 20 eligible" scenario (§7: at least 40 places within 3 km) and the radius test (places around
 * 2.5, 4 and 7 km). The other presets are in Dĩ An / Thủ Đức, where places are scarcer.
 */
const BANDS: Record<string, Band[]> = {
  'hcmut-1': [
    { fromKm: 0, toKm: 1, take: 10 },
    { fromKm: 1, toKm: 2, take: 10 },
    { fromKm: 2, toKm: 3, take: 22 },
    { fromKm: 3, toKm: 3.5, take: 4 },
    { fromKm: 3.5, toKm: 4.5, take: 8 },
    { fromKm: 4.5, toKm: 6.5, take: 6 },
    { fromKm: 6.5, toKm: 7.5, take: 6 },
  ],
  default: [
    { fromKm: 0, toKm: 1, take: 4 },
    { fromKm: 1, toKm: 3, take: 8 },
    { fromKm: 3, toKm: 5, take: 5 },
    { fromKm: 5, toKm: 8, take: 4 },
  ],
};
const plans: PresetPlan[] = presets.map((preset) => ({
  preset,
  bands: BANDS[preset.id] ?? BANDS.default!,
  vegetarian: 2,
  unrated: preset.id === 'hcmut-1' ? 3 : 0,
}));

const places = readFileSync(args.infos, 'utf8')
  .split('\n')
  .filter(Boolean)
  .map((line) => toCatalogPlace(JSON.parse(line) as DeliveryInfo))
  .filter((place) => place !== null);

const menus = new Map<string, DishGroup[]>();
if (existsSync(args.menus)) {
  for (const line of readFileSync(args.menus, 'utf8').split('\n').filter(Boolean)) {
    const { sourceId, menu } = JSON.parse(line) as { sourceId: string; menu: DishGroup[] };
    menus.set(sourceId, menu);
  }
}

const drafts = toSeedDrafts(selectSeed(places, plans)).map((draft) => {
  const menu = menus.get(draft.source.id);
  return menu ? applyMenu(draft, menu) : draft;
});
writeFileSync(args.out, JSON.stringify(drafts, null, 2) + '\n');

report(drafts);
console.log(`[seed] written to ${args.out}`);

function report(seed: SeedPlaceDraft[]): void {
  console.log(`[seed] ${places.length} catalog places → ${seed.length} picked`);

  for (const preset of presets) {
    const own = seed.filter((p) => p.source.nearestPreset === preset.id);
    const within = (km: number) =>
      seed.filter((p) => distanceM(preset.lat, preset.lng, p.latitude, p.longitude) <= km * 1000)
        .length;
    console.log(
      `[seed] ${preset.id}: ${own.length} picked here; in the whole seed ${within(1)} within 1 km, ` +
        `${within(3)} within 3 km, ${within(5)} within 5 km`,
    );
  }

  const cuisines = new Map<string, number>();
  for (const p of seed) for (const c of p.cuisineTags) cuisines.set(c, (cuisines.get(c) ?? 0) + 1);
  console.log(
    `[seed] cuisines: ${[...cuisines]
      .sort((a, b) => b[1] - a[1])
      .map(([c, n]) => `${c} ${n}`)
      .join(', ')}`,
  );

  const vegetarian = seed.filter((p) => p.dietarySupportTags.includes('VEGETARIAN'));
  const halal = seed.filter((p) => p.source.hints.some((h) => h.startsWith('name mentions halal')));
  console.log(
    `[seed] vegetarian (source category): ${vegetarian.length}; named halal, to verify: ${halal.length}`,
  );
  console.log(`[seed] without rating: ${seed.filter((p) => p.rating === null).length}`);

  // §7 scenarios the seed must support, measured from campus 1 and campus-2-area presets.
  const c1 = presets[0]!;
  const ring = (centerKm: number) =>
    seed.filter(
      (p) => Math.abs(distanceM(c1.lat, c1.lng, p.latitude, p.longitude) / 1000 - centerKm) <= 0.5,
    ).length;
  console.log(
    `[seed] scenario ">20 eligible": ${seed.filter((p) => distanceM(c1.lat, c1.lng, p.latitude, p.longitude) <= 3000).length} within 3 km of ${c1.id} (need ≥ 40)`,
  );
  console.log(
    `[seed] scenario "effective radius": places at 2.5±0.5 km ${ring(2.5)}, 4±0.5 km ${ring(4)}, 7±0.5 km ${ring(7)} from ${c1.id} (need some of each)`,
  );
  console.log(
    `[seed] still to curate for every place: photoUrl, menuPreview, priceLevel, allergenAccommodationTags`,
  );
}
