# Place data tooling (EPIC 2 – T03)

Offline scripts that build the restaurant catalog for Ho Chi Minh City. The SwipEat server never
calls these sources; it only reads the `Place` table the catalog is loaded into.

- **ShopeeFood** (`gappapi.deliverynow.vn`, guest web API) is the only source of places: name,
  address, coordinates, rating, review count, average price, categories, cuisines, photo.
- **OpenStreetMap** only adds dietary tags (`diet:vegetarian|vegan|halal`) to places it matches
  (same normalized name within 75 m). It never adds places.
- **Allergy safety** exists in no source and is filled in by hand later.

Output goes to `scripts/places/out/` (git-ignored).

## Run

ShopeeFood signs every API request with anti-bot headers that only its own web client produces,
so the API cannot be called directly. The crawler drives a real Chrome window instead: it opens
the search page for each keyword, clicks through the numbered pages and records the `get_infos`
responses the site receives. Keep the window open while it runs; if a verification page appears,
complete it in that window.

```bash
# Chrome must be installed. Without it: npx playwright install chromium, then add --channel chromium
# 1. Restaurants → out/infos.jsonl (resumable: finished keywords are skipped)
npx tsx scripts/places/crawl-shopeefood.ts
#    Slower pace if the site starts refusing pages:
npx tsx scripts/places/crawl-shopeefood.ts --delay 3000

# 2. OSM dietary tags → out/osm.json (optional)
npx tsx scripts/places/fetch-osm.ts

# 3. Catalog → out/places.hcm.json
npx tsx scripts/places/build-catalog.ts

# 4. Seed draft for the team to curate → out/places.seed.draft.json
npx tsx scripts/places/build-seed.ts

# 5. Menus of the draft places → out/menus.jsonl (try --limit 3 first), then rebuild the draft:
#    it now fills priceLevel and menuPreview from the menus
npx tsx scripts/places/crawl-menus.ts --limit 3
npx tsx scripts/places/crawl-menus.ts
npx tsx scripts/places/build-seed.ts
```

The catalog is the whole city. The seed draft is the ~150 places EPIC 2 uses
(`docs/place-data-decision.md`): `build-seed.ts` picks them around the five preset reference
points (`presets.json`, same values as the FE presets), spread over distance bands and cuisines,
at most two branches per chain, and maps them to the normalized `Place` shape. ShopeeFood no
longer returns prices, photos may not be hot-linked and allergen data exists nowhere, so every
draft place lists what the team still has to fill in its `todo`. The menu step (5) gives the price
level (typical main dish: under 60,000đ BUDGET, up to 150,000đ MODERATE, above PREMIUM) and a
menu preview; photos and allergens stay manual.

A search returns at most ~200 restaurants, so the keyword queue grows by itself: it starts with
`keywords.vi.json`, then adds the street of every crawled address (`streets.ts`). Limit a run
with `--max-keywords 200` and run again later to continue. A keyword whose page never answered
(blocked or verification page) is not marked done, so the next run retries it.

Without network access, the 200 records saved in the "Shopee-Foody APIs" Postman collection can
stand in for step 1:

```bash
npx tsx scripts/places/extract-postman.ts <exported-collection.json>
npx tsx scripts/places/build-catalog.ts
```

## Files

| File                  | Purpose                                                                       |
| --------------------- | ----------------------------------------------------------------------------- |
| `shopeefood.ts`       | Shapes of the `search_global` / `get_infos` responses                         |
| `crawl-shopeefood.ts` | Browser crawl (Playwright) → `out/infos.jsonl`, `out/crawl-state.json`        |
| `pagination.ts`       | Finds the numbered page entry inside the page                                 |
| `fetch-osm.ts`        | OSM eateries with `diet:*` tags → `out/osm.json`                              |
| `build-catalog.ts`    | Normalize, de-duplicate, add OSM tags → `out/places.hcm.json`                 |
| `extract-postman.ts`  | Saved `get_infos` responses of a Postman collection → `out/infos.jsonl`       |
| `catalog.ts`          | Pure transforms (unit-tested in `catalog.test.ts`)                            |
| `seed.ts`             | Cuisine mapping and place selection (`seed.test.ts`); `build-seed.ts` runs it |
| `presets.json`        | The five preset reference points of the FE                                    |
| `keywords.vi.json`    | Seed keywords; the queue then grows with streets from crawled addresses       |
| `streets.ts`          | Street of an address, used as the next keywords (`streets.test.ts`)           |

## Load the whole catalog (no prices)

`import-real.ts` loads only the curated seed draft (~150 places, with menu prices). To offer every
catalog place instead, run `build-catalog.ts` and then, with `DATABASE_URL` pointing at the target
database (staging first):

```bash
npx tsx scripts/places/import-catalog.ts --dry-run   # counts only
npx tsx scripts/places/import-catalog.ts
```

Rows get the id prefix `sf-` and `metadata_source = SHOPEEFOOD_CATALOG`. Nothing is selected or
ranked: the group picks the place. Price is left empty (a place without a price is never excluded,
it just earns no budget point); dietary tags come only from the place name or its ShopeeFood
category; allergen tags stay empty. The import only inserts, so it is safe to run again and never
rewrites existing rows. A deck query at 15 km now reads about 40,000 rows (about 1 s locally).
