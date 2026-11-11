# EPIC 2 – QA support: DB checks and failure scenarios (E2-T19)

For the Epic 2 cases that cannot be run through the staging UI or Postman alone. Table and column names come from `prisma/schema.prisma`. Run the SQL **read-only** (`SELECT`) on the staging database; the two `UPDATE` statements in section 2 change data and belong to the BE owner.

Replace `:code` with the room code (for example `'AB12CD'`).

## 1. Read-only DB checks

**One round per room and round number, one deck per round** (NFR, `UNIQUE(round_id)`):

```sql
SELECT r.room_code, ro.round_no, count(d.deck_id) AS decks
FROM rooms r JOIN rounds ro ON ro.room_id = r.room_id
LEFT JOIN master_decks d ON d.round_id = ro.round_id
WHERE r.room_code = :code GROUP BY 1, 2;          -- decks is 0 or 1, never 2
```

**Round phase, lock and no-match fingerprint:**

```sql
SELECT ro.round_no, ro.phase, ro.included_locked_at, ro.last_no_match_fingerprint, ro.excluded_place_ids
FROM rooms r JOIN rounds ro ON ro.room_id = r.room_id WHERE r.room_code = :code;
```

**Round members, exclusion and criteria status (no duplicate records per participant):**

```sql
SELECT p.nickname, rp.excluded, c.status, c.version, count(*) OVER (PARTITION BY c.participant_id) AS records
FROM rooms r
JOIN rounds ro ON ro.room_id = r.room_id
JOIN round_participants rp ON rp.round_id = ro.round_id
JOIN participants p ON p.participant_id = rp.participant_id
LEFT JOIN criteria_records c ON c.round_id = ro.round_id AND c.participant_id = rp.participant_id
WHERE r.room_code = :code ORDER BY p.nickname;    -- records is 1 per participant
```

**A departed Included participant keeps the submitted record after the lock** (`participant_id` is NULL, status `SUBMITTED`):

```sql
SELECT c.criteria_id, c.participant_id, c.status
FROM rooms r JOIN rounds ro ON ro.room_id = r.room_id
JOIN criteria_records c ON c.round_id = ro.round_id
WHERE r.room_code = :code AND c.participant_id IS NULL;
```

**Deck contents are the snapshot, ranked, at most 20, and every place serves the submitted allergies** (compare `allergen_accommodation_tags` with the allergies each member submitted):

```sql
SELECT dp.rank, dp.place_id, dp.total_score, dp.distance_km, dp.allergen_accommodation_tags
FROM rooms r JOIN rounds ro ON ro.room_id = r.room_id
JOIN master_decks d ON d.round_id = ro.round_id
JOIN deck_places dp ON dp.deck_id = d.deck_id
WHERE r.room_code = :code ORDER BY dp.rank;
```

**Room state (expired / closed cases):**

```sql
SELECT room_code, status, expires_at, closed_at FROM rooms WHERE room_code = :code;
```

**After the retention window the room and everything scoped to it is gone** (the four queries above return no rows).

## 2. Expired / closed room (TC_EP2_12, 112 to 115, 117, 135)

A real room expires 24 hours after creation, so QA needs the BE owner (or a DB user with write access to a staging room that is not shared) to force it:

```sql
UPDATE rooms SET expires_at = now() - interval '1 minute' WHERE room_code = :code;   -- expired
UPDATE rooms SET status = 'CLOSED', closed_at = now() WHERE room_code = :code;        -- closed
```

Then call any Epic 2 endpoint: expected `410 ROOM_EXPIRED` or `410 ROOM_CLOSED`, closed checked before expired. The expiry job (runs every minute) also sets `status = 'EXPIRED'` and sends `room:expired` on the socket. Postman folder 99 lists the requests.

Automated evidence on `dev`: `tests/deck.generate.test.ts` (closed room, expiry during generation), `tests/epic2.recovery.test.ts` (410 on `/context/state` and `GET /deck` for CLOSED, EXPIRED and past `expires_at`), `tests/epic2.e2e.test.ts` (expiry job sends `room:expired`; old rooms are deleted with criteria, round and deck).

## 3. Generation failure and retry (TC_EP2_111, 132, 141) and expiry during generation (TC_EP2_116)

These cannot be triggered from outside: they need a fault inside the server (the candidate query failing) or the room expiring between the two generate transactions. There is no switch for it on staging, and adding one would put test code in production. Evidence comes from the automated tests instead, which force the fault against a real database (`tests/epic2.qa-evidence.test.ts` repeats cases 111, 132 and 141 end to end):

