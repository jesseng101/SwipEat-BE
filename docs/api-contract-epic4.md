# SwipEat – API Contract (EPIC 4: Consensus Resolution & Fallback)

|              |                                                                                                                                                                                                                          |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Version**  | v0.2.0 – 17 Nov 2026 (Strict Spec §9.1 peer result payload + additive supplementary context state)                                                                                                                       |
| **Owner**    | Võ Quang Huy (Result & Realtime) – tasks E4-T07, E4-T08 (reconciling draft PR #47 by Nguyễn Anh Thy)                                                                                                                     |
| **Scope**    | EPIC 4 – Round phases, consensus result delivery, realtime event adapter, supplementary context state, Rematch, Force Finish, Abandon Voting                                                                             |
| **Based on** | Epic 4 Requirement Specification **v1.1** (BA, 16 Nov 2026; file `SwipEat_Epic_4_Requirement_Specification_v2.docx`) – BR, FR, AC, VE and decision ids (D-xx) refer to it                                                |
| **Extends**  | [`api-contract-epic3.md`](api-contract-epic3.md), [`api-contract-epic2.md`](api-contract-epic2.md) and [`api-contract.md`](api-contract.md) – conventions, Bearer auth, room availability, error shape, socket handshake |

Same rules as the EPIC 1–3 contracts: FE mocks against it, QA writes expected results from it, BE implements it. **A PR that changes a request/response shape, an error code or a socket event must update this file in the same PR and tell the FE.**

Status marks:

- ✅ Built & verified in current PR / branch
- 🚧 Built adapter / foundation, call-site pending dependencies (task id in brackets)
- ⏳ Not built yet (task id in brackets) – shape agreed, mock it

---

## 1. Conventions and privacy rule

Everything in EPIC 1 §1 and EPIC 3 §1 applies unchanged: base URL `/api/v1`, JSON `camelCase`, ISO-8601 UTC timestamps, 10 KB body limit, `Authorization: Bearer <participantToken>`, nullable fields always present as `null`, Socket.IO on the same host.

**Privacy rule (BR-33, BR-36, NFR-02, VE-28) – applies to every response and event in this document:**

> Peer-facing payloads (REST and socket) carry **only** the fields listed in §4.1 and §4.2. They **never** contain: `winningScore`, any per-place score or total, `drawIndex`, `countedParticipantIds` / `countedBallotIds`, the list of who was pending or excluded, or any participant's Like / Pass / Super Like. These stay in the database for restricted internal use (NFR-10).
>
> The only response in EPIC 4 that contains a participant's own choices is EPIC 3 `GET …/voting/ballot/me`. Nothing in this document adds one.

BE has a test that walks every JSON key of the result response and fails on a key outside the allowed list (§4.1, E4-T07, VE-28). The FE zod schema is `strict()` for the same reason.

---

## 2. Round phases (BR-31, §4)

One `RoundPhase` enum spans EPIC 2–4. Room `ACTIVE` / `EXPIRED` / `CLOSED` is an EPIC 1 **room status** and is never a phase.

| Phase          | Set by                                   | Meaning                                                                     | Blocks a new round? | Terminal? |
| -------------- | ---------------------------------------- | --------------------------------------------------------------------------- | ------------------- | --------- |
| `COLLECTING`   | EPIC 2                                   | Criteria are collected                                                      | yes                 | no        |
| `GENERATING`   | EPIC 2                                   | Master Deck generation in progress                                          | yes                 | no        |
| `NO_MATCH`     | EPIC 2                                   | No eligible place; criteria editable                                        | yes                 | no        |
| `DECK_READY`   | EPIC 2                                   | Deck committed. **Handoff only**: the same transaction moves on to `VOTING` | yes                 | no        |
| `VOTING`       | EPIC 4 (E4-T23)                          | Ballots are accepted (EPIC 3 Swipe / Review / Submit)                       | yes                 | no        |
| `FINALIZING`   | EPIC 4 (E4-T05)                          | Cutoff taken, ballots frozen, scoring. Held **inside one transaction**      | yes                 | no        |
| `TIE_ROULETTE` | EPIC 4 (E4-T05)                          | Server draw among tied top places. Held **inside the same transaction**     | yes                 | no        |
| `RESOLVED`     | EPIC 4                                   | One winner committed (`DIRECT_SCORE` or `ROULETTE`). Read-only              | **no**              | **yes**   |
| `NO_POSITIVE`  | EPIC 4                                   | Counted ballots contain no Like. No winner, no roulette. Read-only          | **no**              | **yes**   |
| `CANCELLED`    | EPIC 2 (Cancel), EPIC 4 (Abandon Voting) | Round cancelled; the room is back in the Lobby                              | **no**              | **yes**   |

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
- `FINALIZING` and `TIE_ROULETTE` are written **only inside the finalization transaction** (E4-T05), so a client normally never reads them from the API. If a client does see either, it shows **one "Resolving…" view** and never guesses a winner (FR-31, AC-10.3).
- Only `RESOLVED`, `NO_POSITIVE` and `CANCELLED` are terminal. A terminal round never changes again (invariants §4.2 of the spec).
- Epic 2 **Cancel** stays limited to `COLLECTING` and `NO_MATCH`. A `VOTING` round is ended only by Abandon Voting (§5.3).

### 2.1 "Latest round" vs "blocking active round" (spec §4)

| Term                      | Definition                                                                                                                    | Used for                                                            |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| **Latest round**          | The round with the highest `roundNo` in the room, whatever its phase                                                          | Result screen, Rematch, `GET …/round/result`, `GET …/context/state` |
| **Blocking active round** | The latest round **iff** its phase is one of `COLLECTING, GENERATING, NO_MATCH, DECK_READY, VOTING, FINALIZING, TIE_ROULETTE` | Epic 2 Start: a blocking active round refuses a new Start           |

What a Host's Start means depends on the latest round:

| Latest round              | Host "Start new round"                                                                        | Ref             |
| ------------------------- | --------------------------------------------------------------------------------------------- | --------------- |
| none, or `CANCELLED`      | Normal EPIC 2 Start (`POST …/context/start`), `excludedPlaceIds = []`                         | FR-42, AC-08.10 |
| `RESOLVED`, `NO_POSITIVE` | **Rematch** (§5.6). `POST …/context/start` answers `409 REMATCH_REQUIRED`                     | BR-22, FR-25    |
| any blocking phase        | refused as in EPIC 2 (`CONTEXT_ALREADY_STARTED` / `DECK_ALREADY_FINALIZED` – see EPIC 2 §6.2) | –               |

---

## 3. Domain constants

| Constant                           | Value | Rule                                            |
| ---------------------------------- | ----- | ----------------------------------------------- |
| `MIN_ACCEPTED_FOR_FORCE_FINISH`    | 2     | BR-10, BR-12, D-06/07                           |
| `MAX_ACCEPTED_FOR_ABANDON`         | 1     | BR-32 (0 or 1 accepted ballot)                  |
| `MIN_REMATCH_PARTICIPANTS`         | 3     | BR-22 – same as EPIC 2 `MIN_ROUND_PARTICIPANTS` |
| `LIKE_POINTS` / `SUPER_LIKE_BONUS` | 1 / 1 | BR-04, BR-05 – internal; never in a payload     |

Scoring (BR-04…BR-08, BR-11, BR-38): `score(place) = Likes + Super Likes`, Pass = 0, no negatives, no EPIC 2 rank weight. Candidates have `score > 0`. One unique top candidate → `DIRECT_SCORE`; several → `ROULETTE` over the tied top places in **deck order**; no candidate → `NO_POSITIVE` (`NONE`).

---

## 4. Shared data shapes (TypeScript)

BE: `src/modules/result/result.types.ts`. FE: `src/api/result-schemas.ts` (zod, `strict()`).

```ts
type RoundPhase =
  | 'COLLECTING'
  | 'GENERATING'
  | 'NO_MATCH'
  | 'DECK_READY'
  | 'VOTING'
  | 'FINALIZING'
  | 'TIE_ROULETTE'
  | 'RESOLVED'
  | 'NO_POSITIVE'
  | 'CANCELLED';

type ResolutionTrigger = 'ALL_SUBMITTED' | 'HOST_FORCE_FINISH';
type ResolutionMethod = 'DIRECT_SCORE' | 'ROULETTE' | 'NONE';
type RematchStatus = 'PENDING' | 'DECLINED' | 'ACCEPTED';
```

### 4.1 Strict Result Payload – `GET /api/v1/rooms/:roomCode/round/result` (§5.1)

> **ARCHITECTURAL DECISION (User Override of PR #47):**
> The user explicitly chose the strict Spec §9.1 peer result payload for `GET round/result`.
> Extra presentation cards, voting progress, host action flags, and rematch requests belong in room/context state, NOT in `GET round/result`.
>
> 1. When committed: exactly **12 fields**.
> 2. Before result: state only, exactly **3 fields** (`{ roundId, phase, roomStateVersion }`). No null-filled result fields and no guessed winner.

```ts
/** Pre-result shape (while VOTING, FINALIZING, TIE_ROULETTE, CANCELLED) */
interface RoundPreResultDto {
  roundId: string;
  phase: RoundPhase;
  roomStateVersion: number;
}

/** Committed terminal result shape (Spec §9.1) */
interface RoundCommittedResultDto {
  roundId: string;
  deckId: string;
  roomStateVersion: number;
  resultId: string;
  phase: RoundPhase; // 'RESOLVED' | 'NO_POSITIVE'
  trigger: ResolutionTrigger; // 'ALL_SUBMITTED' | 'HOST_FORCE_FINISH'
  method: ResolutionMethod; // 'DIRECT_SCORE' | 'ROULETTE' | 'NONE'
  includedVoterCount: number;
  acceptedVoterCount: number;
  winnerPlaceId: string | null; // null for NO_POSITIVE
  winnerPlaceSnapshotRef: string | null; // "<deckId>/<placeId>", null for NO_POSITIVE
  tiedTopPlaceIds: string[]; // only for ROULETTE (deck order); [] for DIRECT_SCORE / NO_POSITIVE
}

type RoundResultDto = RoundPreResultDto | RoundCommittedResultDto;
```

**Allowed keys:**

- Committed: `COMMITTED_RESULT_ALLOWED_KEYS` = `['roundId', 'deckId', 'roomStateVersion', 'resultId', 'phase', 'trigger', 'method', 'includedVoterCount', 'acceptedVoterCount', 'winnerPlaceId', 'winnerPlaceSnapshotRef', 'tiedTopPlaceIds']` (exactly 12).
- Pre-result: `PRE_RESULT_ALLOWED_KEYS` = `['roundId', 'phase', 'roomStateVersion']` (exactly 3).

**Must never appear (BR-33, FR-39, VE-28):**
`winningScore`, `scores`, `score`, `totals`, `voteCount`, `drawIndex`, `countedParticipantIds`, `countedBallotIds`, `pendingParticipantIds`, `excludedParticipantIds`, `choices`, `decision`, `superLikePlaceId`, `resultVersion`.

### 4.2 Supplementary Context State – `GET /api/v1/rooms/:roomCode/context/state`

Added as an additive `epic4` object on `ContextStateDto`:

```ts
interface ContextStateDto {
  round: RoundDto | null;
  me: { ... };
  status: ContextStatusDto | null;
  myCriteria: MyCriteriaDto | null;
  deck: MasterDeckDto | null;
  epic4?: Epic4StateDto | null; // NEW ADDITIVE OBJECT
}

interface Epic4StateDto {
  resultPresentation: ResultPresentationDto | null;
  votingProgress: VotingProgressDto | null;
  hostActions: HostActionsDto | null;
  rematchRequest: RematchRequestDto | null;
}

interface ResultPresentationDto {
  winnerPlace: DeckPlaceDto | null; // From DeckPlace snapshot, no scores/votes
  tiedPlaces: DeckPlaceDto[]; // From DeckPlace snapshot in deck rank order, [] unless ROULETTE
}

/**
 * Peer Card Presentation Allowlist (DeckPlaceDto):
 * Only safe immutable presentation fields from DeckPlace snapshot are included:
 * - rank (number): Locked deck rank (1-indexed)
 * - placeId (string): Unique venue identifier
 * - name (string): Venue name
 * - photoUrl (string | null): Primary photo URL
 * - address (string): Formatted physical address
 * - latitude (number): Map coordinate (intentional peer display policy)
 * - longitude (number): Map coordinate (intentional peer display policy)
 * - cuisineTags (Cuisine[]): Categories
 * - priceLevel (PriceLevel | null): Price tier
 * - rating (number | null): Aggregated rating
 * - menuPreview (string[]): Preview items
 * - menuUrl (string | null): External menu URL (intentional peer display policy)
 * - dietarySupportTags (Dietary[]): Dietary accommodations
 * - allergenAccommodationTags (Allergy[]): Allergen accommodations
 * - distanceKm (number): Distance from room reference
 * - metadataSource (string): Data attribution source (intentional peer display policy)
 *
 * Strict Privacy & Anti-Leak Policy:
 * - totalScore, scores, drawIndex, countedBallotIds, individual voter identities,
 *   and voter ballot choices are NEVER included in presentation cards.
 * - Internal ORM columns (id, deckId, createdAt, updatedAt) are strictly excluded.
 */

interface VotingProgressDto {
  includedCount: number;
  acceptedCount: number;
  pendingCount: number;
}

interface HostActionsDto {
  canForceFinish: boolean;
  canAbandon: boolean;
}

interface RematchRequestDto {
  requestId: string;
  roundId: string;
  status: RematchStatus;
  requestedByParticipantId: string | null;
  createdAt: string;
  decidedAt: string | null;
}
```

Rules for supplementary state:

- `resultPresentation`: populated from immutable `DeckPlace` snapshot only when latest round is `RESOLVED` or `NO_POSITIVE`. Never changes even if live `Place` records are edited in DB. `null` before result or after a round is `CANCELLED`.
- If the latest round of the room is `CANCELLED`, `GET /context/state` returns the room in Lobby state (`round: null`, `epic4: null`). It never falls back or resurrects older non-cancelled rounds.
- `votingProgress`: non-null only while phase is `VOTING`.
- `hostActions`: non-null only for the **current** Host while phase is `VOTING` and room is `ACTIVE`. Former Hosts after a transfer receive `null`.
- `rematchRequest`: shows the pending or latest request for the latest round. Contains no requester ballot data. Survives Host transfer.

### 4.3 `roomStateVersion` (BR-29)

`Room.stateVersion` is a monotonic integer incremented inside transactions that mutate round state.

Client synchronization rule (FE):

1. Event for another `roundId` than current store → ignore (VE-29), unless `context:started` switches the round.
2. `event.roomStateVersion <= store.roomStateVersion` → ignore (stale or duplicate, VE-29, VE-30).
3. Otherwise → refetch `GET …/round/result` and `GET …/context/state`.
4. On (re)connect and focus regain, refetch once (FR-10, AC-05.4, AC-10.1).

---

## 5. REST endpoints

| #   | Method & path                                             | Who                       | Allowed phase of latest round   | Status            |
| --- | --------------------------------------------------------- | ------------------------- | ------------------------------- | ----------------- |
| 5.1 | `GET /rooms/:roomCode/round/result`                       | any current room member   | any (reads snapshot)            | ✅ Built (E4-T07) |
| 5.2 | `POST /rooms/:roomCode/round/force-finish`                | current Host              | `VOTING`                        | ⏳ [E4-T10]       |
| 5.3 | `POST /rooms/:roomCode/round/abandon`                     | current Host              | `VOTING`                        | ⏳ [E4-T25]       |
| 5.4 | `POST /rooms/:roomCode/rematch/request`                   | any current room member   | `RESOLVED`, `NO_POSITIVE`       | ⏳ [E4-T11]       |
| 5.5 | `POST /rooms/:roomCode/rematch/request/decline`           | current Host              | `RESOLVED`, `NO_POSITIVE`       | ⏳ [E4-T11]       |
| 5.6 | `POST /rooms/:roomCode/rematch/start`                     | current Host              | `RESOLVED`, `NO_POSITIVE`       | ⏳ [E4-T12]       |
| 5.7 | `POST /rooms/:roomCode/context/criteria/me/copy-previous` | the caller, included only | `COLLECTING` of a rematch round | ⏳ [E4-T26]       |

### 5.1 Current result – `GET /api/v1/rooms/:roomCode/round/result` 🔒 ✅ [E4-T07]

Readable by every current room member (included voters, excluded and waiting members, outside-roster Host).

- **Pre-conditions:** room `ACTIVE` (otherwise `410`); a latest round exists (otherwise `409 CONTEXT_NOT_STARTED`).
- **Snapshot Consistency & Transaction Isolation:**
  - Evaluated inside an interactive transaction with explicit `RepeatableRead` isolation (`Prisma.TransactionIsolationLevel.RepeatableRead`).
  - Re-verifies session validity, participant room membership, and room availability (`ROOM_CLOSED`, `ROOM_EXPIRED`) inside the transaction snapshot boundary.
  - Reads `stateVersion`, latest round (by `roundNo DESC`), and committed result atomically without skew or phantom reads.
  - No write locks (`FOR UPDATE`) are taken; atomic consistency is achieved via MVCC RepeatableRead snapshot.
- **Response `200`:** `RoundResultDto` (§4.1).

#### Example A: Committed result by Roulette (`RESOLVED`):

```json
{
  "roundId": "round-uuid-42",
  "deckId": "deck-uuid-42",
  "roomStateVersion": 108,
  "resultId": "res-uuid-42",
  "phase": "RESOLVED",
  "trigger": "ALL_SUBMITTED",
  "method": "ROULETTE",
  "includedVoterCount": 3,
  "acceptedVoterCount": 3,
  "winnerPlaceId": "place-p1",
  "winnerPlaceSnapshotRef": "deck-uuid-42/place-p1",
  "tiedTopPlaceIds": ["place-p1", "place-p4"]
}
```

#### Example B: Committed No Positive outcome (`NO_POSITIVE`):

```json
{
  "roundId": "round-uuid-42",
  "deckId": "deck-uuid-42",
  "roomStateVersion": 109,
  "resultId": "res-uuid-43",
  "phase": "NO_POSITIVE",
  "trigger": "ALL_SUBMITTED",
  "method": "NONE",
  "includedVoterCount": 3,
  "acceptedVoterCount": 3,
  "winnerPlaceId": null,
  "winnerPlaceSnapshotRef": null,
  "tiedTopPlaceIds": []
}
```

#### Example C: Pre-result state (e.g. while `VOTING` or `CANCELLED`):

```json
{
  "roundId": "round-uuid-42",
  "phase": "VOTING",
  "roomStateVersion": 101
}
```

---

## 6. Socket.IO events (server → client)

| Event               | Payload                                                                                  | Sent when                                                       | FE behaviour                                                                   | Status                                              |
| ------------------- | ---------------------------------------------------------------------------------------- | --------------------------------------------------------------- | ------------------------------------------------------------------------------ | --------------------------------------------------- |
| `round:resolved`    | `{ roundId, roomStateVersion, resultId, phase }` (`phase` = `RESOLVED` \| `NO_POSITIVE`) | A result was committed (`ALL_SUBMITTED` or `HOST_FORCE_FINISH`) | Refetch `GET round/result` and `GET context/state`, navigate to result screen. | 🚧 Adapter built [E4-T08]; call-site blocked on T05 |
| `round:abandoned`   | `{ roundId, roomStateVersion }`                                                          | Abandon committed (`CANCELLED`)                                 | Clear drafts, navigate to Lobby.                                               | ⏳ [E4-T25]                                         |
| `rematch:requested` | `{ roundId, roomStateVersion, requestId, requestedByParticipantId }`                     | Rematch request created                                         | Show Host rematch banner / Guest pending indicator.                            | ⏳ [E4-T11]                                         |
| `rematch:declined`  | `{ roundId, roomStateVersion, requestId, requestedByParticipantId }`                     | Host declined rematch                                           | Requester notified, prior result stays.                                        | ⏳ [E4-T11]                                         |
| `context:started`   | `{ status: ContextStatusDto }`                                                           | New round created                                               | Navigate to criteria collection.                                               | ⏳ [E4-T12]                                         |

---

## 7. Migration notes for FE

1. **`GET round/result` shape:**
   Do not expect flat `winnerPlace`, `votingProgress`, or `hostActions` on `GET /round/result`.
   Read strict 12-field result from `GET /round/result`.
   Read presentation cards (`winnerPlace`, `tiedPlaces`), `votingProgress`, `hostActions`, and `rematchRequest` from `GET /context/state` under `response.epic4`.
2. **Pre-result handling:**
   When calling `GET /round/result` while a round is still in progress, check if `resultId` exists. If only `{ roundId, phase, roomStateVersion }` is returned, the round has not finalized a result yet.
3. **Roulette tied cards:**
   `tiedPlaces` on `context/state.epic4.resultPresentation` are already ordered by Master Deck rank.

---

## 8. Changelog

| Version | Date       | Change                                                                                                                                                                                                                                                |
| ------- | ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0.2.0   | 2026-11-17 | Reconciled with explicit user architectural decisions (E4-T07, E4-T08): strict Spec §9.1 peer result payload on `GET round/result`, supplementary data moved to additive `epic4` object on `GET context/state`. Implemented endpoints marked ✅ / 🚧. |
| 0.1.0   | 2026-11-17 | Draft PR #47 text (Thy).                                                                                                                                                                                                                              |
