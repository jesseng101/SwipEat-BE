/**
 * Loads the whole place catalog into the `places` table of DATABASE_URL. Insert-only: rows that
 * already exist (same id) are left untouched, so it is safe to run again and never rewrites rows
 * that decks may point to. Demo (seed-) and curated (real-) rows are not touched.
 *
 *   npx tsx scripts/places/import-catalog.ts [--in scripts/places/out/places.hcm.json] [--dry-run]
 */
import 'dotenv/config';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

import { prisma } from '../../src/lib/prisma.js';
import { toPlaceRow } from '../../src/modules/place/place.mapper.js';
import type { CatalogPlace } from './catalog.js';
import { toCatalogRows } from './catalog-import.js';

const { values: args } = parseArgs({
  options: {
    in: { type: 'string', default: join(import.meta.dirname, 'out', 'places.hcm.json') },
    'dry-run': { type: 'boolean', default: false },
  },
});

const BATCH = 1000;
const catalog = JSON.parse(readFileSync(args.in, 'utf8')) as CatalogPlace[];
const rows = toCatalogRows(catalog).map(toPlaceRow);
console.log(
  `[import] ${rows.length} places ready (${rows.filter((r) => r.rating !== null).length} rated)`,
);

if (args['dry-run']) {
  console.log('[import] dry run, nothing written');
} else {
  try {
    let inserted = 0;
    for (let i = 0; i < rows.length; i += BATCH) {
      const { count } = await prisma.place.createMany({
        data: rows.slice(i, i + BATCH),
        skipDuplicates: true,
      });
      inserted += count;
      console.log(`[import] ${Math.min(i + BATCH, rows.length)}/${rows.length} (${inserted} new)`);
    }
    console.log(`[import] done: ${inserted} inserted, ${rows.length - inserted} already present`);
  } finally {
    await prisma.$disconnect();
  }
}
