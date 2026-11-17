# SwipEat – API Contract (EPIC 4: Consensus Resolution & Fallback)

|              |                                                                                                                                                                                  |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Version**  | v0.1 – 17 Nov 2026 (draft for review)                                                                                                                                            |
| **Owner**    | Nguyễn Anh Thy (Tech Lead) – task E4-T01                                                                                                                                         |
| **Scope**    | EPIC 4 – Round phases, automatic finalization, tie roulette, Host Force Finish, Abandon Voting, group result, Rematch, individual criteria copy                                 |
| **Based on** | Epic 4 Requirement Specification **v1.1** (BA, 16 Nov 2026; file `SwipEat_Epic_4_Requirement_Specification_v2.docx`) – BR, FR, AC, VE and decision ids (D-xx) refer to it           |
| **Extends**  | [`api-contract-epic3.md`](api-contract-epic3.md), [`api-contract-epic2.md`](api-contract-epic2.md) and [`api-contract.md`](api-contract.md) – conventions, Bearer auth, room availability, error shape, socket handshake |

Same rules as the EPIC 1–3 contracts: FE mocks against it, QA writes expected results from it, BE implements it. **A PR that changes a request/response shape, an error code or a socket event must update this file in the same PR and tell the FE.**

Status marks (✅ merged · 🚧 open PR · ⏳ not built – task id in brackets) work as in EPIC 1. Everything is ⏳ at v0.1.

---

## 1. Conventions and privacy rule

Everything in EPIC 1 §1 and EPIC 3 §1 applies unchanged: base URL `/api/v1`, JSON `camelCase`, ISO-8601 UTC timestamps, 10 KB body limit, `Authorization: Bearer <participantToken>`, nullable fields always present as `null`, Socket.IO on the same host.

**Privacy rule (BR-33, BR-36, NFR-02, VE-28) – applies to every response and event in this document:**

> Peer-facing payloads (REST and socket) carry **only** the fields listed in §4.2. They **never** contain: `winningScore`, any per-place score or total, `drawIndex`, `countedParticipantIds` / `countedBallotIds`, the list of who was pending or excluded, or any participant's Like / Pass / Super Like. These stay in the database for restricted internal use (NFR-10).
>
> The only response in EPIC 4 that contains a participant's own choices is EPIC 3 `GET …/voting/ballot/me`. Nothing in this document adds one.

BE has a test that walks every JSON key of the result response and fails on a key outside the allowed list (§4.2, E4-T07, VE-28). The FE zod schema is `strict()` for the same reason.

---

## 2. Round phases (BR-31, §4)

One `RoundPhase` enum spans EPIC 2–4. Room `ACTIVE` / `EXPIRED` / `CLOSED` is an EPIC 1 **room status** and is never a phase.

| Phase          | Set by                                    | Meaning                                                                          | Blocks a new round? | Terminal? |
| -------------- | ----------------------------------------- | -------------------------------------------------------------------------------- | ------------------- | --------- |
| `COLLECTING`   | EPIC 2                                    | Criteria are collected                                                           | yes                 | no        |
| `GENERATING`   | EPIC 2                                    | Master Deck generation in progress                                               | yes                 | no        |
| `NO_MATCH`     | EPIC 2                                    | No eligible place; criteria editable                                             | yes                 | no        |
| `DECK_READY`   | EPIC 2                                    | Deck committed. **Handoff only**: the same transaction moves on to `VOTING`      | yes                 | no        |
| `VOTING`       | EPIC 4 (E4-T23)                           | Ballots are accepted (EPIC 3 Swipe / Review / Submit)                            | yes                 | no        |
| `FINALIZING`   | EPIC 4 (E4-T05)                           | Cutoff taken, ballots frozen, scoring. Held **inside one transaction**           | yes                 | no        |
| `TIE_ROULETTE` | EPIC 4 (E4-T05)                           | Server draw among tied top places. Held **inside the same transaction**          | yes                 | no        |
| `RESOLVED`     | EPIC 4                                    | One winner committed (`DIRECT_SCORE` or `ROULETTE`). Read-only                   | **no**              | **yes**   |
| `NO_POSITIVE`  | EPIC 4                                    | Counted ballots contain no Like. No winner, no roulette. Read-only               | **no**              | **yes**   |
| `CANCELLED`    | EPIC 2 (Cancel), EPIC 4 (Abandon Voting)  | Round cancelled; the room is back in the Lobby                                   | **no**              | **yes**   |

```
 COLLECTING ─► GENERATING ─► DECK_READY ═► VOTING ─┬─ all included submitted ─────────┐
     ▲  │            │      (automatic)      │     ├─ Host Force Finish (≥2 accepted) ┤
     │  │            ▼                       │     │                                  ▼
     │  │        NO_MATCH                    │     │                   FINALIZING ─► [TIE_ROULETTE] ─► RESOLVED
     │  ▼            │ cancel                │     │                        └─(no Like)──────────────► NO_POSITIVE
     │ CANCELLED ◄───┘                       │     └─ Host Abandon Voting (0–1 accepted) ─► CANCELLED
     └──────────── rematch start (new round, new roundId) ◄── RESOLVED / NO_POSITIVE
```

Rules:

- `DECK_READY → VOTING` is automatic (no Host click, no extra request). The `deck:ready` event is kept (EPIC 2 §8.1).
- `FINALIZING` and `TIE_ROULETTE` are written **only inside the finalization transaction** (E4-T05), so a client normally never reads them from the API. If a client does see either (a future async variant), it shows **one "Resolving…" view** and never guesses a winner (FR-31, AC-10.3).
- Only `RESOLVED`, `NO_POSITIVE` and `CANCELLED` are terminal. A terminal round never changes again (invariants §4.2 of the spec).
- Epic 2 **Cancel** stays limited to `COLLECTING` and `NO_MATCH`. A `VOTING` round is ended only by Abandon Voting (§5.3).

### 2.1 "Latest round" vs "blocking active round" (spec §4)

| Term                      | Definition                                                                                                         | Used for                                                                 |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------ |
| **Latest round**          | The round with the highest `roundNo` in the room, whatever its phase                                               | Result screen, Rematch, `GET …/round/result`, `GET …/context/state`      |
| **Blocking active round** | The latest round **iff** its phase is one of `COLLECTING, GENERATING, NO_MATCH, DECK_READY, VOTING, FINALIZING, TIE_ROULETTE` | Epic 2 Start: a blocking active round refuses a new Start               |

