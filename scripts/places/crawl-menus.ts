/**
 * Crawls the menu of every place in the seed draft into out/menus.jsonl, for the price level and
 * menu preview (menu.ts). The list API no longer returns prices; each place's menu page does.
 *
 * Like crawl-shopeefood.ts it drives a real Chrome window and records the responses the site
 * receives: opening https://shopeefood.vn/ho-chi-minh/<place> makes the site call
 * `get_delivery_dishes` (the menu) and `get_from_url` / `get_detail` (the place itself).
 *
 * Resumable: places already in menus.jsonl are skipped; a place whose menu never arrived is not
 * written, so the next run retries it. Try it first with --limit 3.
 *
 *   npx tsx scripts/places/crawl-menus.ts [--limit N] [--delay 1500] [--channel chrome]
 *     [--seed out/places.seed.draft.json] [--out scripts/places/out]
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

import { chromium, type Response } from 'playwright';

import {
  priceLevelOf,
  typicalPriceVnd,
  usableDishes,
  menuPreviewOf,
  type DishGroup,
} from './menu.js';
import type { SeedPlaceDraft } from './seed.js';

const MENU_TIMEOUT_MS = 20_000;

const { values: args } = parseArgs({
  options: {
    limit: { type: 'string', default: 'Infinity' },
    delay: { type: 'string', default: '1500' },
    channel: { type: 'string', default: 'chrome' },
    out: { type: 'string', default: join(import.meta.dirname, 'out') },
    seed: { type: 'string' },
  },
});

const outDir = args.out;
const seedPath = args.seed ?? join(outDir, 'places.seed.draft.json');
const menusPath = join(outDir, 'menus.jsonl');
mkdirSync(outDir, { recursive: true });

const seed = JSON.parse(readFileSync(seedPath, 'utf8')) as SeedPlaceDraft[];
const done = new Set<string>();
if (existsSync(menusPath)) {
  for (const line of readFileSync(menusPath, 'utf8').split('\n')) {
    if (line) done.add((JSON.parse(line) as { sourceId: string }).sourceId);
  }
}
const todo = seed.filter((place) => !done.has(place.source.id)).slice(0, Number(args.limit));
console.log(`[menus] ${done.size} done, ${todo.length} to crawl`);

const context = await chromium.launchPersistentContext(join(outDir, 'browser-profile'), {
  channel: args.channel,
  headless: false,
  viewport: { width: 1280, height: 900 },
});

try {
  const page = context.pages()[0] ?? (await context.newPage());
  for (const place of todo) {
    let menu: DishGroup[] | null = null;
    let detail: unknown = null;

    const reads = new Set<Promise<void>>();
    const onResponse = (response: Response) => {
      const url = response.url();
      const wanted =
        url.includes('/api/dish/get_delivery_dishes') ||
        /\/api\/delivery\/(get_detail|get_from_url)/.test(url);
      if (!wanted || !response.ok()) return;
      const read = response
        .json()
        .then((body: { reply?: { menu_infos?: DishGroup[] } }) => {
          if (url.includes('get_delivery_dishes')) menu = body.reply?.menu_infos ?? null;
          else detail = body.reply ?? null;
        })
        .catch((error: unknown) => console.error(`[menus] unreadable response from ${url}`, error))
        .finally(() => reads.delete(read));
      reads.add(read);
    };

    page.on('response', onResponse);
    try {
      const menuArrived = page
        .waitForResponse((r) => r.url().includes('/api/dish/get_delivery_dishes') && r.ok(), {
          timeout: MENU_TIMEOUT_MS,
        })
        .then(
          () => true,
          () => false,
        );
      await page.goto(place.source.url);
      if (await menuArrived) await page.waitForTimeout(500); // let get_detail finish too
    } finally {
      page.off('response', onResponse);
      await Promise.all(reads);
    }

    if (!menu) {
      console.warn(
        `[menus] ${place.placeId} ${place.name}: no menu received – retry on the next run`,
      );
      continue;
    }

    appendFileSync(
      menusPath,
      JSON.stringify({ sourceId: place.source.id, url: place.source.url, menu, detail }) + '\n',
    );
    const dishes = usableDishes(menu);
    console.log(
      `[menus] ${place.placeId} ${place.name}: ${dishes.length} dishes, typical ${typicalPriceVnd(dishes)}đ → ` +
        `${priceLevelOf(typicalPriceVnd(dishes))}; preview: ${menuPreviewOf(menu)}; ` +
        `detail price_range: ${JSON.stringify((detail as { price_range?: unknown } | null)?.price_range ?? null)}`,
    );
    await page.waitForTimeout(Number(args.delay));
  }
} finally {
  await context.close();
}
