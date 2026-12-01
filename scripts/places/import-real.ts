/**
 * Loads the real places into the `places` table of DATABASE_URL (idempotent upsert by id; other
 * rows are left untouched).
 *
 *   npx tsx scripts/places/import-real.ts [--out scripts/places/out]
 */
import 'dotenv/config';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

import { prisma } from '../../src/lib/prisma.js';
import { toPlaceRow } from '../../src/modules/place/place.mapper.js';
import { typicalPriceVnd, usableDishes, type DishGroup } from './menu.js';
import { SOURCE_ESTIMATED, toRealPlaces } from './real.js';
import type { SeedPlaceDraft } from './seed.js';

const { values: args } = parseArgs({
  options: { out: { type: 'string', default: join(import.meta.dirname, 'out') } },
});

const drafts = JSON.parse(
  readFileSync(join(args.out, 'places.seed.draft.json'), 'utf8'),
) as SeedPlaceDraft[];

const prices = new Map<string, number>();
// Drink-only menus give no preview in menu.ts; fall back to their first dish names.
const dishNames = new Map<string, string>();
for (const line of readFileSync(join(args.out, 'menus.jsonl'), 'utf8').split('\n')) {
  if (!line) continue;
  const { sourceId, menu } = JSON.parse(line) as { sourceId: string; menu: DishGroup[] };
  const dishes = usableDishes(menu);
  const names = [...new Set(dishes.map((dish) => dish.name.trim()))].slice(0, 3);
  if (names.length > 0) dishNames.set(sourceId, names.join(' · '));
  const price = typicalPriceVnd(dishes);
  if (price !== null) prices.set(sourceId, price);
}

for (const draft of drafts) draft.menuPreview ??= dishNames.get(draft.source.id) ?? null;

const places = toRealPlaces(drafts, prices);
try {
  await prisma.$transaction(
    places
      .map(toPlaceRow)
      .map(({ id, createdAt: _createdAt, ...data }) =>
        prisma.place.upsert({ where: { id }, create: { id, ...data }, update: data }),
      ),
  );
  const estimated = places.filter((p) => p.metadataSource === SOURCE_ESTIMATED).length;
  console.log(`[import] ${places.length} real places written (${estimated} with estimated price)`);
} finally {
  await prisma.$disconnect();
}