This **replaces** the EPIC 2 §3.1 definition ("active round = latest round not `CANCELLED`"): a `RESOLVED` / `NO_POSITIVE` round is the latest round but is **not** blocking, so it no longer causes `DECK_ALREADY_FINALIZED` (E4-T09).

What a Host's Start means depends on the latest round:

| Latest round             | Host "Start new round"                                                                                           | Ref                  |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------- | -------------------- |
| none, or `CANCELLED`     | Normal EPIC 2 Start (`POST …/context/start`), `excludedPlaceIds = []`                                            | FR-42, AC-08.10      |
| `RESOLVED`, `NO_POSITIVE`| **Rematch** (§5.6). `POST …/context/start` answers `409 REMATCH_REQUIRED`                                        | BR-22, FR-25         |
| any blocking phase       | refused as in EPIC 2 (`CONTEXT_ALREADY_STARTED` / `DECK_ALREADY_FINALIZED` – see EPIC 2 §6.2)                    | –                    |

`GET …/context/state` (EPIC 2 §6.9) returns the **latest round** while it is non-terminal or `RESOLVED` / `NO_POSITIVE`, so the FE can route to the result. `round: null` (Lobby) means no round, or the latest round is `CANCELLED`.

### 2.2 Additive changes to EPIC 2 shapes

`RoundDto` (EPIC 2 §4) gains three fields. Old clients ignoring them keep working.

```ts
interface RoundDto {
  roundId: string; // NEW
  roundNo: number;
  phase: RoundPhase; // now the 10-value enum of §2
  startedAt: string;
  previousRoundId: string | null; // NEW – set on a rematch round (E4-T12), else null
  roomStateVersion: number; // NEW – §4.3
}
```

`GET …/context/criteria/me` (EPIC 2 §6.4) gains `canCopyPreviousCriteria: boolean` (§5.7). Everything else of EPIC 2 and EPIC 3 is unchanged except the points in §9.

---

## 3. Domain constants

| Constant                        | Value | Rule                                         |
| ------------------------------- | ----- | -------------------------------------------- |
| `MIN_ACCEPTED_FOR_FORCE_FINISH` | 2     | BR-10, BR-12, D-06/07                        |
| `MAX_ACCEPTED_FOR_ABANDON`      | 1     | BR-32 (0 or 1 accepted ballot)               |
| `MIN_REMATCH_PARTICIPANTS`      | 3     | BR-22 – same as EPIC 2 `MIN_ROUND_PARTICIPANTS` |
| `LIKE_POINTS` / `SUPER_LIKE_BONUS` | 1 / 1 | BR-04, BR-05 – internal; never in a payload |

Scoring (BR-04…BR-08, BR-11, BR-38): `score(place) = Likes + Super Likes`, Pass = 0, no negatives, no EPIC 2 rank weight. Candidates have `score > 0`. One unique top candidate → `DIRECT_SCORE`; several → `ROULETTE` over the tied top places in **deck order**; no candidate → `NO_POSITIVE` (`NONE`).

---

## 4. Shared data shapes (TypeScript)

BE: `src/modules/result/result.types.ts`. FE: `src/api/result-schemas.ts` (zod, `strict()`).

```ts
type RoundPhase =
  | 'COLLECTING' | 'GENERATING' | 'NO_MATCH' | 'DECK_READY' | 'VOTING'
  | 'FINALIZING' | 'TIE_ROULETTE' | 'RESOLVED' | 'NO_POSITIVE' | 'CANCELLED';

type ResolutionTrigger = 'ALL_SUBMITTED' | 'HOST_FORCE_FINISH';
type ResolutionMethod = 'DIRECT_SCORE' | 'ROULETTE' | 'NONE';
type RematchRequestStatus = 'PENDING' | 'DECLINED' | 'ACCEPTED';
```

### 4.1 Result state – the response of `GET …/round/result` (§5.1)

```ts
interface RoundResultStateDto {
  // ── §9.1 peer payload (the strict part) ──
  roundId: string;
  deckId: string;
  roomStateVersion: number; // monotonic, §4.3
  phase: RoundPhase; // VOTING | FINALIZING | TIE_ROULETTE | RESOLVED | NO_POSITIVE | CANCELLED
  resultId: string | null; // null until a result is committed
  trigger: ResolutionTrigger | null; // null until committed. Separate from method (BR-19)
  method: ResolutionMethod | null; // null until committed
  includedVoterCount: number; // size of the locked included roster
  acceptedVoterCount: number; // ballots counted (after a result) / accepted so far (while VOTING)
  winnerPlaceId: string | null; // null unless phase = RESOLVED
  winnerPlaceSnapshotRef: string | null; // "<deckId>/<placeId>", null unless RESOLVED
  tiedTopPlaceIds: string[]; // [] unless method = ROULETTE; in Master Deck order (BR-38)

  // ── derived from the locked deck snapshot (BR-19, AC-06.4) – no extra call needed ──
  winnerPlace: DeckPlaceDto | null; // EPIC 2 §4 card of the winner; null unless RESOLVED
  tiedPlaces: DeckPlaceDto[]; // cards of tiedTopPlaceIds, same order; [] unless ROULETTE. No scores

  // ── status only ──
  votingProgress: VotingProgressDto | null; // only while phase = VOTING
  hostActions: HostActionsDto | null; // only for the CURRENT Host, only while phase = VOTING
  rematchRequest: RematchRequestDto | null; // the open or last request of this round (§5.5)
}

interface VotingProgressDto {
  includedCount: number;
  acceptedCount: number;
  pendingCount: number; // includedCount − acceptedCount
}

/** Server-evaluated, so a Host who is not in the roster (D-09) needs no EPIC 3 call. */
interface HostActionsDto {
  canForceFinish: boolean; // acceptedCount ≥ 2 ∧ pendingCount ≥ 1 ∧ room ACTIVE
  canAbandon: boolean; // acceptedCount ≤ 1 ∧ pendingCount ≥ 1 ∧ room ACTIVE
}

interface RematchRequestDto {
  requestId: string;
  roundId: string; // the finished round the request is about
  status: RematchRequestStatus;
  requestedByParticipantId: string | null; // null if the requester has left (SetNull)
  createdAt: string;
  decidedAt: string | null;
}
```

