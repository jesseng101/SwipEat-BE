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

The crawl calls ShopeeFood and Overpass directly, so run it from a normal network.

```bash
# 1. Restaurant ids (one search per category and keyword), then details. Resumable.
npx tsx scripts/places/crawl-shopeefood.ts
#    If it reports that the category filter is ignored:
npx tsx scripts/places/crawl-shopeefood.ts --by keywords
#    More coverage for categories whose search hit the result cap (many requests):
npx tsx scripts/places/crawl-shopeefood.ts --split-saturated

# 2. OSM dietary tags
npx tsx scripts/places/fetch-osm.ts

# 3. Catalog → out/places.hcm.json
npx tsx scripts/places/build-catalog.ts
```

Without network access, the 200 records saved in the "Shopee-Foody APIs" Postman collection can
stand in for step 1:

```bash
npx tsx scripts/places/extract-postman.ts <exported-collection.json>
npx tsx scripts/places/build-catalog.ts
```

## Files

| File                  | Purpose                                                                   |
| --------------------- | ------------------------------------------------------------------------- |
| `shopeefood.ts`       | API client: guest headers, `search_global`, `get_infos`, retry on 429/5xx |
| `crawl-shopeefood.ts` | Phase 1 ids → `out/ids.json`, phase 2 details → `out/infos.jsonl`         |
| `fetch-osm.ts`        | OSM eateries with `diet:*` tags → `out/osm.json`                          |
| `build-catalog.ts`    | Normalize, de-duplicate, add OSM tags → `out/places.hcm.json`             |
| `extract-postman.ts`  | Saved `get_infos` responses of a Postman collection → `out/infos.jsonl`   |
| `catalog.ts`          | Pure transforms (unit-tested in `catalog.test.ts`)                        |
| `categories.hcm.json` | HCM category ids and counts from `get_statistics_by_city_category`        |
| `keywords.vi.json`    | Search keywords used to reach places beyond the per-search result cap     |
