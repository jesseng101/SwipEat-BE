# SwipEat – Place-Data Source Decision (EPIC 2)

|                 |                                                                                                        |
| --------------- | ------------------------------------------------------------------------------------------------------ |
| **Status**      | Accepted – confirmed by the BA Response of 12 Oct 2026 (B2, §3)                                        |
| **Date**        | 13 Oct 2026                                                                                            |
| **Owner**       | Nguyễn Anh Thy (Tech Lead) – task E2-T01                                                               |
| **Hand-off to** | Trần Anh Đức – E2-T03 (place catalog, supported values, options endpoint)                              |
| **Based on**    | BA Response 12 Oct 2026 (§2, §3, §8, §9, §13); Epic 2 Specification v1.0 – BR-05, BR-09, BR-10, §9 DoR |
| **Related**     | [`api-contract-epic2.md`](api-contract-epic2.md) §2 (values), §4 (Place Card), §7 (engine rules)       |

---

## 1. Question

The DoR of EPIC 2 requires that _"the selected place-data source can provide the metadata required to enforce the approved hard constraints"_ and that _"provider values are mapped to the controlled selections"_.

The deck engine (T07) and the EPIC 3 card need, for every candidate place:

| Need                               | Used for                                     | Kind                                 |
| ---------------------------------- | -------------------------------------------- | ------------------------------------ |
| Location (lat/lng)                 | Distance to the room reference point (BR-10) | Hard constraint                      |
| Dietary support                    | Vegetarian / vegan / halal / gluten-free     | Hard constraint – missing = excluded |
| Allergen accommodation             | 9 allergens (BA §2.3)                        | Hard constraint – missing = excluded |
| Price level                        | Budget match point (BA §8)                   | Preference                           |
| Cuisine                            | Cuisine match point (BA §8)                  | Preference                           |
| Rating                             | Ranking                                      | Ordering                             |
| Name, address, photo, menu preview | Place Card snapshot (BA §13)                 | Display                              |

## 2. Options considered

| Criterion                   | A. Real provider (Google Places, Foursquare)                                         | B. OpenStreetMap (Overpass)                 | C. Team-managed seed dataset (chosen) |
| --------------------------- | ------------------------------------------------------------------------------------ | ------------------------------------------- | ------------------------------------- |
| Location                    | Yes                                                                                  | Yes                                         | Yes                                   |
| Rating                      | Yes                                                                                  | **No**                                      | Yes (curated)                         |
| Price level                 | Yes (coarse levels)                                                                  | Rare                                        | Yes                                   |
| Cuisine                     | Yes (place types / categories)                                                       | Partly (`cuisine=*`, often missing in HCMC) | Yes                                   |
| Dietary                     | Partial at best (e.g. a "serves vegetarian" flag); no halal/vegan guarantee          | Partly (`diet:*` tags, sparse)              | Yes                                   |
| **Allergen accommodation**  | **Not provided**                                                                     | **Not provided**                            | Yes – explicit, per allergen          |
| Photo, menu preview         | Photos yes; menu rarely                                                              | No                                          | Yes (curated)                         |
| Cost / keys                 | API key, billing account, quota                                                      | Free, rate-limited public servers           | None                                  |
| Terms                       | Restricts storing provider content – conflicts with the locked deck snapshot (BR-20) | ODbL – attribution required                 | Our own data                          |
| Determinism (NFR-06)        | Results change between calls                                                         | Data changes over time                      | Fully reproducible                    |
| Testability (T16, T18, T20) | Cannot force ">20 / 1–19 / 0 eligible" scenarios                                     | Hard                                        | Seed is designed for those scenarios  |

**Key finding:** no affordable provider publishes verifiable allergen data. Because a place with missing metadata is excluded (BA §2.4), a real provider would make **any allergy selection produce No Matching Places**.

## 3. Decision

**The MVP uses a team-managed seed dataset (option C), served through a `PlaceProvider` interface.** Confirmed by the BA (B2, §3).