Before a result exists: `resultId`, `trigger`, `method`, `winner*` are `null`, `tiedTopPlaceIds` / `tiedPlaces` are `[]`, and `acceptedVoterCount` is the count so far. The FE must not render a result from those values.

**Allowed keys (the VE-28 list):** exactly the keys above, at the depths above. `winnerPlace` / `tiedPlaces` items contain only `DeckPlaceDto` keys (EPIC 2 §4), never a score or a vote count.

**Must never appear (BR-33, FR-39, VE-28):** `winningScore`, `scores`, `score`, `totals`, `voteCount`, `drawIndex`, `countedParticipantIds`, `countedBallotIds`, `pendingParticipantIds`, `excludedParticipantIds`, `choices`, `decision`, `superLikePlaceId`, `resultVersion`.

### 4.2 Trigger and method

| `trigger`           | `method`       | Phase         | UI label pair (WF-05 / WF-08 / WF-04)                                   |
| ------------------- | -------------- | ------------- | ----------------------------------------------------------------------- |
| `ALL_SUBMITTED`     | `DIRECT_SCORE` | `RESOLVED`    | "Everyone voted" + "Top score"                                          |
| `ALL_SUBMITTED`     | `ROULETTE`     | `RESOLVED`    | "Everyone voted" + "Tie roulette"                                       |
| `ALL_SUBMITTED`     | `NONE`         | `NO_POSITIVE` | "Everyone voted" + "No winner"                                          |
| `HOST_FORCE_FINISH` | `DIRECT_SCORE` | `RESOLVED`    | "Host finished early" + "Top score" + "Counted n of N votes" (WF-08)    |
| `HOST_FORCE_FINISH` | `ROULETTE`     | `RESOLVED`    | "Host finished early" + "Tie roulette"                                  |
| `HOST_FORCE_FINISH` | `NONE`         | `NO_POSITIVE` | "Host finished early" + "No winner" (forced no-positive, spec §3)       |

The two labels are always shown separately (BR-19). A forced result says only "Only submitted votes were counted" and never lists who was pending.

### 4.3 `roomStateVersion` (BR-29)

`Room.stateVersion` is an integer that only goes up. The server increments it **inside the transaction** of every EPIC 4 state change (result committed, abandon, rematch request, decline, rematch start) with one shared helper (E4-T08).

Client rule (FE, `result-realtime.ts`):

1. Event for another `roundId` than the store's current round → ignore (VE-29), unless it is `context:started` (§6) which switches the round.
2. `event.roomStateVersion ≤ store.roomStateVersion` → ignore (stale or duplicate, VE-29, VE-30).
3. Otherwise → refetch `GET …/round/result` and replace the store. The event never carries result data; the REST response is authoritative.
4. After every (re)connect and on every focus-return, refetch once (FR-10, AC-05.4, AC-10.1). No server push is needed for reconnect.

---

## 5. REST endpoints

All 🔒 = `Authorization: Bearer <participantToken>`. Host-only endpoints check the **current** room role inside the transaction, never a role read earlier (BR-28, AC-04.5). **Host actions follow the room role, not round membership** (EPIC 2 §3.4, D-09): a Host outside the roster can still Force Finish, Abandon and start a Rematch.

| #   | Method & path                                              | Who                       | Allowed phase of the latest round        | Status |
| --- | ---------------------------------------------------------- | ------------------------- | ---------------------------------------- | ------ |
| 5.1 | `GET /rooms/:roomCode/round/result`                        | any current room member   | any (reads state)                        | ⏳ [E4-T07] |
| 5.2 | `POST /rooms/:roomCode/round/force-finish`                 | current Host              | `VOTING`                                 | ⏳ [E4-T10] |
| 5.3 | `POST /rooms/:roomCode/round/abandon`                      | current Host              | `VOTING`                                 | ⏳ [E4-T25] |
| 5.4 | `POST /rooms/:roomCode/rematch/request`                    | any current room member   | `RESOLVED`, `NO_POSITIVE`                | ⏳ [E4-T11] |
| 5.5 | `POST /rooms/:roomCode/rematch/request/decline`            | current Host              | `RESOLVED`, `NO_POSITIVE`                | ⏳ [E4-T11] |
| 5.6 | `POST /rooms/:roomCode/rematch/start`                      | current Host              | `RESOLVED`, `NO_POSITIVE`                | ⏳ [E4-T12] |
| 5.7 | `POST /rooms/:roomCode/context/criteria/me/copy-previous`  | the caller, included only | `COLLECTING` of a rematch round          | ⏳ [E4-T26] |

There is **no** client "finalize" command and none that names a winner (FR-02). Auto-finalization runs inside the last accepted Submit Ballot transaction (§7.1).

### 5.1 Current result – `GET /api/v1/rooms/:roomCode/round/result` 🔒 ⏳ [E4-T07] (FR-18, FR-22, AC-06.1, AC-12.1…12.2)

Readable by **every current room member** – included voters, excluded and waiting members, a Host outside the roster (BR-18, AC-06.1). Called on entering the result route, after every `round:resolved` / `round:abandoned` / `rematch:*` event, after (re)connect, and for Check Status (NFR-06).

- **Pre-conditions:** room `ACTIVE` (otherwise EPIC 1 `410`); a latest round exists (else `409 CONTEXT_NOT_STARTED`).
- **Response `200`:** `RoundResultStateDto` (§4.1).

Example – `RESOLVED` by roulette after Force Finish, caller is the Host (WF-03 / WF-08):

```json
{
  "roundId": "r-42",
  "deckId": "d-42",
  "roomStateVersion": 108,
  "phase": "RESOLVED",
  "resultId": "result-42",
  "trigger": "HOST_FORCE_FINISH",
  "method": "ROULETTE",
  "includedVoterCount": 3,
  "acceptedVoterCount": 2,
  "winnerPlaceId": "seed-hcmut1-001",
  "winnerPlaceSnapshotRef": "d-42/seed-hcmut1-001",
  "tiedTopPlaceIds": ["seed-hcmut1-001", "seed-hcmut1-004"],
  "winnerPlace": { "rank": 1, "placeId": "seed-hcmut1-001", "name": "Phở Hòa Pasteur", "photoUrl": "/places/placeholder-vietnamese.jpg", "address": "260C Pasteur, P. Võ Thị Sáu, Q.3", "latitude": 10.7769, "longitude": 106.6869, "cuisineTags": ["VIETNAMESE"], "priceLevel": "BUDGET", "rating": 4.5, "menuPreview": "Phở tái, nạm, gầu", "menuUrl": null, "dietarySupportTags": [], "allergenAccommodationTags": [], "distanceKm": 1.2, "metadataSource": "TEAM_SEED" },
  "tiedPlaces": [ { "rank": 1, "placeId": "seed-hcmut1-001", "…": "DeckPlaceDto" }, { "rank": 4, "placeId": "seed-hcmut1-004", "…": "DeckPlaceDto" } ],
  "votingProgress": null,
  "hostActions": null,
  "rematchRequest": null
}
```

