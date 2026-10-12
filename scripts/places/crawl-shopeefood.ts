/**
 * Crawls Ho Chi Minh City restaurants from shopeefood.vn into out/infos.jsonl.
 *
 * ShopeeFood signs every API request with anti-bot headers that only the site's own client can
 * produce, so the API cannot be called directly. Instead this script drives a real Chrome window:
 * for each keyword it opens the search page and clicks through the numbered pages, and records
 * every `get_infos` response the site receives (one entry per restaurant shown).
 *
 * Resumable: finished keywords and restaurants already in infos.jsonl are skipped.
 *
 *   npx tsx scripts/places/crawl-shopeefood.ts [--delay 1500] [--max-pages 50]
 *     [--channel chrome] [--out scripts/places/out]
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

import { chromium, type Page, type Response } from 'playwright';

import { findPageEntry } from './pagination.js';
import { HCM_SEARCH_URL, type DeliveryInfo, type SearchGroup } from './shopeefood.js';

interface KeywordResult {
  /** Matches search_global reported for the food service. */
  total: number;
  pages: number;
  /** Restaurants recorded from this keyword's pages (including ones seen before). */
  seen: number;
}

interface CrawlState {
  keywords: Record<string, KeywordResult>;
}

const FOOD_SERVICE_ID = 1;
/** How long to wait for the site's get_infos after loading or turning a page. */
const RESPONSE_TIMEOUT_MS = 15_000;

const { values: args } = parseArgs({
  options: {
    delay: { type: 'string', default: '1500' },
    'max-pages': { type: 'string', default: '50' },
    channel: { type: 'string', default: 'chrome' },
    out: { type: 'string', default: join(import.meta.dirname, 'out') },
  },
});

const delayMs = Number(args.delay);
const maxPages = Number(args['max-pages']);
const outDir = args.out;
const infosPath = join(outDir, 'infos.jsonl');
const statePath = join(outDir, 'crawl-state.json');
mkdirSync(outDir, { recursive: true });

const keywords = JSON.parse(
  readFileSync(join(import.meta.dirname, 'keywords.vi.json'), 'utf8'),
) as string[];
const state: CrawlState = existsSync(statePath)
  ? (JSON.parse(readFileSync(statePath, 'utf8')) as CrawlState)
  : { keywords: {} };
const recorded = loadRecordedIds();

// A persistent profile keeps the site's cookies between runs, like a returning visitor.
const context = await chromium.launchPersistentContext(join(outDir, 'browser-profile'), {
  channel: args.channel,
  headless: false,
  viewport: { width: 1280, height: 900 },
});

try {
  const page = context.pages()[0] ?? (await context.newPage());
  for (const keyword of keywords) {
    if (state.keywords[keyword]) continue;
    const result = await crawlKeyword(page, keyword);
    if (!result) continue;
    state.keywords[keyword] = result;
    writeFileSync(statePath, JSON.stringify(state, null, 2));
  }
  console.log(`[crawl] done: ${recorded.size} restaurants in ${infosPath}`);
} finally {
  await context.close();
}

// ─── Crawl ────────────────────────────────────────────────────────────────────

/**
 * Crawls one keyword. Returns null when the site sent no search response at all (e.g. a
 * verification page), so the keyword is not marked done and the next run retries it.
 */
async function crawlKeyword(page: Page, keyword: string): Promise<KeywordResult | null> {
  const result: KeywordResult = { total: 0, pages: 0, seen: 0 };
  let searched = false;

  // Response bodies are read asynchronously; collect them so none is lost when the keyword ends.
  const pending = new Set<Promise<void>>();
  const onResponse = (response: Response) => {
    const task = recordResponse(response, result, () => (searched = true))
      .catch((error: unknown) => {
        console.error(`[crawl] unreadable response from ${response.url()}`, error);
      })
      .finally(() => pending.delete(task));
    pending.add(task);
  };
  page.on('response', onResponse);

  let firstPageLoaded: boolean;
  try {
    const firstPage = waitForInfos(page);
    await page.goto(`${HCM_SEARCH_URL}?q=${encodeURIComponent(keyword)}`);
    firstPageLoaded = await firstPage;
    if (firstPageLoaded) result.pages = 1;

    while (firstPageLoaded && result.pages < maxPages) {
      await page.waitForTimeout(delayMs);
      const nextPage = waitForInfos(page);
      if (!(await clickPageNumber(page, result.pages + 1))) break;
      if (!(await nextPage)) break;
      result.pages++;
    }
  } finally {
    page.off('response', onResponse);
    await Promise.all(pending);
  }

  if (!firstPageLoaded && !(searched && result.total === 0)) {
    console.warn(`[crawl] "${keyword}": no response from the site – not marked done, retry later`);
    return null;
  }
  console.log(
    `[crawl] "${keyword}": ${result.pages} pages, ${result.seen} shown of ${result.total} ` +
      `(total ${recorded.size})`,
  );
  return result;
}

/** Resolves true when the site receives its next get_infos response, false on timeout. */
function waitForInfos(page: Page): Promise<boolean> {
  return page
    .waitForResponse((r) => r.url().includes('/api/delivery/get_infos') && r.ok(), {
      timeout: RESPONSE_TIMEOUT_MS,
    })
    .then(
      () => true,
      () => false,
    );
}

async function recordResponse(
  response: Response,
  result: KeywordResult,
  onSearch: () => void,
): Promise<void> {
  const url = response.url();
  if (!response.ok() || response.request().method() !== 'POST') return;

  if (url.includes('/api/delivery/search_global')) {
    const body = (await response.json()) as { reply?: { search_result?: SearchGroup[] } };
    const food = body.reply?.search_result?.find((g) => g.foody_service === FOOD_SERVICE_ID);
    result.total = food?.total_items ?? 0;
    onSearch();
    return;
  }

  if (url.includes('/api/delivery/get_infos')) {
    const body = (await response.json()) as { reply?: { delivery_infos?: DeliveryInfo[] } };
    const infos = body.reply?.delivery_infos ?? [];
    result.seen += infos.length;
    const fresh = infos.filter((info) => !recorded.has(info.restaurant_id));
    for (const info of fresh) recorded.add(info.restaurant_id);
    if (fresh.length > 0) {
      appendFileSync(infosPath, fresh.map((info) => JSON.stringify(info) + '\n').join(''));
    }
  }
}

/** Clicks the pagination entry `pageNumber`; false when it is not shown (last page reached). */
async function clickPageNumber(page: Page, pageNumber: number): Promise<boolean> {
  const handle = await page.evaluateHandle(findPageEntry, pageNumber);

  const element = handle.asElement();
  if (!element) return false;
  await element.scrollIntoViewIfNeeded();
  await element.click();
  return true;
}

function loadRecordedIds(): Set<number> {
  const ids = new Set<number>();
  if (!existsSync(infosPath)) return ids;
  for (const line of readFileSync(infosPath, 'utf8').split('\n')) {
    if (line) ids.add((JSON.parse(line) as { restaurant_id: number }).restaurant_id);
  }
  return ids;
}