- T03 implements `LocalSeedProvider` reading the `places` table filled by the Prisma seed.
- ~150 places around the five preset reference points the FE already offers (`SwipEat-FE/src/data/preset-places.ts`: HCMUT Campus 1, HCMUT Campus 2, KTX Khu A, KTX Khu B, Nhà Văn hóa Sinh viên).
- Names, addresses and coordinates may come from OpenStreetMap or another public source (attribution in the seed file header). Rating, price, cuisine, dietary, allergen, photo and menu preview are **curated by the team**; third-party data may help but is never the only source for dietary/allergen tags (BA §3).
- Every place carries `metadataSource` (e.g. `"TEAM_SEED"`) so the card shows provenance (BA §13).
- The engine (T07) depends only on the normalized `Place` shape (§5), never on provider values. A real provider can be added later as another `PlaceProvider` + mapper (§6) without changing business logic.

**Consequences**

- ✅ Every hard constraint is enforceable and testable; the DoR item is met.
- ✅ Same criteria + same seed → same deck (NFR-06); QA can compute expected decks by hand.
- ⚠️ Every place needs a photo and a menu preview (required card fields) – this is the largest part of the T03 work.
- ⚠️ Rooms far from the seeded areas get No Matching Places. Acceptable for the MVP: the create-room presets point at the seeded areas; mention it in the release notes.
- ⚠️ Demo data must never be presented as real allergy advice outside the course demo.

## 4. Supported values (BA §2)

Only these values are offered by the form and accepted by the API (BR-05). Codes are stable API values; labels are the English UI text returned by `GET /api/v1/context/options`.

### 4.1 Radius (BD-04) – hard constraint

`1`, `3`, `5`, `10`, `15` (km). Required. Effective group radius = smallest submitted value. Distance is the straight-line Haversine distance from the room reference point (BA §9); a place is inside when `distanceMeters ≤ radiusKm × 1000`. The card shows it as an **estimated** distance in km.

### 4.2 Budget (BD-05) – preference

| Code            | Label         | Meaning (per person, one main dish + drink) |
| --------------- | ------------- | ------------------------------------------- |
| `NO_PREFERENCE` | No preference | Contributes 0 points                        |
| `BUDGET`        | Budget        | under 60,000 VND                            |
| `MODERATE`      | Moderate      | 60,000 – 150,000 VND                        |
| `PREMIUM`       | Premium       | over 150,000 VND                            |

A place has exactly one `priceLevel` (`BUDGET` / `MODERATE` / `PREMIUM`) or `null` when unknown. A Participant's budget matches when it equals the place's `priceLevel`; `null` never matches and never excludes (BA §8). The VND bands are a Tech Lead proposal still to be confirmed by the BA.

### 4.3 Cuisine (BA §2.1) – preference, multi-select

| Code           | Label          | Typical places in the seed            |
| -------------- | -------------- | ------------------------------------- |
| `VIETNAMESE`   | Vietnamese     | cơm tấm, phở, bún, bánh mì            |
| `CHINESE`      | Chinese        | dimsum, mì vịt tiềm, Hong Kong style  |
| `JAPANESE`     | Japanese       | sushi, ramen, donburi                 |
| `KOREAN`       | Korean         | tokbokki, kimbap, Korean BBQ          |
| `THAI`         | Thai           | Thai hotpot, pad thai                 |
| `INDIAN`       | Indian         | curry, naan, biryani                  |
| `ITALIAN`      | Italian        | pizza, pasta                          |
| `AMERICAN`     | American       | burgers, steak, sit-down American     |
| `FAST_FOOD`    | Fast Food      | fried chicken and burger chains       |
| `BBQ_HOTPOT`   | BBQ/Hotpot     | lẩu, nướng                            |
| `CAFE_DESSERT` | Café & Dessert | milk tea, chè, bakery, café with food |

A place has 1–3 `cuisineTags`. A Participant's cuisine matches when **any** selected code is in the place's tags – at most one point per Participant (BA §8). `NO_PREFERENCE` is sent as the single value `["NO_PREFERENCE"]`, is exclusive (BA §2.4) and contributes 0 points.

### 4.4 Dietary preference (BA §2.2) – hard constraint when selected

| Code          | Label       | Place satisfies it when                                   |
| ------------- | ----------- | --------------------------------------------------------- |
| `VEGETARIAN`  | Vegetarian  | `dietarySupportTags` contains `VEGETARIAN` **or** `VEGAN` |
| `VEGAN`       | Vegan       | `dietarySupportTags` contains `VEGAN`                     |
| `HALAL`       | Halal       | `dietarySupportTags` contains `HALAL`                     |
| `GLUTEN_FREE` | Gluten-Free | `dietarySupportTags` contains `GLUTEN_FREE`               |