Example – still voting, caller is the current Host (WF-01):

```json
{
  "roundId": "r-42", "deckId": "d-42", "roomStateVersion": 101, "phase": "VOTING",
  "resultId": null, "trigger": null, "method": null,
  "includedVoterCount": 3, "acceptedVoterCount": 2,
  "winnerPlaceId": null, "winnerPlaceSnapshotRef": null,
  "tiedTopPlaceIds": [], "winnerPlace": null, "tiedPlaces": [],
  "votingProgress": { "includedCount": 3, "acceptedCount": 2, "pendingCount": 1 },
  "hostActions": { "canForceFinish": true, "canAbandon": false },
  "rematchRequest": null
}
```

Rules:

- `tiedTopPlaceIds` / `tiedPlaces` only when `method = ROULETTE`, in Master Deck order; `[]` otherwise (AC-12.1, AC-12.2). They are published **only after cutoff**.
- For `NO_POSITIVE`: `trigger` is `ALL_SUBMITTED` or `HOST_FORCE_FINISH`, `method = NONE`, `winnerPlaceId = null`, `winnerPlaceSnapshotRef = null`.
- For `CANCELLED` (abandoned): `resultId = null`; the FE goes to the Lobby.
- `hostActions` is `null` for everyone except the current Host. A former Host after a transfer gets `null`.
- The response never contains anything from the "must never appear" list (§4.1).

Errors: guard §8.1 steps 1–4.

### 5.2 Force Finish – `POST /api/v1/rooms/:roomCode/round/force-finish` 🔒 ⏳ [E4-T10] (UC-02, FR-12…FR-17, AC-04.1…04.7, AC-05.x)

The Host ends voting early. The FE shows the mandatory confirmation (WF-02) first; the server accepts only the confirmed call (BR-13).

```json
{ "confirm": true }
```

In **one transaction** with the round lock (lock order: room, then round) the server re-checks, in this order:

| #   | Check                                          | Failure                                                      |
| --- | ---------------------------------------------- | ------------------------------------------------------------ |
| 1   | caller is the **current** Host (D-09: may be outside the roster) | `403 NOT_HOST`                                 |
| 2   | room `ACTIVE`, not expired                     | `410 ROOM_EXPIRED` / `ROOM_CLOSED`                           |
| 3   | a `RoundResult` already exists                 | **`200` with the existing result** (idempotent, below)       |
| 4   | phase is `VOTING`                              | `409 ROUND_ALREADY_TERMINAL` (RESOLVED / NO_POSITIVE / CANCELLED) or `409 INVALID_PHASE` |
| 5   | `confirm === true`                             | `409 CONFIRMATION_REQUIRED`                                  |
| 6   | accepted ballots ≥ 2                           | `409 INSUFFICIENT_ACCEPTED_BALLOTS` (details tell the FE to offer Abandon) |
| 7   | pending ≥ 1                                    | (cannot happen without step 3: everyone submitted = result exists) |

Then `finalizeRound(tx, roundId, HOST_FORCE_FINISH)`. Pending voters are **not** counted and never become Pass (BR-15).

| Outcome                                                | HTTP  | Body                  | Events (after commit)                  |
| ------------------------------------------------------ | ----- | --------------------- | -------------------------------------- |
| This call committed the result                         | `201` | `RoundResultStateDto` | `round:resolved`                       |
| A result existed already (last ballot won the race, or a second Host tab) | `200` | `RoundResultStateDto` with the **existing** `resultId` and its original `trigger` (`ALL_SUBMITTED` in the race) | none (already sent) |

A result is never created twice (BR-14, AC-04.6, AC-05.3, VE-03, VE-07). Body validation (`confirm` not a boolean) is `400 VALIDATION_ERROR` and runs last, as in EPIC 2 §5.1.

### 5.3 Abandon Voting – `POST /api/v1/rooms/:roomCode/round/abandon` 🔒 ⏳ [E4-T25] (UC-08, FR-36, FR-37, AC-11.1…11.4)

The Host ends a stuck round that has **0 or 1** accepted ballot and goes back to the Lobby. There is no winner and no result (BR-32).

```json
{ "confirm": true }
```

Checks in one transaction with the round lock:

| #   | Check                                      | Failure                                                                                     |
| --- | ------------------------------------------ | ------------------------------------------------------------------------------------------- |
| 1   | caller is the current Host                 | `403 NOT_HOST` (AC-11.4)                                                                    |
| 2   | room `ACTIVE`                              | `410 ROOM_EXPIRED` / `ROOM_CLOSED`                                                          |
| 3   | latest round is already `CANCELLED`        | **`200`** same body (repeated call, idempotent)                                             |
| 4   | phase is `VOTING`                          | `409 ROUND_ALREADY_TERMINAL` (RESOLVED / NO_POSITIVE) or `409 INVALID_PHASE` (FINALIZING, other) – VE-32 |
| 5   | `confirm === true`                         | `409 CONFIRMATION_REQUIRED`                                                                 |
| 6   | accepted ≤ 1 and pending ≥ 1               | `409 ABANDON_NOT_ALLOWED` when 2 or more are accepted – the FE refreshes and offers Force Finish (AC-11.3, VE-21) |

Success `200`:

```json
{ "roundId": "r-42", "phase": "CANCELLED", "roomStateVersion": 103 }
```

The round becomes `CANCELLED` (never `NO_POSITIVE`), no `RoundResult` is created, accepted ballot rows stay for internal audit only, `roomStateVersion` is incremented. After commit: `round:abandoned` to the room (§6). Every client clears its EPIC 3 draft and goes to the Lobby; the Host's next Start is a **normal EPIC 2 Start** (§2.1).

