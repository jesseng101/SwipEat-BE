/**
 * Builds the place catalog from raw ShopeeFood records, adding OSM dietary tags where an OSM
 * element matches. Output: one JSON array sorted by sourceId, so re-runs give stable diffs.
 *
 *   npx tsx scripts/places/build-catalog.ts [--infos out/infos.jsonl] [--osm out/osm.json]
 *     [--out out/places.hcm.json]
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

import {
  findOsmMatch,
  toCatalogPlace,
  withOsmTags,
  type CatalogPlace,
  type OsmPlace,
} from './catalog.js';
import type { DeliveryInfo } from './shopeefood.js';

const outDir = join(import.meta.dirname, 'out');
const { values: args } = parseArgs({
  options: {
    infos: { type: 'string', default: join(outDir, 'infos.jsonl') },
    osm: { type: 'string', default: join(outDir, 'osm.json') },
    out: { type: 'string', default: join(outDir, 'places.hcm.json') },
  },
});

const infos = readFileSync(args.infos, 'utf8')
  .split('\n')
  .filter(Boolean)
  .map((line) => JSON.parse(line) as DeliveryInfo);

const bySourceId = new Map<string, CatalogPlace>();
let rejected = 0;
for (const info of infos) {
  const place = toCatalogPlace(info);
  if (place) bySourceId.set(place.sourceId, place);
  else rejected++;
}

const osm: OsmPlace[] = existsSync(args.osm)
  ? (JSON.parse(readFileSync(args.osm, 'utf8')) as OsmPlace[])
  : [];
if (osm.length === 0)
  console.warn(`[catalog] no OSM file at ${args.osm}; dietary from ShopeeFood only`);

let osmMatched = 0;
const places = [...bySourceId.values()]
  .map((place) => {
    const match = findOsmMatch(place, osm);
    if (!match) return place;
    osmMatched++;
    return withOsmTags(place, match);
  })
  .sort((a, b) => Number(a.sourceId) - Number(b.sourceId));

writeFileSync(args.out, JSON.stringify(places, null, 2) + '\n');

const count = (predicate: (place: CatalogPlace) => boolean) => places.filter(predicate).length;
console.log(
  `[catalog] ${infos.length} raw records → ${places.length} places (${rejected} rejected)`,
);
console.log(`[catalog] with rating: ${count((p) => p.rating !== null)}`);
console.log(`[catalog] with avg price: ${count((p) => p.avgPriceVnd !== null)}`);
console.log(`[catalog] with photo: ${count((p) => p.photoUrl !== null)}`);
console.log(`[catalog] with dietary tags: ${count((p) => p.dietary.length > 0)}`);
console.log(`[catalog] OSM matches: ${osmMatched} of ${osm.length} OSM eateries`);
console.log(`[catalog] written to ${args.out}`);
