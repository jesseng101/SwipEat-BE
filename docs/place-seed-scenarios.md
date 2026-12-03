# SwipEat – Demo place seed and QA scenarios (E2-T03)

The `places` table is filled by `npm run db:seed` (164 demo places, `metadata_source = TEAM_SEED`). The seed is **invented demo data**: names, addresses and every price, dietary and allergen tag are made up to exercise the rules. It must never be shown as real allergy advice. Before a real release replace it with curated places, real photos and verified tags (see `place-data-decision.md` §3, §5).

Source of truth: `src/modules/place/place.seed-data.ts` (deterministic – same code, same places). Photos point to `/places/placeholder-<cuisine>.svg`; the FE (or the team) must provide those images.

## Clusters

| Cluster (placeId prefix) | Reference point (FE preset) | Places | Notes                                              |
| ------------------------ | --------------------------- | ------ | -------------------------------------------------- |
| `seed-hcmut1-`           | HCMUT Campus 1              | 74     | 52 ring places (0.25–2.65 km) + 22 scenario places |
| `seed-hcmut2-`           | HCMUT Campus 2 – Dĩ An      | 30     | ring places                                        |
| `seed-ktxa-`             | KTX Khu A                   | 20     | ring places                                        |
| `seed-ktxb-`             | KTX Khu B                   | 20     | no place accommodates `CRUSTACEAN_SHELLFISH`       |
| `seed-nvh-`              | Nhà Văn hóa Sinh viên       | 20     | ring places                                        |

Dĩ An clusters overlap each other for radii of 3 km and more, so use `hcmut1` or `ktxb` for exact expectations.

## Scenarios (also asserted by `place.seed-data.test.ts`)

| Scenario                          | Room reference point | Criteria                                                     | Expected                                                                                                                                                                                                                                                                |
| --------------------------------- | -------------------- | ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| AC-05.3 more than 20 eligible     | HCMUT Campus 1       | one participant, radius 3 km, nothing else                   | 40+ eligible, deck of exactly 20                                                                                                                                                                                                                                        |
| AC-05.4 between 1 and 19 eligible | HCMUT Campus 1       | radius 3 km, dietary `HALAL`                                 | 4 places (`seed-hcmut1-007`, `-019`, `-031`, `-043`)                                                                                                                                                                                                                    |
| AC-06.1 no match                  | KTX Khu B            | radius 1 km, dietary `VEGAN`, allergy `CRUSTACEAN_SHELLFISH` | `NO_MATCH`                                                                                                                                                                                                                                                              |
| AC-05.1 effective radius          | HCMUT Campus 1       | three participants with radius 5, 3 and 10 km                | effective radius 3 km; 4 km places (`-105`…`-108`) and 7 km places (`-109`…`-112`) are dropped, 2.5 km places (`-101`…`-104`) stay                                                                                                                                      |
| AC-05.2 missing allergen data     | HCMUT Campus 1       | radius 3 km, allergy `PEANUTS`                               | only places listing `PEANUTS`; places with no allergen tags never appear                                                                                                                                                                                                |
| Tie on score, rating and distance | HCMUT Campus 1       | radius 1 km, budget `BUDGET`, cuisine `VIETNAMESE`           | `seed-hcmut1-113` is directly followed by `seed-hcmut1-114` (placeId order)                                                                                                                                                                                             |
| Missing rating                    | HCMUT Campus 1       | radius 1 km, budget `BUDGET`, cuisine `VIETNAMESE`           | `seed-hcmut1-115` and `-116` (rating null) rank after rated places with the same score                                                                                                                                                                                  |
| Missing price                     | HCMUT Campus 1       | radius 1 km, budget `MODERATE`                               | `seed-hcmut1-117` and `-118` (price null) are kept, with no budget point                                                                                                                                                                                                |
| Budget bounds (BR-17)             | HCMUT Campus 1       | radius 3 km, budget `MODERATE` (or `BUDGET` / `PREMIUM`)     | `seed-hcmut1-119` 59,999 VND = `BUDGET`, `-120` 60,000 = `MODERATE`, `-121` 150,000 = `MODERATE`, `-122` 150,001 = `PREMIUM` (2.9 km, rating 3.4). Check `places.typical_price_vnd` / `price_level`; only the `MODERATE` ones earn a point for a `MODERATE` participant |

AC-05.1 in the BA spec uses 8 km, which is not a supported radius; the contract applies "the smallest submitted radius wins" (contract Epic 2 §10.2 #11).

Every seeded place also has `typical_price_vnd` (estimated spend per person); its `price_level` follows BR-17: `BUDGET` < 60,000 ≤ `MODERATE` ≤ 150,000 < `PREMIUM` VND. The API only returns `priceLevel`.