Tags list only **verified** support (real vegetarian/vegan/halal/gluten-free dishes, not "can remove the meat"). Not listed = cannot be proven = excluded (BA §2.4). Empty selection = no dietary constraint; there is no "None" value.

### 4.5 Allergy (BA §2.3) – hard constraint when selected

| Code                   | Label                | Place satisfies it when                     |
| ---------------------- | -------------------- | ------------------------------------------- |
| `MILK`                 | Milk                 | `allergenAccommodationTags` contains `MILK` |
| `EGGS`                 | Eggs                 | … contains `EGGS`                           |
| `FISH`                 | Fish                 | … contains `FISH`                           |
| `CRUSTACEAN_SHELLFISH` | Crustacean Shellfish | … contains `CRUSTACEAN_SHELLFISH`           |
| `TREE_NUTS`            | Tree Nuts            | … contains `TREE_NUTS`                      |
| `PEANUTS`              | Peanuts              | … contains `PEANUTS`                        |
| `WHEAT`                | Wheat                | … contains `WHEAT`                          |
| `SOY`                  | Soy                  | … contains `SOY`                            |
| `SESAME`               | Sesame               | … contains `SESAME`                         |

`allergenAccommodationTags` lists the allergens the place can **verifiably** accommodate (can serve a meal free of it). Anything not listed – unsafe **or unknown** – makes the place ineligible for a Participant who selected that allergy. There is no "probably safe". Empty selection = no allergy.

`GLUTEN_FREE` (dietary) and `WHEAT` (allergy) are tagged independently; curators tag both when both are true.

### 4.6 Not supported (on purpose)

Free-text allergies or diets, "other" options, spice level, opening hours. The FE shows only the values from the options endpoint; the BE rejects anything else with `VALIDATION_ERROR` / `unsupported_value` (VE-05). Adding a value later is a requirement change (BA §21): update the BA spec, this file, the seed and the options endpoint together.

## 5. Normalized place shape (what T03 stores and T07 reads)

Field names follow the Place Card schema (BA §13), so the deck snapshot is a copy plus `rank` and `distanceKm`.

```ts
interface Place {
  placeId: string; // stable id, e.g. "seed-hcmut1-001" – also the final tie-break
  name: string;
  photoUrl: string; // required
  address: string;
  latitude: number;
  longitude: number;
  cuisineTags: Cuisine[]; // 1–3 codes from §4.3
  priceLevel: 'BUDGET' | 'MODERATE' | 'PREMIUM' | null;
  rating: number | null; // 0.0–5.0, one decimal; null sorts after every rated place
  menuPreview: string; // required, short text, e.g. "Cơm tấm sườn bì chả · Canh chua · Trà đá"
  menuUrl: string | null;
  dietarySupportTags: Dietary[]; // verified only (§4.4)
  allergenAccommodationTags: Allergy[]; // verified only (§4.5)
  metadataSource: string; // provenance, "TEAM_SEED" for the MVP
}
```

`photoUrl`: images must be ones the team may use (own photos, or openly licensed with the licence noted in the seed). They are served from the FE `public/` folder or another stable URL – never hot-linked from a provider.

## 6. Mapping rules for a future provider

Not needed for the MVP; written down so the mapper layer is designed for it.