### 5.4 Request rematch – `POST /api/v1/rooms/:roomCode/rematch/request` 🔒 ⏳ [E4-T11] (UC-06, FR-23, FR-24, BR-35, AC-08.1, AC-08.7)

Any current member of an `ACTIVE` room whose latest round is `RESOLVED` or `NO_POSITIVE`. No body. A request is optional: the Host can also start directly (§5.6).

| Case                                                                    | HTTP  | Body                                             | Events                                    |
| ----------------------------------------------------------------------- | ----- | ------------------------------------------------ | ----------------------------------------- |
| No open request for this round → create `PENDING`                       | `201` | `{ "rematchRequest": RematchRequestDto, "roomStateVersion": n }` | `rematch:requested`        |
| A `PENDING` request already exists (any requester) – one open request per round (BR-35) | `200` | the existing request, no new row                 | none                                      |
| The last request of this round was `DECLINED`                           | `409 REMATCH_ALREADY_DECLINED` | error                         | none                                      |
| Latest round is not `RESOLVED` / `NO_POSITIVE`                          | `409 INVALID_PHASE` | error                              | none                                      |

Guard §8.1 steps 1–4 (a member who has left gets `INVALID_SESSION` / `NOT_A_PARTICIPANT`). The request survives a refresh and a Host transfer: it is part of §5.1 (`rematchRequest`).

### 5.5 Decline rematch request – `POST /api/v1/rooms/:roomCode/rematch/request/decline` 🔒 ⏳ [E4-T11] (FR-41, AC-08.8, AC-08.9, VE-24, VE-25)

Current Host only; no body. Sets the open request to `DECLINED`, stores `decidedAt` and the deciding participant, and keeps the result untouched. The requester is told through `rematch:declined`. The Host can still start directly.

| Case                                    | HTTP  | Body                                                             | Events              |
| --------------------------------------- | ----- | ---------------------------------------------------------------- | ------------------- |
| `PENDING` request → `DECLINED`          | `200` | `{ "rematchRequest": RematchRequestDto, "roomStateVersion": n }` | `rematch:declined`  |
| Already `DECLINED` (repeat / second tab)| `200` | same body, no event                                              | none                |
| No request for this round (or `ACCEPTED`) | `409 NO_OPEN_REMATCH_REQUEST` | error                                    | none                |
| Caller is not the current Host (a former Host after transfer included) | `403 NOT_HOST` | error                             | none                |

### 5.6 Start rematch – `POST /api/v1/rooms/:roomCode/rematch/start` 🔒 ⏳ [E4-T12] (UC-06, FR-25…FR-27, FR-29, FR-30, FR-40, AC-08.2…08.6, AC-09.x)

Current Host only. Works **with or without** an open request: with one, it accepts it (`PENDING → ACCEPTED`); without, it is a direct start (BR-21, FR-40, AC-08.6).

```json
{ "confirm": true }
```

Checks in one transaction with the **room** lock:

| #   | Check                                                     | Failure                                                                                         |
| --- | --------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| 1   | caller is the current Host                                | `403 NOT_HOST` (VE-31)                                                                          |
| 2   | room `ACTIVE`, not expired                                | `410 ROOM_EXPIRED` / `ROOM_CLOSED` (AC-08.5)                                                    |
| 3   | latest round is a `COLLECTING` round whose `previousRoundId` is the finished round (double click / second tab) | **`200`** with that round (idempotent, one new round – AC-08.4, VE-15) |
| 4   | latest round is `RESOLVED` or `NO_POSITIVE`               | `409 INVALID_PHASE`                                                                             |
| 5   | `confirm === true`                                        | `409 CONFIRMATION_REQUIRED`                                                                     |
| 6   | ≥ 3 current eligible room members                         | `409 NOT_ENOUGH_PARTICIPANTS`; the previous result is kept (AC-08.3, VE-14)                     |

The new round is created like an EPIC 2 Start: `roundNo = last + 1`, roster = every current room participant (late joiners included, AC-09.2), phase `COLLECTING`, `previousRoundId` set, criteria `NOT_STARTED`. `excludedPlaceIds` = **all `DeckPlace` ids of the previous round's deck, read on the server, never from the client** (BR-23, BR-24, FR-26, FR-27, AC-09.1). Only the immediately previous deck is excluded (AC-09.8). An exhausted catalog is the normal EPIC 2 `NO_MATCH` at generate time (AC-09.5, VE-16, VE-27), not an error here. The old deck, ballots and result are never touched.

Success `201` (first call) or `200` (repeat): `ContextStateDto` (EPIC 2 §4) of the new round, with the §2.2 additions. After commit: `context:started` to the room (§6).

**Plain `POST …/context/start` after a `RESOLVED` / `NO_POSITIVE` round** answers `409 REMATCH_REQUIRED` with `details: [{ "field": "round", "rule": "USE_REMATCH_START" }]`.

### 5.7 Copy previous criteria – `POST /api/v1/rooms/:roomCode/context/criteria/me/copy-previous` 🔒 ⏳ [E4-T26] (FR-28, BR-25, AC-09.3, AC-09.6, VE-26)

Each member's **own** opt-in, off by default. There is no Host endpoint and no way to copy for another member. No body.

- Pre-conditions: caller is an included member of the current round; phase `COLLECTING`; the round has a `previousRoundId` (else `409 INVALID_PHASE`).
- Copies the caller's **`SUBMITTED`** criteria of the previous round into the caller's new record as **`DRAFT`**. A previous `DRAFT` is never copied.
- The caller has no `SUBMITTED` record in the previous round (new member, pending or excluded): `409 NO_PREVIOUS_CRITERIA`; the record stays `NOT_STARTED` (VE-26).
- The copy is a normal draft: the member reviews it and must press Submit; all EPIC 2 validation and hard constraints run on submit (AC-09.3).

Success `200`: `MyCriteriaDto` (EPIC 2 §4) with `status: "DRAFT"`. After commit: `criteria:updated` to the caller's other sockets and `context:status-changed` (`CRITERIA_SAVED`) as for any draft save (EPIC 2 §6.5).

`GET …/context/criteria/me` returns `canCopyPreviousCriteria: true` only when this call would succeed, so the FE knows when to show the option.

---

## 6. Socket.IO events (server → client)

Handshake and rooms unchanged (EPIC 1 §7): every socket is in `room:<roomId>` and `participant:<participantId>`. EPIC 4 adds **no** client → server event.

