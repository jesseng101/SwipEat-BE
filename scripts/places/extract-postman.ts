/**
 * Writes the restaurant records saved in a Postman collection (responses of "get_infos"
 * requests) to infos.jsonl, so the catalog can be built without calling ShopeeFood.
 * Accepts a collection exported from Postman (v2.1) or the API's `{ collection: … }` wrapper.
 *
 *   npx tsx scripts/places/extract-postman.ts <collection.json> [--out out/infos.jsonl]
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';

import type { DeliveryInfo } from './shopeefood.js';

interface PostmanItem {
  item?: PostmanItem[];
  request?: { url?: string | { raw?: string } };
  response?: { body?: string }[];
}

const { values: args, positionals } = parseArgs({
  allowPositionals: true,
  options: { out: { type: 'string', default: join(import.meta.dirname, 'out', 'infos.jsonl') } },
});
const [collectionPath] = positionals;
if (!collectionPath) throw new Error('Usage: extract-postman.ts <collection.json> [--out file]');

const parsed = JSON.parse(readFileSync(collectionPath, 'utf8')) as
  { collection: { item: PostmanItem[] } } | { item: PostmanItem[] };
const root = 'collection' in parsed ? parsed.collection : parsed;

const infos: DeliveryInfo[] = [];
for (const item of flatten(root.item)) {
  const url = typeof item.request?.url === 'string' ? item.request.url : item.request?.url?.raw;
  if (!url?.includes('/delivery/get_infos')) continue;
  for (const response of item.response ?? []) {
    if (!response.body) continue;
    const body = JSON.parse(response.body) as { reply?: { delivery_infos?: DeliveryInfo[] } };
    infos.push(...(body.reply?.delivery_infos ?? []));
  }
}

mkdirSync(dirname(args.out), { recursive: true });
writeFileSync(args.out, infos.map((info) => JSON.stringify(info) + '\n').join(''));
console.log(`[postman] ${infos.length} saved get_infos records → ${args.out}`);

function flatten(items: PostmanItem[]): PostmanItem[] {
  return items.flatMap((item) => (item.item ? flatten(item.item) : [item]));
}