| Field                       | Google Places (New)                                                                                                                                                                                                                                                                                                                                                                                                                                                  | OpenStreetMap                                                                                                                                                                                                                                                                                                                                                                |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `priceLevel`                | `INEXPENSIVE` → `BUDGET`, `MODERATE` → `MODERATE`, `EXPENSIVE` / `VERY_EXPENSIVE` → `PREMIUM`, other → `null`                                                                                                                                                                                                                                                                                                                                                        | not mapped → `null`                                                                                                                                                                                                                                                                                                                                                          |
| `cuisineTags`               | `vietnamese_` → `VIETNAMESE`, `chinese_` → `CHINESE`, `japanese_` / `sushi_` / `ramen_restaurant` → `JAPANESE`, `korean_` → `KOREAN`, `thai_` → `THAI`, `indian_restaurant` → `INDIAN`, `italian_` / `pizza_restaurant` → `ITALIAN`, `american_restaurant` / `hamburger_restaurant` / `steak_house` → `AMERICAN`, `fast_food_restaurant` → `FAST_FOOD`, `barbecue_restaurant` → `BBQ_HOTPOT`, `cafe` / `bakery` / `dessert_shop` / `ice_cream_shop` → `CAFE_DESSERT` | `cuisine=vietnamese` → `VIETNAMESE`, `chinese` → `CHINESE`, `japanese;sushi;ramen` → `JAPANESE`, `korean` → `KOREAN`, `thai` → `THAI`, `indian` → `INDIAN`, `italian;pizza` → `ITALIAN`, `american;burger;steak_house` → `AMERICAN`, `amenity=fast_food` → `FAST_FOOD`, `barbecue;hotpot` → `BBQ_HOTPOT`, `amenity=cafe` / `coffee_shop;dessert;bubble_tea` → `CAFE_DESSERT` |
| Unmapped type               | dropped; a place with no mapped cuisine keeps `cuisineTags: []` (never matches, never excluded)                                                                                                                                                                                                                                                                                                                                                                      | same                                                                                                                                                                                                                                                                                                                                                                         |
| `dietarySupportTags`        | vegetarian flag `true` → `VEGETARIAN`; nothing for `VEGAN` / `HALAL` / `GLUTEN_FREE`                                                                                                                                                                                                                                                                                                                                                                                 | `diet:vegetarian=yes\|only` → `VEGETARIAN`, `diet:vegan=yes\|only` → `VEGAN`, `diet:halal=yes\|only` → `HALAL`, `diet:gluten_free=yes\|only` → `GLUTEN_FREE`; `limited`, `no`, missing → not listed                                                                                                                                                                          |
| `allergenAccommodationTags` | always `[]` (no data → every allergy excludes the place)                                                                                                                                                                                                                                                                                                                                                                                                             | always `[]`                                                                                                                                                                                                                                                                                                                                                                  |
| `rating`                    | `rating` (1–5)                                                                                                                                                                                                                                                                                                                                                                                                                                                       | `null`                                                                                                                                                                                                                                                                                                                                                                       |
| `menuPreview`, `photoUrl`   | must be curated by the team before the place enters the catalog (required fields)                                                                                                                                                                                                                                                                                                                                                                                    | same                                                                                                                                                                                                                                                                                                                                                                         |
| `metadataSource`            | `"GOOGLE"` (+ `"TEAM_SEED"` when curated on top)                                                                                                                                                                                                                                                                                                                                                                                                                     | `"OSM"` (+ `"TEAM_SEED"`)                                                                                                                                                                                                                                                                                                                                                    |

**Mapping principles (apply to any provider):**

1. Hard-constraint fields only ever list a value when the source **positively states** it. Missing, partial (`limited`) or ambiguous data maps to "not listed".
2. Preference fields map best-effort; an unmapped value contributes 0 points and never excludes.
3. Mapping happens once, when places enter the catalog – never in the ranking code.

## 7. Seed requirements for T03 (testability)

The seed must let QA (T18) and BE tests (T16) reproduce every outcome deterministically:

| Scenario                        | How the seed supports it                                                                                   |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| More than 20 eligible (AC-05.3) | ≥ 40 places within 3 km of HCMUT Campus 1 with no dietary/allergy filter                                   |
| 1–19 eligible (AC-05.4)         | e.g. `HALAL` + 3 km around HCMUT Campus 1 → 3–6 places                                                     |
| 0 eligible (AC-06.1, BA §14)    | e.g. `VEGAN` + `CRUSTACEAN_SHELLFISH` + 1 km around KTX Khu B → none                                       |
| Effective radius (AC-05.1)      | places at ~2.5 km, ~4 km and ~7 km from a preset, so radii 5/3/10 km → 3 km visibly drops the farther ones |
| Missing allergen data (AC-05.2) | places verified for `PEANUTS`, places with nothing listed, places listing other allergens only             |
| Ranking ties                    | equal score + rating at different distances; equal score, rating and distance (tie-break by `placeId`)     |
| Missing rating (BA §8)          | places with `rating: null` that would rank first if null were treated as high                              |
| Missing price (BA §8)           | a few places with `priceLevel: null`                                                                       |

T03 documents the concrete scenario rooms / criteria sets next to the seed so Vy can copy them into the test plan.