**Every EPIC 4 event carries `roundId` and `roomStateVersion` (BR-29)** and is applied with the rule of §4.3. Events never carry result data: the client refetches §5.1. One emit per commit, **after** the transaction (same pattern as `vote:status-changed`).

Target of every event below: `room:<roomId>` – all current members, including waiting and excluded ones (BR-18). Exception: none.

| Event                  | Payload                                                                                              | Sent when                                                                                  | FE behaviour                                                                                                  | Task   |
| ---------------------- | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------- | ------ |
| `round:resolved`       | `{ roundId, roomStateVersion, resultId, phase }` (`phase` = `RESOLVED` \| `NO_POSITIVE`)             | A result was committed (`ALL_SUBMITTED` or `HOST_FORCE_FINISH`)                            | Refetch §5.1, go to the result route. A voter who has not submitted sees WF-06 (§7.2)                         | E4-T08 |
| `round:abandoned`      | `{ roundId, roomStateVersion }`                                                                      | §5.3 committed (`CANCELLED`)                                                               | Clear EPIC 3 drafts, go to the Lobby. A pending voter sees WF-06 (abandoned variant)                         | E4-T25 |
| `round:phase-changed`  | `{ roundId, roomStateVersion, phase }`                                                               | **Reserved.** Only if `FINALIZING` / `TIE_ROULETTE` are ever committed separately          | Show the "Resolving…" view; refetch §5.1                                                                      | –      |
| `rematch:requested`    | `{ roundId, roomStateVersion, requestId, requestedByParticipantId }`                                 | §5.4 created a request                                                                     | Refetch §5.1. Current Host sees the request banner; the requester sees "Waiting for the Host"                 | E4-T11 |
| `rematch:declined`     | `{ roundId, roomStateVersion, requestId, requestedByParticipantId }`                                 | §5.5 declined it                                                                           | Refetch §5.1. The requester sees "The Host declined"; the result stays                                        | E4-T11 |
| `context:started`      | EPIC 2 payload `{ status: ContextStatusDto }`, now with `status.round.roundId`, `previousRoundId`, `roomStateVersion` | §5.6 (or an EPIC 2 Start) created a round                      | Drop the old result state, go to criteria of the new `roundId` (VE-12). Members not in `status.participants` wait | E4-T12 |

Reused events (EPIC 3 / EPIC 1) in EPIC 4:

| Event                          | Behaviour in EPIC 4                                                                                                                                                  |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `deck:ready`                   | Unchanged. The round is already `VOTING` when it is sent (§2).                                                                                                       |
| `vote:status-changed`          | Unchanged (EPIC 3 §5.1). The last accepted ballot may be followed by `round:resolved` in the same request.                                                           |
| `voting:terminated`            | **Not** used for result or abandon: EPIC 4 uses `round:resolved` / `round:abandoned`. `ELIGIBILITY_LOST` (a voter left) is unchanged. The EPIC 3 reasons `ROUND_ADVANCED` / `ROUND_CANCELLED` stay unused. |
| `room:closed` / `room:expired` | Terminal screen. A cutoff committed before expiry still settles internally, but clients only show the room terminal experience (BR-27, AC-05.7, VE-22).               |
| `context:status-changed` (`HOST_CHANGED`) | Refetch §5.1 so `hostActions` and the rematch banner follow the new Host. A pending rematch request survives the transfer (AC-08.9, VE-25).                |

### 6.1 Reconnect and refresh (FR-10, AC-05.4, AC-10.1)

No server work: after every (re)connect the FE calls `GET …/context/state` (EPIC 2 §6.9) and, if the latest round is `VOTING` or terminal, `GET …/round/result` (§5.1). The stored `roomStateVersion` decides what to replace (§4.3). A refresh during or after roulette shows the same stored winner and plays no new animation (§7.3).

---

## 7. Behaviour the clients and QA rely on

### 7.1 Automatic finalization (UC-01, FR-02, FR-03, BR-02, BR-15, BR-16)

- Inside the transaction of the **last accepted** `POST …/voting/ballot` (EPIC 3 §4.3), after inserting the ballot, the server counts accepted ballots against the locked included roster. If all included voters have submitted it calls `finalizeRound(…, ALL_SUBMITTED)` **in the same transaction**. No timer, no client command (AC-01.1, AC-01.2).
- The round lock and the `phase = VOTING` check move **inside** that transaction, so a ballot is either before or after the cutoff. A ballot after the cutoff is rejected with `409 ROUND_NOT_VOTING` and is never reported as accepted-but-not-counted (AC-05.2).
- Only ballots accepted before the cutoff are counted, including those of voters who left afterwards (`participantId` becomes `NULL`, BR-37, AC-05.5, VE-23). Draft, late, excluded and non-included ballots never count (AC-01.3).
- Everything is one transaction: on any error the round stays `VOTING` and no result exists (BR-20, VE-11). Exactly one `RoundResult` per round (`resultId`).

### 7.2 Voter whose round ended (WF-06, BR-34, FR-38, AC-10.8, AC-10.9)

A voter who has not submitted when the phase leaves `VOTING` (result or abandon) cannot submit any more:

- `POST …/voting/ballot` answers `409 ROUND_NOT_VOTING` with the authoritative round snapshot (§8) – never `201` / `200` (the equivalent retry of an **already accepted** ballot still answers `200 ALREADY_ACCEPTED`, EPIC 3 §4.3.2).
- The FE blocks edits and Submit, deletes the local draft, and shows "The round ended before your vote was submitted" with a button to the result (or the Lobby after an abandon). No Retry, no "submitted" message.

### 7.3 Roulette (UC-03, BR-08, BR-09, BR-30, BR-38, FR-19, FR-20, FR-44)

- The server draws **once**, with `crypto.randomInt` over the tied top places in deck order, and stores the winner. `drawIndex` stays internal.
- The client animates or skips to the stored `winnerPlaceId`; it never picks. The wheel shows only `tiedPlaces` (names from the snapshot) and **no score**. The winner is hidden until the animation ends or the user presses Skip. The animation plays once per `resultId`; refresh or a duplicate event shows the result directly. `prefers-reduced-motion` shows the winner immediately.

### 7.4 Lifecycle guards