| Case          | Test (`tests/deck.generate.test.ts`)                                             | What it proves                                                                                                          |
| ------------- | -------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| 111, 132, 141 | "technical failure: 503, round back to COLLECTING, exclusions kept, retry works" | `503 GENERATION_FAILED`, no deck row, round back to `COLLECTING`, criteria and exclusions unchanged, the retry succeeds |
| 116           | "room expiring mid generation: 410, no deck saved"                               | `410 ROOM_EXPIRED`, no deck, round released (never stuck in `GENERATING`)                                               |
| 111 (events)  | `tests/deck.events.test.ts` "failure: deck:failed with GENERATION_FAILED"        | `deck:generating` then `deck:failed`, no `deck:ready`                                                                   |

## 4. Engine cases (TC_EP2_136, 137)

- **136, cuisine point cap:** each participant adds at most one cuisine point per place (and at most one budget point), however many cuisines they select. `src/modules/deck/deck.engine.test.ts`: "gives one cuisine point per participant when any selected cuisine matches".
- **137, `excludedPlaceIds` hook:** the engine drops excluded ids before anything else, and reports no match when all are excluded. `deck.engine.test.ts`: "drops excluded ids before anything else", "reports NO_MATCH when every place is excluded". The column is `rounds.excluded_place_ids` (empty in Epic 2; filled by the Epic 4 rematch), so it cannot be exercised from the UI yet.

## 5. DB_01 to DB_10 and the other T19 cases, mapped to automated evidence

All of these run against a real Postgres in `tests/epic2.qa-evidence.test.ts` (plus the files named in sections 2 to 4). They prove the behaviour on `dev`; they do not replace a run on staging.

Two names in the QA sheet differ from the code: the item table is `deck_places` (not `master_deck_items`) and its order column is `rank` (not `position`); and the seed has 164 places in five clusters (`hcmut1` 74, `hcmut2` 30, `ktxa` 20, `ktxb` 20, `nvh` 20), not 160.

| Case          | Test in `tests/epic2.qa-evidence.test.ts`                                                                                                                                                                                 |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| DB_01         | "DB_01": parallel save and submit leave one row; a duplicate insert fails with a unique violation                                                                                                                         |
| DB_02         | "DB_02": four parallel generates give one `201` and one deck; a second `master_decks` row fails                                                                                                                           |
| DB_03         | "DB_03": 20 items, `rank` 1 to 20 without gaps, every snapshot field filled, `(deck_id, rank)` unique                                                                                                                     |
| DB_04         | "DB_04": editing the place after generation leaves `GET /deck` unchanged                                                                                                                                                  |
| DB_05, DB_06  | "DB_05 and DB_06": round 1 `CANCELLED` and round 2 `COLLECTING`, a roster per round, criteria of the cancelled round removed                                                                                              |
| DB_07         | "DB_07": deleting the room removes rounds, round members, criteria and deck (the job-driven cleanup is in `epic2.e2e.test.ts`)                                                                                            |
| DB_08         | "seed scenarios": 164 places in five clusters, 20 for more than 20 eligible, the 4 HALAL places, no match at KTX Khu B                                                                                                    |
| DB_09         | "DB_09": `total_score` stored per item (2 budget points + 1 cuisine point = 3) and absent from the deck, the `generate` response and `/state`                                                                             |
| DB_10         | "departed participant criteria": removed before the lock; kept with `participant_id` NULL after the lock when `SUBMITTED`; removed when `DRAFT`                                                                           |
| 12            | "12": Start on an expired or closed room gives `410` and no round row                                                                                                                                                     |
| 112           | "112": Submit after expiry gives `410` and nothing saved                                                                                                                                                                  |
| 115           | "115": all nine Epic 2 endpoints for the Host and a Guest give `410 ROOM_EXPIRED`                                                                                                                                         |
| 135           | "135": a participant in the grace period gets `410 ROOM_EXPIRED` once the room expires                                                                                                                                    |
| 111, 132, 141 | "generation failure and retry": `503`, no deck, round `COLLECTING`, Included set and criteria kept, retry with the same input `201`, edit then retry uses the new values, a draft only gives `409 NOT_ENOUGH_SUBMISSIONS` |
| 136, 137      | "engine hooks": at most one cuisine point per person, ties by `placeId`; `excluded_place_ids` honoured                                                                                                                    |

Not covered by any test: TC_EP2_114 (the Host leaves while the other two are reconnecting, then the room closes) and the UI side of every case (the Room Expired and Room Closed screens, the retry message), which need a browser run.
