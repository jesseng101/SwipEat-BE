/**
 * Crawls Ho Chi Minh City restaurants from ShopeeFood into raw files:
 *
 *   1. ids    – collect restaurant ids with search_global. One search returns at most a few
 *               hundred ids, so the crawler runs one search per category and per keyword and
 *               takes the union. A search whose total exceeds what it returned is "saturated";
 *               --split-saturated re-runs saturated categories once per keyword.
 *   2. infos  – fetch details with get_infos in batches, appended to infos.jsonl.
 *
 * Both phases resume where they stopped: finished queries and fetched ids are skipped.
 *
 *   npx tsx scripts/places/crawl-shopeefood.ts [--by all|categories|keywords]
 *     [--split-saturated] [--delay 400] [--batch 100] [--out scripts/places/out]
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

import { ShopeeFoodClient, type SearchQuery } from './shopeefood.js';

interface QueryResult {
  returned: number;
  total: number;
}

interface IdsFile {
  ids: number[];
  queries: Record<string, QueryResult>;
}

const { values: args } = parseArgs({
  options: {
    by: { type: 'string', default: 'all' },
    'split-saturated': { type: 'boolean', default: false },
    delay: { type: 'string', default: '400' },
    batch: { type: 'string', default: '100' },
    out: { type: 'string', default: join(import.meta.dirname, 'out') },
  },
});

if (!['all', 'categories', 'keywords'].includes(args.by)) {
  throw new Error(`--by must be all, categories or keywords (got "${args.by}")`);
}

const outDir = args.out;
const idsPath = join(outDir, 'ids.json');
const infosPath = join(outDir, 'infos.jsonl');
mkdirSync(outDir, { recursive: true });

const client = new ShopeeFoodClient(Number(args.delay));
const categories = readJson<{ id: number }[]>(join(import.meta.dirname, 'categories.hcm.json'));
const keywords = readJson<string[]>(join(import.meta.dirname, 'keywords.vi.json'));

const state: IdsFile = existsSync(idsPath) ? readJson<IdsFile>(idsPath) : { ids: [], queries: {} };
const ids = new Set(state.ids);

await collectIds();
await fetchInfos();

// ─── Phase 1: ids ─────────────────────────────────────────────────────────────

async function collectIds(): Promise<void> {
  const baseline = await runQuery('all', {});

  if (args.by !== 'keywords') {
    await assertCategoryFilterWorks(baseline);
    for (const category of categories)
      await runQuery(`cat:${category.id}`, { categoryId: category.id });
  }

  if (args.by !== 'categories') {
    for (const keyword of keywords) await runQuery(`kw:${keyword}`, { keyword });
  }

  if (args['split-saturated'] && args.by !== 'keywords') {
    for (const category of categories) {
      const result = state.queries[`cat:${category.id}`];
      if (!result || result.total <= result.returned) continue;
      for (const keyword of keywords) {
        await runQuery(`cat:${category.id}|kw:${keyword}`, { categoryId: category.id, keyword });
      }
    }
  }

  const saturated = Object.entries(state.queries).filter(([, r]) => r.total > r.returned);
  console.log(
    `[ids] ${ids.size} unique restaurant ids from ${Object.keys(state.queries).length} queries`,
  );
  console.log(`[ids] ${saturated.length} saturated queries (more matches than returned)`);
}

/** Runs one search unless it already ran in an earlier session; returns its ids. */
async function runQuery(key: string, query: SearchQuery): Promise<number[]> {
  if (state.queries[key] && key !== 'all') return [];

  const result = await client.search(query);
  for (const id of result.restaurantIds) ids.add(id);
  state.queries[key] = { returned: result.restaurantIds.length, total: result.totalItems };
  saveIds();
  console.log(
    `[ids] ${key}: ${result.restaurantIds.length}/${result.totalItems} (total ${ids.size})`,
  );
  return result.restaurantIds;
}

/**
 * The category ids come from get_statistics_by_city_category; whether search_global filters on
 * them is not documented. If the first categories return exactly the unfiltered list, the
 * filter is being ignored and category mode would only repeat the baseline.
 */
async function assertCategoryFilterWorks(baseline: number[]): Promise<void> {
  const probe = categories.slice(0, 3);
  // Already probed in an earlier session.
  if (probe.every((category) => state.queries[`cat:${category.id}`])) return;

  let sameAsBaseline = 0;
  for (const category of probe) {
    const categoryIds = await runQuery(`cat:${category.id}`, { categoryId: category.id });
    if (sameIds(categoryIds, baseline)) sameAsBaseline++;
  }
  if (sameAsBaseline === probe.length) {
    throw new Error(
      'search_global ignores the category filter (results equal the unfiltered list). ' +
        'Re-run with --by keywords.',
    );
  }
}

// ─── Phase 2: infos ───────────────────────────────────────────────────────────

async function fetchInfos(): Promise<void> {
  const fetched = new Set<number>();
  if (existsSync(infosPath)) {
    for (const line of readFileSync(infosPath, 'utf8').split('\n')) {
      if (line) fetched.add((JSON.parse(line) as { restaurant_id: number }).restaurant_id);
    }
  }

  const pending = [...ids].filter((id) => !fetched.has(id));
  const batchSize = Number(args.batch);
  console.log(`[infos] ${fetched.size} already fetched, ${pending.length} to go`);

  for (let i = 0; i < pending.length; i += batchSize) {
    const batch = pending.slice(i, i + batchSize);
    const infos = await client.getInfos(batch);
    appendFileSync(infosPath, infos.map((info) => JSON.stringify(info) + '\n').join(''));
    console.log(`[infos] ${Math.min(i + batchSize, pending.length)}/${pending.length}`);
  }
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function saveIds(): void {
  state.ids = [...ids];
  writeFileSync(idsPath, JSON.stringify(state, null, 2));
}

function sameIds(a: number[], b: number[]): boolean {
  return a.length === b.length && a.every((id, i) => id === b[i]);
}

function readJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, 'utf8')) as T;
}