- Every EPIC 4 command re-checks the room **inside its transaction** and answers `410 ROOM_EXPIRED` / `ROOM_CLOSED` (BR-27, AC-05.6). The expiry job never touches a committed `RoundResult` (AC-05.7).
- A committed result, an abandon and a rematch start each increment `roomStateVersion` once.
- A result, a deck, a ballot and a previous round are immutable after commit; a rematch creates a new `roundId` and never carries ballots or `SUBMITTED` status over (BR-26, NFR-09).

---

## 8. Errors

Same shape and rules as EPIC 1 §5: `{ error: { code, message, details? } }`, clients switch on `code`, never on `message`. New codes for EPIC 4:

| HTTP | `code`                          | When                                                                                                                                  | Ref                       |
| ---- | ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | ------------------------- |
| 409  | `ROUND_NOT_VOTING`              | Submit Ballot when the round is no longer `VOTING` (cutoff passed, resolved, abandoned). Carries the round snapshot below            | FR-38, VE-06, AC-10.9     |
| 409  | `INSUFFICIENT_ACCEPTED_BALLOTS` | Force Finish with fewer than 2 accepted ballots. `details: [{ "field": "acceptedCount", "rule": "min", "min": 2, "actual": n }]`; FE refreshes and offers Abandon | BR-12, AC-04.4, AC-04.7   |
| 409  | `ABANDON_NOT_ALLOWED`           | Abandon with 2 or more accepted ballots. FE refreshes and offers Force Finish                                                        | BR-32, AC-11.3, VE-21     |
| 409  | `INVALID_PHASE`                 | The command does not fit the latest round's phase (`FINALIZING`, `TIE_ROULETTE`, `VOTING` for a rematch command, not `COLLECTING` for criteria copy, …). `details` carry the current `phase` | VE-32, FR-15               |
| 409  | `ROUND_ALREADY_TERMINAL`        | Abandon on a `RESOLVED` / `NO_POSITIVE` round, or Force Finish on a `CANCELLED` round. (Force Finish on a resolved round returns the existing result with `200`, §5.2.) `details` carry `phase` | VE-32, AC-05.3             |
| 409  | `REMATCH_REQUIRED`              | Plain EPIC 2 Start while the latest round is `RESOLVED` / `NO_POSITIVE`. The Host must use §5.6                                      | BR-22, FR-25              |
| 409  | `REMATCH_ALREADY_DECLINED`      | Request rematch after the Host declined the request of this round. The Host can still start directly                                  | BR-35, AC-08.8            |
| 409  | `NO_OPEN_REMATCH_REQUEST`       | Decline when there is no `PENDING` request (none made, or already `ACCEPTED`)                                                         | FR-41                     |
| 409  | `NO_PREVIOUS_CRITERIA`          | Copy previous criteria when the caller has no `SUBMITTED` record in the previous round                                                | AC-09.6, VE-26            |

Reused (same code, same HTTP status as before): `NOT_HOST` 403, `ROOM_EXPIRED` / `ROOM_CLOSED` 410, `NOT_ENOUGH_PARTICIPANTS` 409 (rematch start with fewer than 3 members), `CONFIRMATION_REQUIRED` 409 (missing `confirm: true`), `CONTEXT_NOT_STARTED` 409, `NOT_IN_CURRENT_ROUND` 403 (criteria copy only), `VALIDATION_ERROR` 400, `INVALID_ROOM_CODE`, `INVALID_SESSION`, `NOT_A_PARTICIPANT`, `INTERNAL_ERROR`.

`ROUND_NOT_VOTING` and `INVALID_PHASE` / `ROUND_ALREADY_TERMINAL` return the authoritative state so the client reconciles without a second call:

```json
{
  "error": {
    "code": "ROUND_NOT_VOTING",
    "message": "This round is no longer accepting votes.",
    "details": [{ "field": "phase", "rule": "not_voting" }],
    "round": { "roundId": "r-42", "phase": "RESOLVED", "roomStateVersion": 108 }
  }
}
```

`round` is the same sibling-of-`details` placement as EPIC 3's `acceptedBallot`.

### 8.1 Check order for every EPIC 4 endpoint

The EPIC 2 §5.1 guard, with the EPIC 4 additions:

