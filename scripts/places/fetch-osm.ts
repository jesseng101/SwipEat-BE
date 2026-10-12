/**
 * Downloads Ho Chi Minh City eateries that carry OpenStreetMap `diet:*` tags. Only these can
 * add information to the ShopeeFood catalog (vegetarian / vegan / halal), so nothing else is
 * fetched.
 *
 *   npx tsx scripts/places/fetch-osm.ts [--out scripts/places/out]
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

import type { OsmPlace } from './catalog.js';

const OVERPASS_URL = 'https://overpass-api.de/api/interpreter';
/** south, west, north, east – Ho Chi Minh City including Thủ Đức and the outer districts. */
const HCM_BBOX = '10.35,106.35,11.17,107.03';

const QUERY = `[out:json][timeout:180];
nwr["amenity"~"^(restaurant|fast_food|cafe|food_court)$"]["name"][~"^diet:"~"."](${HCM_BBOX});
out center tags;`;

interface OverpassElement {
  type: 'node' | 'way' | 'relation';
  id: number;
  lat?: number;
  lon?: number;
  center?: { lat: number; lon: number };
  tags?: Record<string, string>;
}

const { values: args } = parseArgs({
  options: { out: { type: 'string', default: join(import.meta.dirname, 'out') } },
});

const res = await fetch(OVERPASS_URL, {
  method: 'POST',
  headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams({ data: QUERY }),
});
if (!res.ok) throw new Error(`Overpass: HTTP ${res.status} ${await res.text()}`);

const { elements } = (await res.json()) as { elements: OverpassElement[] };
const places: OsmPlace[] = elements.flatMap((element) => {
  const lat = element.lat ?? element.center?.lat;
  const lng = element.lon ?? element.center?.lon;
  const name = element.tags?.name;
  if (lat === undefined || lng === undefined || !name) return [];
  return [{ id: `${element.type}/${element.id}`, name, lat, lng, tags: element.tags ?? {} }];
});

mkdirSync(args.out, { recursive: true });
writeFileSync(join(args.out, 'osm.json'), JSON.stringify(places, null, 2));
console.log(`[osm] ${places.length} eateries with diet:* tags → ${join(args.out, 'osm.json')}`);