1. `INVALID_ROOM_CODE` (path)
2. `INVALID_SESSION` → `NOT_A_PARTICIPANT` (token)
3. `ROOM_CLOSED` → `ROOM_EXPIRED` (EPIC 1 `assertRoomAvailable`; commands repeat it **inside** their transaction)
4. `CONTEXT_NOT_STARTED` (no latest round)
5. `NOT_HOST` (Host-only endpoints; the caller's current room role) · `NOT_IN_CURRENT_ROUND` (criteria copy only)
6. Idempotent replay of a committed outcome (existing result, existing `CANCELLED`, existing new rematch round)
7. Phase and state checks (`ROUND_ALREADY_TERMINAL`, `INVALID_PHASE`, `CONFIRMATION_REQUIRED`, `INSUFFICIENT_ACCEPTED_BALLOTS`, `ABANDON_NOT_ALLOWED`, `NOT_ENOUGH_PARTICIPANTS`, …)
8. Body validation (`VALIDATION_ERROR`)

### 8.2 VE-01…VE-32 → contract (key rows)

| VE            | Condition                                         | Contract / client state                                                                                          |
| ------------- | ------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| VE-01…VE-03   | Force Finish rules and races                      | §5.2: `INSUFFICIENT_ACCEPTED_BALLOTS`, idempotent `200`, one result                                              |
| VE-06         | Late ballot                                       | `409 ROUND_NOT_VOTING` + round snapshot; WF-06 (§7.2)                                                            |
| VE-07, VE-30  | Duplicate request / duplicate event               | One result (`resultId`), one new round, no second animation; `roomStateVersion` filter (§4.3)                    |
| VE-11         | Finalization error                                | Transaction rolls back, round stays `VOTING`, no result (§7.1)                                                   |
| VE-12, VE-29  | Old-round event after rematch                     | Dropped by `roundId` / `roomStateVersion` (§4.3)                                                                 |
| VE-13…VE-16, VE-27 | Rematch start, members, exclusions, exhaustion | §5.6; exhaustion = EPIC 2 `NO_MATCH`                                                                             |
| VE-21, VE-32  | Abandon vs second ballot / wrong phase            | `ABANDON_NOT_ALLOWED`, `INVALID_PHASE`, `ROUND_ALREADY_TERMINAL` (§5.3)                                          |
| VE-22         | Room expires around the cutoff                    | `410 ROOM_EXPIRED` before commit; settled result stands, clients show the room terminal screen (§7.4)           |
| VE-24, VE-25  | Decline / Host transfer with open request         | §5.5; the request stays `PENDING` for the new Host                                                               |
| VE-26         | No previous `SUBMITTED` criteria                  | `409 NO_PREVIOUS_CRITERIA`, record stays `NOT_STARTED`                                                           |
| VE-28         | Score or `drawIndex` in a peer response           | Forbidden (§1, §4.1); BE key-walk test                                                                           |
| VE-31         | Non-Host starts a round                           | `403 NOT_HOST`                                                                                                   |

---

## 9. Changes to EPIC 2 and EPIC 3 contracts (done in the same PRs as the code)

| Contract | Change                                                                                                                                                              | Task   |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| EPIC 2 §3.1 | "Active round" replaced by "latest round" / "blocking active round" (§2.1 of this file); phase table gains `VOTING`…`NO_POSITIVE`                                | E4-T01 (done here) |
| EPIC 2 §6.2 | Start: `RESOLVED` / `NO_POSITIVE` no longer answer `DECK_ALREADY_FINALIZED`; they answer `REMATCH_REQUIRED`; after `CANCELLED` it is the normal Start               | E4-T09 |
| EPIC 2 §6.8 / §6.10 | `DECK_READY` is a handoff: the round is `VOTING` after commit; deck GET and `DECK_ALREADY_FINALIZED` treat `VOTING` like `DECK_READY`                        | E4-T23 |
| EPIC 2 §4, §6.4 | `RoundDto` additions (§2.2); `canCopyPreviousCriteria` on criteria GET                                                                                       | E4-T02, E4-T26 |
| EPIC 3 §4.1…§4.4 | Allowed phase is `VOTING`. GET status / ballot-me also work in `FINALIZING`, `RESOLVED`, `NO_POSITIVE` so a submitted voter can read their roster and ballot after the round ends | E4-T23 |
| EPIC 3 §3, §4.3 | New error `ROUND_NOT_VOTING` replaces `ROUND_NOT_READY` for a round that left `VOTING`; `ROUND_NOT_READY` stays for a round that has not reached `VOTING` yet     | E4-T23 |
| EPIC 3 §1.2 | The pending BA decision on departed voters is **closed** by BR-37: an accepted ballot whose participant left still counts (`participantId = NULL`)                 | E4-T05 |
| EPIC 3 §5.2 | `ROUND_ADVANCED` / `ROUND_CANCELLED` are not used by EPIC 4 (§6)                                                                                                    | E4-T23 |

---

## 10. Decisions

### 10.1 From spec v1.1 (BA)

| Ref        | Decision                                                                                                                                  |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| BR-31, D-19 | One `RoundPhase` enum for EPIC 2–4; `DECK_READY` → `VOTING`; terminal = `RESOLVED`, `NO_POSITIVE`, `CANCELLED`                           |
| BR-10, BR-12, D-06/07 | Force Finish needs ≥ 2 accepted and ≥ 1 pending; the dialog carries a privacy warning (small counted groups can be inferred)    |
| BR-32, UC-08 | Abandon Voting (0–1 accepted, ≥ 1 pending) → `CANCELLED`, back to the Lobby, no result                                                  |
| BR-33      | Strict peer payload; `tiedTopPlaceIds` only for `ROULETTE`; no scores, no `drawIndex`                                                     |
| BR-38      | Roulette shows only tied places in deck order; the winner is revealed after the animation or Skip                                         |
| BR-21, BR-35 | Rematch request is optional; one open request per round; only the current Host accepts, declines or starts directly; survives Host transfer |
| BR-25      | Criteria copy is each member's own opt-in, default off, copied as `DRAFT`                                                                  |
| BR-37      | An accepted ballot of a voter who left still counts                                                                                        |

### 10.2 Technical decisions (Tech Lead)

| #   | Topic                       | Decision                                                                                                                                                                                         |
| --- | --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | Result endpoint shape       | One flat `RoundResultStateDto` with nullable result fields, so the FE can read VOTING, resolved, abandoned and "no result yet" with one call. Extra keys beyond §9.1 are limited to the documented derived fields (§4.1)   |
| 2   | Host controls without roster | `votingProgress` (counts, any member) and `hostActions` (current Host only) are computed on the server, so a Host outside the roster (D-09) needs no EPIC 3 call and a former Host sees nothing |
| 3   | Events carry no data        | Every event is a nudge `{ roundId, roomStateVersion, … ids }`; the REST response is the only source of truth, which keeps the privacy test on one endpoint                                       |
| 4   | Abandon vs `voting:terminated` | New `round:abandoned` event to the whole room (waiting members must leave the result/voting view too); `voting:terminated` is kept for `ELIGIBILITY_LOST` only                               |
| 5   | `confirm` flag              | Force Finish, Abandon and Rematch Start require `{ "confirm": true }`; without it `CONFIRMATION_REQUIRED` (existing code). The dialogs are on the FE (BR-13, FR-40)                              |
| 6   | Idempotency                 | A repeated command that finds its committed outcome answers `200` with that outcome (existing result, `CANCELLED`, existing new round, `DECLINED`), `201` only for the call that created it         |
| 7   | Success codes               | `201` when the call created the result / request / round, `200` for an existing one. FE treats both the same                                                                                      |

### 10.3 Still open (to the BA – they do not block the plan)

1. BR-11 says "≥ 1 accepted ballot" for `NO_POSITIVE`, while the glossary and §3 say ≥ 2. Safe in practice: automatic finalization always has ≥ 3 ballots and Force Finish needs ≥ 2.
2. D-06 and D-07 describe the same decision twice.
3. `FINALIZING` / `TIE_ROULETTE` are "internal". Finalization is one transaction, so clients see a "Resolving" view only if the server ever stores them separately (`round:phase-changed` is reserved for that).
4. `votingProgress` shows counts to waiting members as well. It is status only (the same counts an included voter already sees in the EPIC 3 roster), but confirm with the BA that waiting members may see "n of N voted".

---

## 11. Changelog

| Version | Date       | Change                                                                                                                                                                       |
| ------- | ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0.1     | 2026-11-17 | First draft (E4-T01) for spec v1.1: 10-value `RoundPhase`, latest vs blocking round, strict peer result payload, seven endpoints, six events, error mapping. All ⏳.          |
