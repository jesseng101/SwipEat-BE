# SwipEat – API Contract (EPIC 3: Voting Session & Ballot Persistence)

|              |                                                                                                                                                               |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Version**  | v0.3.0 – 17 Nov 2026                                                                                                                                          |
| **Scope**    | EPIC 3 – Locked Deck Delivery, Voting Entry, Ballot Submission & Status Recovery, Roster Vote Status, Real-time Status / Terminal Events                      |
| **Based on** | Epic 3 Requirement Specification **v1.2** (Final – BA Approved, 03 Nov 2026; file `SwipEat_Epic_3_Requirement_Specification_v2.docx`)                         |
| **Extends**  | [`api-contract-epic2.md`](api-contract-epic2.md) and [`api-contract.md`](api-contract.md) – conventions, Bearer auth, room availability, error response shape |

Same rules as the EPIC 1 & EPIC 2 contracts: FE mocks against it, QA writes expected test cases from it, BE implements it. Any change to a request/response shape, error code, or socket event must update this contract in the same PR.

Legend: ✅ implemented · 🚧 contract only, not implemented yet.

---

## 1. Conventions & Secrecy Rule

- **Base URL**: `/api/v1`
- **Headers**: `Authorization: Bearer <participantToken>`, `Content-Type: application/json`
- **Format**: JSON, `camelCase` keys, ISO-8601 UTC timestamps with millisecond precision (`YYYY-MM-DDTHH:mm:ss.sssZ`).
- **Nullable fields** are always present with value `null` – never omitted.

### 1.1 Secrecy & Privacy Rule (BR-03, BR-12, BR-19, FR-14, NFR-02, Spec §5.3)

> **The server never receives, stores or exposes swipe drafts, swipe progress, interim selections, or vote counts.**
>
> - There is **no** endpoint or socket event for in-progress choices, Undo, Review toggles or interim Super Like. The only request that carries choices is the final `POST /voting/ballot` (§4.3), sent after Confirm Submit (BR-28, D-13).
> - `GET /voting/status`, `roster[]` and `vote:status-changed` only carry **status** (`PENDING` | `SUBMITTED`) per participant.
> - No response other than the caller's own `POST /voting/ballot` / `GET /voting/ballot/me` contains choices or `superLikePlaceId`, and no response contains running totals, swipe counts or the current card.
> - `PENDING` means no accepted ballot is stored for this participant in this round – **not** online/offline (presence stays EPIC 1, BR-30).
> - Server logs never contain choices or `superLikePlaceId`.
> - "Anonymous" means hidden from other participants, not from server authorization: every voting call is authenticated and checked against current-round membership.

### 1.2 Departed Voter & Ballot Persistence (PR #33 / PR #34 Boundary)

- **Database Preservation**: In accordance with PR #33 (`Ballot` schema), if an eligible participant leaves the room or their grace period expires after their ballot is accepted, foreign key constraint `onDelete: SetNull` sets `ballots.participant_id = NULL`. The ballot row, deck reference, and associated `ballot_choices` remain immutably preserved in the database.
- **BA decision (Epic 4 Requirement Specification v1.0 FINAL, 7 Nov 2026)**: a submitted ballot **remains counted** after the voter later disconnects or leaves. Epic 4 tallying must therefore include accepted ballots with `participant_id IS NULL` (orphaned by `SetNull`) for the locked round and deck; it still rejects ballots that are stale, non-current or from excluded participants. Epic 3 needs no code change: the database already preserves these rows.

---

## 2. Shared data shapes (TypeScript)

```ts
type VoteStatus = 'PENDING' | 'SUBMITTED';
type BallotDecision = 'LIKE' | 'PASS';
type PriceLevel = 'BUDGET' | 'MODERATE' | 'PREMIUM'; // same enum as EPIC 2

interface ParticipantVoteStatusDto {
  participantId: string;
  displayName: string;
  isHost: boolean; // current room role (Host transfer follows EPIC 1)
  status: VoteStatus;
}

// Place snapshot from the locked EPIC 2 deck – never re-read from the live dataset (BR-20, D-11)
interface VotingPlaceSnapshotDto {
  placeId: string;
  rank: number; // 1..N, stable order
  name: string;
  photoUrl: string; // may fail to load → FE neutral placeholder (BR-29, FR-37, NFR-08)
  menuPreview: string;
  address: string;
  priceLevel: PriceLevel | null; // null → "Not available" (FR-04, VE-04)
  rating: number | null; // null → "Not available"
  distanceKm: number; // Haversine estimate – FE labels it "estimated" (D-11)
}

interface BallotChoiceDto {
  placeId: string;
  decision: BallotDecision;
}

interface AcceptedBallotDto {
  ballotId: string;
  roundId: string;
  deckId: string;
  deckVersion: number;
  choices: BallotChoiceDto[]; // sorted by deck rank ASC
  superLikePlaceId: string | null;
  acceptedAt: string;
}
```

---

## 3. Error Codes

Same shape and rules as EPIC 1 §5 – clients switch on `code`, never on `message`:

```json
{
  "error": {
    "code": "ERROR_CODE",
    "message": "User-safe description",
    "details": [{ "field": "choices", "rule": "INCOMPLETE" }]
  }
}
```

New codes for EPIC 3:

| HTTP    | Code                         | Meaning / Trigger                                                                                                                                 | Spec Ref                            |
| ------- | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| **403** | `NOT_ROUND_PARTICIPANT`      | Caller is a room member but a late joiner or excluded from the current round. No deck data leaked                                                 | BR-02, FR-02, VE-01, AC-01.2        |
| **409** | `ROUND_NOT_READY`            | The active round is not in the voting phase (e.g. still collecting criteria / generating; pre-voting)                                             | BR-01, FR-01                        |
| **409** | `ROUND_NOT_VOTING`           | New ballot submitted after round left `VOTING` (e.g. `FINALIZING`, `TIE_ROULETTE`, `RESOLVED`, `NO_POSITIVE`, `CANCELLED`). Includes snapshot     | AB#120, E4-T23                      |
| **409** | `DECK_INVALID`               | Locked deck is missing, empty (0 places), > 20 places, size mismatch or has duplicate place IDs – upstream EPIC 2 error, no vote recorded         | FR-31, VE-03, VE-23, AC-01.3        |
| **409** | `DECK_MISMATCH`              | Submitted `roundId` / `deckId` / `deckVersion` is not the active locked deck of the current round (e.g. stale tab from a previous round)          | BR-13, FR-28, VE-11                 |
| **409** | `ALREADY_SUBMITTED_CONFLICT` | Participant already has an accepted ballot for this round and the new request has **different** normalized choices or Super Like. Not overwritten | BR-16, FR-25, FR-40, VE-17, AC-08.7 |
| **422** | `INVALID_BALLOT`             | Payload is well-formed but not a valid complete ballot – see `details[].rule` (§4.3.3). Whole payload rejected, nothing stored                    | BR-15, BR-22, BR-23, VE-11, VE-24   |

Reused from EPIC 1 / EPIC 2: `VALIDATION_ERROR` (400 – malformed body), `INVALID_ROOM_CODE` (400), `INVALID_SESSION` (401), `NOT_A_PARTICIPANT` (403), `CONTEXT_NOT_STARTED` (409 – no active round), `ROOM_CLOSED` / `ROOM_EXPIRED` (410 – BR-18, FR-02, FR-29, VE-02, AC-09.2), `INTERNAL_ERROR` (500).

Successful outcomes (not errors) of `POST /voting/ballot`: `201 ACCEPTED`, `200 ALREADY_ACCEPTED` (§4.3.2).

### 3.1 Check order for every EPIC 3 endpoint

One shared guard (`requireVotingParticipant`, T04 / E4-T23) – the same order everywhere so QA can predict the code:

1. `INVALID_ROOM_CODE` (path)
2. `INVALID_SESSION` → `NOT_A_PARTICIPANT` (token)
3. `ROOM_CLOSED` → `ROOM_EXPIRED` (EPIC 1 `assertRoomAvailable`)
4. `CONTEXT_NOT_STARTED` (no round) → `ROUND_NOT_READY` (pre-voting phase like `COLLECTING` / `NO_MATCH`)
5. `NOT_ROUND_PARTICIPANT` (no `round_participants` row, or `excluded = true`)
6. `DECK_INVALID` (deck integrity, FR-31)
7. Endpoint-specific checks (§4.3.3 for the ballot; post-voting ballot submission checks `ROUND_NOT_VOTING` with snapshot)

### 3.2 VE-01…VE-26 → contract

| VE    | Condition                                                   | Contract / client state                                                                                                                                                |
| ----- | ----------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| VE-01 | Late joiner / excluded requests deck or vote                | `403 NOT_ROUND_PARTICIPANT` on every voting endpoint; `deck:ready` never sent to them (EPIC 2). FE stays in Lobby                                                      |
| VE-02 | Room expires/closes or eligibility revoked mid-voting       | `410 ROOM_CLOSED` / `ROOM_EXPIRED` or `403 NOT_ROUND_PARTICIPANT`; events `room:closed` / `room:expired` / `voting:terminated` (§5.2). FE: terminal state, clear draft |
| VE-03 | Deck missing / empty / > 20                                 | `409 DECK_INVALID`. FE: upstream deck error, no Swipe                                                                                                                  |
| VE-04 | Missing optional `rating` / `priceLevel`                    | Field is `null`; FE shows "Not available"                                                                                                                              |
| VE-05 | Double click / double swipe                                 | FE only (single-consume per card, FR-08). No API call                                                                                                                  |
| VE-06 | Undo on first card / no eligible card / after submit        | FE only. After submit `myStatus = SUBMITTED` → Undo disabled                                                                                                           |
| VE-07 | Refresh with matching local draft                           | FE only; draft key from §4.1 (`participantId`, `roundId`, `deckId`, `deckVersion`) – see §6                                                                            |
| VE-08 | Draft absent / mismatched participant, round, deck, schema  | FE only; delete draft, start clean (§6)                                                                                                                                |
| VE-09 | Browser blocks local storage                                | FE only; warning banner, nothing uploaded                                                                                                                              |
| VE-10 | Super Like on Passed / unknown item                         | FE clears on toggle; server `422 INVALID_BALLOT` rule `INVALID_SUPER_LIKE`                                                                                             |
| VE-11 | Ballot omits / duplicates / adds place IDs                  | `422 INVALID_BALLOT` rule `INCOMPLETE` / `DUPLICATE_PLACE` / `EXTRA_PLACE`; wrong deck → `409 DECK_MISMATCH`                                                           |
| VE-12 | Equivalent ballot resubmitted                               | `200 ALREADY_ACCEPTED`, same `ballotId`, no new row                                                                                                                    |
| VE-13 | No response within 10 s / temporary failure                 | FE: keep draft, show Check Status / Retry; Check Status = §4.4                                                                                                         |
| VE-14 | Submitted participant tries to edit                         | `myStatus = SUBMITTED` → FE locked; any different ballot → `409 ALREADY_SUBMITTED_CONFLICT`                                                                            |
| VE-15 | Host force-finish / group result                            | EPIC 4. Round leaves `DECK_READY` → `voting:terminated` `ROUND_ADVANCED` (§5.2)                                                                                        |
| VE-16 | Two tabs                                                    | FE only (single editor per browser profile, FR-30). Server state authoritative: `vote:status-changed` + §4.4 lock all tabs                                             |
| VE-17 | Different ballot after acceptance                           | `409 ALREADY_SUBMITTED_CONFLICT` with the accepted ballot in `details` (§4.3.2). FE shows locked, no Retry                                                             |
| VE-18 | Status event / reconnect while another member submits       | `vote:status-changed` (full roster) + `GET /voting/status` on reconnect                                                                                                |
| VE-19 | Confirm modal cancelled                                     | FE only – no request                                                                                                                                                   |
| VE-20 | Last card evaluated                                         | FE only – go to Review                                                                                                                                                 |
| VE-21 | Photo fails / > 3 s                                         | FE only – placeholder                                                                                                                                                  |
| VE-22 | Eligibility lost after accepted vote / room end / new round | `voting:terminated`, `room:closed` / `room:expired`; FE clears draft and Undo                                                                                          |
| VE-23 | No active deck / duplicates / > 20                          | `409 DECK_INVALID`                                                                                                                                                     |
| VE-24 | Invalid Super Like or incomplete / extra / duplicate        | `422 INVALID_BALLOT` – never infer PASS, never partial accept                                                                                                          |
| VE-25 | Host disconnects                                            | EPIC 1 Host transfer; `isHost` in the next roster reflects the new Host. No EPIC 3 timer                                                                               |
| VE-26 | Ballot stored, response lost                                | `GET /voting/ballot/me` → `SUBMITTED` + ballot; or retry → `200 ALREADY_ACCEPTED`                                                                                      |

---

## 4. Endpoints

| #   | Method & path                           | Allowed phases                                                       | Status |
| --- | --------------------------------------- | -------------------------------------------------------------------- | ------ |
| 4.1 | `GET /rooms/:roomCode/voting`           | `VOTING` (+ `FINALIZING`, `TIE_ROULETTE`, `RESOLVED`, `NO_POSITIVE`) | ✅     |
| 4.2 | `GET /rooms/:roomCode/voting/status`    | `VOTING`, `FINALIZING`, `TIE_ROULETTE`, `RESOLVED`, `NO_POSITIVE`    | ✅     |
| 4.3 | `POST /rooms/:roomCode/voting/ballot`   | `VOTING` only (new ballots); equivalent retry accepted across phases | ✅     |
| 4.4 | `GET /rooms/:roomCode/voting/ballot/me` | `VOTING`, `FINALIZING`, `TIE_ROULETTE`, `RESOLVED`, `NO_POSITIVE`    | ✅     |

**Lifecycle note (E4-T23 / AB#120)**: Generating and saving a deck transitions the round to `VOTING` atomically while emitting `deck:ready`. `DECK_READY` is never externally persisted as the final voting phase. Status and ballot recovery endpoints (§4.1, §4.2, §4.4) remain readable across post-voting phases (`FINALIZING`, `TIE_ROULETTE`, `RESOLVED`, `NO_POSITIVE`) so participants can refresh or recover their submitted state during results and tiebreaks without errors. If the latest round was `CANCELLED`, GET endpoints reject with `409 ROUND_NOT_VOTING`. `POST /rooms/:roomCode/voting/ballot` accepts **new** ballots only during `VOTING`; late new ballots return `409 ROUND_NOT_VOTING` with an authoritative snapshot `{ roundId, phase, roomStateVersion }`. Equivalent resubmissions of already accepted ballots continue to return `200 ALREADY_ACCEPTED` even if the round phase has advanced.

### 4.1. GET `/rooms/:roomCode/voting` – Voting Entry (T04, FR-01…FR-05, FR-31, FR-32)

Loads the locked Master Deck, the caller's status and the roster. Called on entering Swipe (after `deck:ready`), on refresh and on reconnect.

- **Auth**: `Bearer <participantToken>`
- **Pre-conditions**: room `ACTIVE`; active round `DECK_READY`; caller in `round_participants` with `excluded = false`; deck passes integrity check.

#### Response `200 OK`

```json
{
  "roundId": "5e1d7c3a-0b2f-4c8e-9d61-0123456789ab",
  "deckId": "c4b8e219-5d31-4e78-9e12-321456789abc",
  "deckVersion": 1,
  "me": {
    "participantId": "9a4c3f21-2345-6789-abcd-ef0123456789"
  },
  "places": [
    {
      "placeId": "seed-hcmut1-001",
      "rank": 1,
      "name": "Phở Hòa Pasteur",
      "photoUrl": "/places/placeholder-vietnamese.jpg",
      "menuPreview": "Phở tái, nạm, gầu",
      "address": "260C Pasteur, P. Võ Thị Sáu, Q.3",
      "priceLevel": "BUDGET",
      "rating": 4.5,
      "distanceKm": 1.2
    },
    {
      "placeId": "seed-hcmut1-002",
      "rank": 2,
      "name": "Cơm Tấm Ba Ghiền",
      "photoUrl": "/places/placeholder-rice.jpg",
      "menuPreview": "Cơm tấm sườn bì chả",
      "address": "84 Đặng Văn Ngữ, P.10, Phú Nhuận",
      "priceLevel": null,
      "rating": null,
      "distanceKm": 3.4
    }
  ],
  "myStatus": "PENDING",
  "roster": [
    {
      "participantId": "8f3b2e10-1234-4567-89ab-cdef01234567",
      "displayName": "An",
      "isHost": true,
      "status": "PENDING"
    },
    {
      "participantId": "9a4c3f21-2345-6789-abcd-ef0123456789",
      "displayName": "Bình",
      "isHost": false,
      "status": "PENDING"
    }
  ]
}
```

Field specifications:

- `roundId`, `deckId`, `deckVersion`, `me.participantId`: identify the local draft scope (BR-13, FR-12, FR-13). FE sends `roundId` / `deckId` / `deckVersion` back in §4.3. Implemented in `VotingEntryDto`.
- `places`: sorted strictly by `rank` ASC (1…N, 1 ≤ N ≤ 20). Every eligible client receives exactly the same IDs, order and snapshot fields (NFR-05).
- `myStatus`: `SUBMITTED` → FE shows Submitted / Locked, clears any local draft and never restores editing (AC-05.6, UC-05 A2). Also provides lost-response / retry status recovery (FR-26, VE-26): if a submission timed out or response was lost, calling this endpoint recovers whether the ballot was accepted (`SUBMITTED`) or should be retried (`PENDING`).
- `roster`: current-round, non-excluded participants only; Host first, then `joinedAt` ASC. Status only (BR-19).

Errors: §3.1 steps 1–6.

---

### 4.2. GET `/rooms/:roomCode/voting/status` – Voting Roster Status (T06, FR-27, FR-32, FR-33, VE-18)

Returns the authoritative roster status. Used by the Vote Status panel (WF-06) on Swipe, Review and Waiting, and to reconcile after reconnect or a missed event.

- **Auth**: `Bearer <participantToken>`
- **Pre-conditions**: same as §4.1 (deck integrity not re-checked).

#### Response `200 OK`

```json
{
  "roundId": "5e1d7c3a-0b2f-4c8e-9d61-0123456789ab",
  "roster": [
    {
      "participantId": "8f3b2e10-1234-4567-89ab-cdef01234567",
      "displayName": "An",
      "isHost": true,
      "status": "SUBMITTED"
    },
    {
      "participantId": "9a4c3f21-2345-6789-abcd-ef0123456789",
      "displayName": "Bình",
      "isHost": false,
      "status": "PENDING"
    }
  ],
  "updatedAt": "2026-11-10T14:30:00.000Z"
}
```

Both `GET /voting/status` and `vote:status-changed` (§5.1) return `{ roundId, roster, updatedAt }` from the same consistent database snapshot (executed under `RepeatableRead` transaction isolation). Never timestamped at emit time.

#### Revision & Safe Reconciliation Protocol (T06)

- **Data-derived timestamp**: `updatedAt` is derived directly from the database snapshot: `max(ballots.acceptedAt)` when accepted ballots exist for the round; defaults to `round.startedAt` for the initial roster (deterministic initial/null state).
- **Known limitations (honest analysis – not claiming total race elimination)**:
  `max(ballots.acceptedAt)` is a wall-clock / DB timestamp and is **not** a strictly increasing monotonic version counter:
  1. _Equal timestamps_: Multiple submissions committing within the same millisecond timestamp tick share identical `updatedAt`.
  2. _Reverse commit ordering_: If transaction A (earlier `acceptedAt`) commits after transaction B (later `acceptedAt`), `max(acceptedAt)` does not increase upon A's commit, even though the roster transitioned.
  3. _Departures & exclusions_: Mid-round participant departure/exclusion without a new ballot does not change `max(acceptedAt)`.
- **Safe client-side reconciliation protocol (implemented in the FE, not in the BE)**:
  Clients MUST NOT blindly use a naive `>=` timestamp comparison to overwrite local state, as a delayed stale payload with an equal timestamp would overwrite a newer roster. Instead, FE applies the following protocol:
  1. If `incoming.roundId !== current.roundId`, discard.
  2. If `current == null`, accept `incoming`.
  3. If `incoming.updatedAt < current.updatedAt`, discard as stale.
  4. If `incoming.updatedAt >= current.updatedAt`, merge rosters with **monotonic absorbing `SUBMITTED` status**: once a participant is `SUBMITTED` in local state, they remain `SUBMITTED`. A delayed or equal-timestamp payload carrying `PENDING` can never revert an accepted vote.
- **Proposed coordinated write-path revision**: A strictly monotonic integer counter (`rounds.voting_revision INT DEFAULT 0`) atomically incremented on ballot commit (`SET voting_revision = voting_revision + 1`) provides total ordering across all mutations. Since schema changes are outside Epic 3 voting entry scope, this is proposed for cross-worker coordination in T05.
- **Secrecy**: Only public participant identity (`participantId`, `displayName`, `isHost`) and status (`PENDING` | `SUBMITTED`) are returned. Strictly no choices, swipe progress, interim Super Like or score totals are ever exposed or used as a revision workaround.

---

### 4.3. POST `/rooms/:roomCode/voting/ballot` – Submit Ballot (✅ T05; UC-04, US-08, FR-21…FR-25, FR-28)

> **Notice**: Implemented in **T05** (`src/modules/voting/ballot.submit.ts`). `ALREADY_SUBMITTED_CONFLICT` returns `acceptedBallot` as a sibling of `details` inside `error`. The BA tally policy for departed voters (TD-5) is still pending.

Submits the complete, immutable ballot. FE calls it **only** from Confirm Submit in the mandatory dialog (BR-28, FR-22, D-13); opening the dialog or Cancel sends nothing.

- **Auth**: `Bearer <participantToken>`
- **Pre-conditions**: same as §4.1.

#### 4.3.1 Request body

```json
{
  "roundId": "5e1d7c3a-0b2f-4c8e-9d61-0123456789ab",
  "deckId": "c4b8e219-5d31-4e78-9e12-321456789abc",
  "deckVersion": 1,
  "choices": [
    { "placeId": "seed-hcmut1-001", "decision": "LIKE" },
    { "placeId": "seed-hcmut1-002", "decision": "PASS" }
  ],
  "superLikePlaceId": "seed-hcmut1-001",
  "submissionIdentity": "b6f0a6a2-6a0e-4f43-8a51-3f2f9c1d7e10"
}
```

| Field                | Type                  | Required | Rule                                                                                                                                  |
| -------------------- | --------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `roundId`            | string (uuid)         | Yes      | Must be the active round (§5.2 `roomId / roundId`). Never a former round                                                              |
| `deckId`             | string (uuid)         | Yes      | Must be the active locked deck                                                                                                        |
| `deckVersion`        | integer ≥ 1           | Yes      | Must equal the locked deck version                                                                                                    |
| `choices`            | array, 1…20 items     | Yes      | Exactly one `{placeId, decision}` per deck place; `decision ∈ {LIKE, PASS}`. Order is irrelevant                                      |
| `superLikePlaceId`   | string \| null        | Yes      | `null` (no Super Like – valid) or one non-blank `placeId` whose decision is `LIKE`; `""` / blank is `400 invalid_type` (BR-10, BR-23) |
| `submissionIdentity` | string (≤ 64) \| null | No       | Optional client correlation token (UUID per Confirm click). Logged/stored for tracing only – **never** used for equivalence (D-06)    |

`participantId` is **not** in the body: the server takes it from the Bearer token, so a client cannot vote for someone else (§5.2 `participantId`).

An **all-Pass ballot with `superLikePlaceId: null` is valid** (BR-31, AC-08.4, D-04) and is accepted as is – the server never manufactures a Like or Super Like.

#### 4.3.2 Responses

**`201 Created`** – first accepted ballot for `(roundId, participantId)`:

```json
{
  "outcome": "ACCEPTED",
  "myStatus": "SUBMITTED",
  "ballot": {
    "ballotId": "0d9f6a51-7b3e-4f2a-9c84-6a1b2c3d4e5f",
    "roundId": "5e1d7c3a-0b2f-4c8e-9d61-0123456789ab",
    "deckId": "c4b8e219-5d31-4e78-9e12-321456789abc",
    "deckVersion": 1,
    "choices": [
      { "placeId": "seed-hcmut1-001", "decision": "LIKE" },
      { "placeId": "seed-hcmut1-002", "decision": "PASS" }
    ],
    "superLikePlaceId": "seed-hcmut1-001",
    "acceptedAt": "2026-11-10T14:30:00.000Z"
  }
}
```

**`200 OK`** – an equivalent ballot was already accepted (retry, lost response, second tab, different `submissionIdentity` or choice order). Same body with `"outcome": "ALREADY_ACCEPTED"`; `ballotId` and `acceptedAt` are those of the original ballot; no new row, no new `vote:status-changed` (FR-25, AC-08.3, AC-08.8, VE-12, VE-26).

**`409 ALREADY_SUBMITTED_CONFLICT`** – an accepted ballot exists and differs. The original is kept; the response carries it so FE can show the locked accepted state instead of a Retry (FR-40, AC-08.7, VE-17):

```json
{
  "error": {
    "code": "ALREADY_SUBMITTED_CONFLICT",
    "message": "Your vote for this round was already submitted and cannot be changed.",
    "details": [{ "field": "ballot", "rule": "ALREADY_ACCEPTED" }],
    "acceptedBallot": {
      "ballotId": "0d9f6a51-7b3e-4f2a-9c84-6a1b2c3d4e5f",
      "roundId": "5e1d7c3a-0b2f-4c8e-9d61-0123456789ab",
      "deckId": "c4b8e219-5d31-4e78-9e12-321456789abc",
      "deckVersion": 1,
      "choices": [
        { "placeId": "seed-hcmut1-001", "decision": "LIKE" },
        { "placeId": "seed-hcmut1-002", "decision": "PASS" }
      ],
      "superLikePlaceId": "seed-hcmut1-001",
      "acceptedAt": "2026-11-10T14:30:00.000Z"
    }
  }
}
```

`acceptedBallot` is the caller's own ballot – it is never returned to anyone else.

**`409 ROUND_NOT_VOTING`** – a new ballot is submitted after the round has left `VOTING` (e.g. `FINALIZING`, `TIE_ROULETTE`, `RESOLVED`, `NO_POSITIVE`, or `CANCELLED`). Includes an authoritative snapshot of the round:

```json
{
  "error": {
    "code": "ROUND_NOT_VOTING",
    "message": "Round is no longer accepting votes.",
    "round": {
      "roundId": "5e1d7c3a-0b2f-4c8e-9d61-0123456789ab",
      "phase": "FINALIZING",
      "roomStateVersion": 3
    }
  }
}
```

#### 4.3.3 Validation order and `details[].rule`

After the guard (§3.1 steps 1–6), executed inside a room → round row-locking transaction:

1. **Shape** → `400 VALIDATION_ERROR` (`details[].rule`: `required`, `invalid_type`, `unsupported_value` for a `decision` other than `LIKE`/`PASS`, `unknown_field`, `too_many` for > 20 choices).
2. **Deck identity** → `409 DECK_MISMATCH` when `roundId` / `deckId` / `deckVersion` ≠ active locked deck (`details[].field` = the mismatching field).
3. **Existing accepted ballot** for `(roundId, participantId)` – checked before content rules so a locked participant always sees the locked outcome (FR-40):
   - normalized hash equal → `200 ALREADY_ACCEPTED` (returns `200` even if round phase has progressed beyond `VOTING`)
   - otherwise, if round phase ≠ `VOTING` → `409 ROUND_NOT_VOTING` with `error.round { roundId, phase, roomStateVersion }`
   - otherwise (phase is `VOTING` with different ballot) → `409 ALREADY_SUBMITTED_CONFLICT`
4. **Phase check**: if round phase ≠ `VOTING` → `409 ROUND_NOT_VOTING` with `error.round { roundId, phase, roomStateVersion }`.
5. **Content** → `422 INVALID_BALLOT`, one `details[]` entry per problem, `field` = `choices` or `superLikePlaceId`:

   | `rule`               | When                                                         | Ref            |
   | -------------------- | ------------------------------------------------------------ | -------------- |
   | `INCOMPLETE`         | A deck place has no choice (never treated as PASS)           | BR-22, AC-08.2 |
   | `DUPLICATE_PLACE`    | The same `placeId` appears more than once                    | BR-15, VE-11   |
   | `EXTRA_PLACE`        | A `placeId` is not in the locked deck                        | BR-15, VE-11   |
   | `INVALID_SUPER_LIKE` | `superLikePlaceId` not in the deck or its decision is `PASS` | BR-23, AC-08.9 |

   Optional `details[].placeIds: string[]` lists the offending IDs (debugging / QA). Nothing is stored – no partial acceptance (VE-24).

6. **Insert** Ballot + choices in one transaction → `201 ACCEPTED`. Race (P2002 on `@@unique([roundId, participantId])`): re-read and resolve as step 3.

#### 4.3.4 Normalization & equivalence (BR-16, D-06, Spec §5.2)

- Uniqueness key: `(roundId, participantId)`.
- Canonical form: `deckId | deckVersion | (superLikePlaceId ?? "NONE") | choices sorted by placeId ASC as "placeId:decision" joined by ","` → SHA-256 = `normalizedHash` (`normalizeBallotHash`, ✅ `ballot.hash.ts`).
- Ignored: array order, `submissionIdentity`, timestamps, token.
- Equal hash ⇒ equivalent ⇒ `200 ALREADY_ACCEPTED`. Different hash ⇒ `409 ALREADY_SUBMITTED_CONFLICT`. An accepted ballot is never updated or replaced (BR-14).

After a `201` commit only: emit `vote:status-changed` (§5.1).

#### 4.3.5 T05 Implementation Checklist

Implemented in T05 for `POST /rooms/:roomCode/voting/ballot`:

- [x] **Transaction commit order**: Invoke `vote:status-changed` event ONLY after the ballot transaction successfully commits to the database (never inside an uncommitted transaction, and never on `200 ALREADY_ACCEPTED` or `409 ALREADY_SUBMITTED_CONFLICT`).
- [x] **Super Like consistency**: Require that `superLikePlaceId` (when present) is a `LIKE` choice on the same submitted ballot (BR-10, BR-23, AC-08.9). Reject invalid Super Like with `422 INVALID_BALLOT` rule `INVALID_SUPER_LIKE`.
- [x] **Deck consistency**: Validate that submitted `roundId`, `deckId`, and `deckVersion` match the active locked deck (`409 DECK_MISMATCH`), and all `choices` match the exact places in the locked deck (`422 INVALID_BALLOT` rules `INCOMPLETE`, `DUPLICATE_PLACE`, `EXTRA_PLACE`).
- [x] **Required deck.version source**: Require that `deckVersion` originates directly from `deck.version` of the active locked deck (never hard-coded).
- [x] **Idempotent / locked response shapes**: Return explicit shapes: `201 Created` on first acceptance, `200 OK` with `outcome: "ALREADY_ACCEPTED"` on equivalent retry, and `409 ALREADY_SUBMITTED_CONFLICT` with caller's `acceptedBallot` if already submitted with different choices.
- [x] **Lost-response recovery**: Document and support retry recovery (FR-26, VE-26) via `myStatus` in `GET /rooms/:roomCode/voting` (§4.1) and `GET /rooms/:roomCode/voting/ballot/me` (§4.4).
- [x] **Scope boundary**: Do not implement any unrelated POST endpoints, do not implement T05 ahead of dispatch, and do not claim BA tally policy decided.

---

### 4.4. GET `/rooms/:roomCode/voting/ballot/me` – My Submission Status (T05, FR-26, VE-13, VE-26, AC-09.3)

Authoritative answer for **Check Status** after a timeout, before a resend (FR-26), on refresh and in other tabs (FR-39).

- **Auth**: `Bearer <participantToken>`
- **Pre-conditions**: same as §4.2.

#### Response `200 OK`

Not submitted:

```json
{ "roundId": "5e1d7c3a-0b2f-4c8e-9d61-0123456789ab", "myStatus": "PENDING", "ballot": null }
```

Submitted:

```json
{
  "roundId": "5e1d7c3a-0b2f-4c8e-9d61-0123456789ab",
  "myStatus": "SUBMITTED",
  "ballot": {
    "ballotId": "0d9f6a51-7b3e-4f2a-9c84-6a1b2c3d4e5f",
    "roundId": "5e1d7c3a-0b2f-4c8e-9d61-0123456789ab",
    "deckId": "c4b8e219-5d31-4e78-9e12-321456789abc",
    "deckVersion": 1,
    "choices": [
      { "placeId": "seed-hcmut1-001", "decision": "LIKE" },
      { "placeId": "seed-hcmut1-002", "decision": "PASS" }
    ],
    "superLikePlaceId": "seed-hcmut1-001",
    "acceptedAt": "2026-11-10T14:30:00.000Z"
  }
}
```

FE rule: `SUBMITTED` → lock, clear draft, show Submitted / Waiting. `PENDING` → keep draft and allow Retry (the retry is safe: §4.3.2 `200` if it was accepted meanwhile).

---

## 5. Socket.IO Real-time Events

Handshake and rooms unchanged (EPIC 1 §7, EPIC 2 §8: every socket is in `room:<roomId>` and `participant:<participantId>`). EPIC 3 adds no client → server event – swipes never go over the socket (FR-14).

### 5.1. Server → Client: `vote:status-changed` ✅ (T06, FR-27, FR-33, NFR-09)

Sent immediately **after** an accepted ballot transaction commits (`201` only – not for `200 ALREADY_ACCEPTED` or rejections).

- **Target**: `participant:<id>` of each non-excluded participant of the current round.
  > Not sent to `room:<roomId>`, so late joiners and excluded members never receive round status (BR-02, BR-19).
- **Payload**:

```json
{
  "roundId": "5e1d7c3a-0b2f-4c8e-9d61-0123456789ab",
  "roster": [
    {
      "participantId": "8f3b2e10-1234-4567-89ab-cdef01234567",
      "displayName": "An",
      "isHost": true,
      "status": "SUBMITTED"
    },
    {
      "participantId": "9a4c3f21-2345-6789-abcd-ef0123456789",
      "displayName": "Bình",
      "isHost": false,
      "status": "PENDING"
    }
  ],
  "updatedAt": "2026-11-10T14:30:00.000Z"
}
```

- `roundId`, `roster`, and data-derived `updatedAt` are implemented in `VoteStatusChangedPayload` and match the §4.2 response shape exactly.
- Broadcast uses a single `io.to([...rooms]).emit(...)` targeting `participant:<id>` for non-excluded members only.
- FE MUST ignore a payload whose `roundId` ≠ its current round, or whose `updatedAt` is older than the latest one applied (out-of-order events).
- If the caller's own entry becomes `SUBMITTED` (accepted from another tab), FE locks and clears the draft (FR-39, AC-05.8).
- Missed events are recovered with §4.2 on reconnect.

### 5.2. Server → Client: `voting:terminated` ✅ (T07, BR-18, FR-34, AC-01.4, VE-02, VE-22)

Tells a participant that they can no longer vote in this round, for reasons that are not room close/expiry.

- **Target**: `participant:<id>` of each affected participant.
- **Payload**:

```json
{
  "roundId": "5e1d7c3a-0b2f-4c8e-9d61-0123456789ab",
  "reason": "ELIGIBILITY_LOST"
}
```

| `reason`           | When                                                                            | FE behaviour                                                                             |
| ------------------ | ------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `ELIGIBILITY_LOST` | The participant timed out (EPIC 1) or was otherwise removed from the round      | Stop editing, clear draft, non-editable "no longer in this round" view                   |
| `ROUND_CANCELLED`  | The round was cancelled                                                         | Clear draft, go to Lobby                                                                 |
| `ROUND_ADVANCED`   | The round left `DECK_READY` for an EPIC 4 phase (e.g. Host Force Finish, VE-15) | Clear draft; unsent ballot is not submitted; follow EPIC 4 state (accepted ballots stay) |

Accepted ballots are never deleted by this event (BR-18).

**Implemented triggers (v0.2.4)**: `ELIGIBILITY_LOST` is emitted when a participant times out while the round is `DECK_READY` (EPIC 1 participant-change hook; the participant's row is already gone, so the event goes to `participant:<id>` for their other tabs). A **voluntary leave** (`DELETE /participants/me`) does not deliver `voting:terminated`: the route disconnects every socket of the leaver and emits `session:ended` (`reason: "LEFT"`) first, so all of the leaver's tabs receive `session:ended` instead (the FE treats it as the end of the session, see `watchVoting` `onSessionEnded`). The hook still runs for `PARTICIPANT_LEFT` but finds no live socket to notify. `ROUND_CANCELLED` and `ROUND_ADVANCED` have an emitter (`emitVotingTerminatedToRound`, every non-excluded member) but no caller yet: a `DECK_READY` round cannot be cancelled (criteria are locked, `CRITERIA_LOCKED`) and the EPIC 4 phases are not agreed. The transition that finishes the round must call it.

**Write guard (BR-18, FR-34)**: `POST …/voting/ballot` re-checks, inside the insert transaction and under the room row lock (`SELECT … FOR UPDATE`, the lock Leave / Close / Join take), that the room is not `CLOSED`/expired (`410`), the round is still `DECK_READY` (`409 ROUND_NOT_READY`), the participant still exists (`401 INVALID_SESSION`) and is a non-excluded round member (`403 NOT_ROUND_PARTICIPANT`). A leave or close that commits first is therefore never followed by an accepted ballot.

### 5.3. Reused events

| Event                                     | Source | EPIC 3 behaviour                                                                            |
| ----------------------------------------- | ------ | ------------------------------------------------------------------------------------------- |
| `deck:ready`                              | EPIC 2 | Included participants auto-enter Swipe and call §4.1 – no Host action (FR-01)               |
| `room:closed` / `room:expired`            | EPIC 1 | Terminal screen; clear local draft; any voting call now returns `410` (BR-18, BR-24, VE-02) |
| `context:status-changed` (`HOST_CHANGED`) | EPIC 2 | Re-fetch §4.2 so `isHost` is current; voting continues (VE-25, AC-09.6)                     |

---

## 6. Local draft (FE only – documented for QA, T10)

Not an API. Stored in `localStorage` under `swipeat:vote-draft:<participantId>:<roundId>`; never sent to the server (FR-14, NFR-10).

```ts
interface LocalVoteDraft {
  schemaVersion: 1;
  participantId: string;
  roomCode: string;
  roundId: string;
  deckId: string;
  deckVersion: number;
  choices: Record<string, BallotDecision>; // placeId → decision
  cursor: number; // index of the current card, 0..N
  lastAction: { placeId: string; undoable: boolean } | null; // single-step Undo (BR-27, FR-36)
  phase: 'SWIPE' | 'REVIEW';
  superLikePlaceId: string | null;
  updatedAt: string;
}
```

- Restore only when `participantId`, `roundId`, `deckId`, `deckVersion` and `schemaVersion` all match §4.1; otherwise delete (BR-25, FR-13, VE-08).
- Delete on: `myStatus = SUBMITTED` (§4.1, §4.3, §4.4, §5.1), `voting:terminated`, `room:closed` / `room:expired`, `403` / `410` on a voting call (BR-24, FR-35).
- Keep on: timeout, network error, `5xx` (BR-17).

---

## 7. Decisions

| ID   | Decision                                                                          | Why                                                                                                                                                                                         |
| ---- | --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| TD-1 | `participantId` comes from the token, not the body                                | Prevents voting on behalf of others; §5.2 "authoritatively matched"                                                                                                                         |
| TD-2 | Existing-ballot check runs before content validation (§4.3.3 step 3)              | FR-40: a locked participant sees the locked outcome, not a field error                                                                                                                      |
| TD-3 | `vote:status-changed` carries the full roster, targeted per participant           | One reducer for REST + socket; no leak to late joiners                                                                                                                                      |
| TD-4 | `ROUND_NOT_READY` is checked before `NOT_ROUND_PARTICIPANT` (current guard order) | Matches implemented `authenticateVotingParticipant`; reveals only the round phase, never deck or status                                                                                     |
| TD-5 | Departed voter tally policy – **decided** (BA FINAL, Epic 4 spec v1.0)            | A ballot accepted before the voter leaves or times out stays counted. `SetNull` keeps the row and choices (`ballots.participant_id = NULL`); Epic 4 tallying counts them. No Epic 3 change. |

---

## 8. Changelog

| Version | Date        | Changes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ------- | ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| v0.3.0  | 17 Nov 2026 | Epic 4 lifecycle alignment (E4-T23 / AB#120): atomic deck commit to `VOTING`; `DECK_READY` is transient and never externally persisted as final voting phase; `409 ROUND_NOT_VOTING` with `{ roundId, phase, roomStateVersion }` snapshot for late new ballots; equivalent ballot retry preserved as `200 ALREADY_ACCEPTED` across post-voting phases; status/ballot GET recovery extended to `FINALIZING`, `TIE_ROULETTE`, `RESOLVED`, `NO_POSITIVE`; rejects `CANCELLED` with `409 ROUND_NOT_VOTING`.                                                                                                                                                                                                                                  |
| v0.2.5  | 16 Nov 2026 | TD-5 closed: BA FINAL (Epic 4 spec v1.0, 7 Nov 2026) says a submitted ballot stays counted after the voter leaves or times out; Epic 4 tally includes `participant_id IS NULL` ballots. Docs only.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| v0.2.4  | 16 Nov 2026 | §5.2: corrected the `ELIGIBILITY_LOST` trigger. A voluntary leave delivers `session:ended` (`LEFT`) to every tab of the leaver, not `voting:terminated`; `ELIGIBILITY_LOST` is for timeout / removal. Documented by the E3-T16 test suite (PR #42). Docs only, no behaviour change.                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| v0.2.3  | 12 Nov 2026 | T07: `voting:terminated` ✅ (`ELIGIBILITY_LOST` wired to leave/timeout; round-wide emitter for `ROUND_CANCELLED` / `ROUND_ADVANCED` without a caller until Epic 4); ballot insert re-checks room, round and eligibility under the room lock (Task 97).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| v0.2.2  | 12 Nov 2026 | T05 implemented (PR #39): §4.3 and §4.4 marked ✅; `ALREADY_SUBMITTED_CONFLICT` returns `acceptedBallot` as a sibling of `details` inside `error`; `INVALID_BALLOT` and `DECK_MISMATCH` `details` may carry `placeIds`; `superLikePlaceId` must be `null` or a non-blank string (empty/blank string is `400 invalid_type`); T05 checklist ticked.                                                                                                                                                                                                                                                                                                                                                                                        |
| v0.2.1  | 11 Nov 2026 | Address PR #34 review & coordinator boundary: REST §4.2 and socket §5.1 share consistent data-derived snapshot (`updatedAt` from `max(ballots.acceptedAt)` or initial `round.startedAt`); documented equal-timestamp and departure limitations; phase gating aligned with pending Epic 4 agreement (`ALLOWED_VOTING_PHASES = ['DECK_READY']` in both guard and deck check); T05 checklist updated (required `deck.version` source, Super Like consistency); recorded pending BA decision on departed voter tally with SET NULL preservation (§1.2, TD-5); lost-response recovery (§4.1 / §4.4) documented; `ROOM_CLOSED` citations fixed to `BR-18, VE-02`. FE shape compatibility risk noted (FE #32 schemas pending v0.2.x alignment). |
| v0.2.0  | 11 Nov 2026 | Aligned with Spec v1.2: shared DTOs; `roundId` + `me` in §4.1; §4.2 wrapped with `roundId`/`updatedAt`; full §4.3 (request table, `201 ACCEPTED` / `200 ALREADY_ACCEPTED`, conflict body, validation order, `INVALID_BALLOT` rules, normalization); new §4.4 `GET /voting/ballot/me`; `DECK_MISMATCH`, `INVALID_BALLOT`; `roundId` in `vote:status-changed`; new `voting:terminated`; reused events; VE-01…VE-26 map; local draft shape; fixed Spec refs                                                                                                                                                                                                                                                                                 |
| v0.1.0  | 10 Nov 2026 | Initial: voting entry, roster status, ballot request, `vote:status-changed`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
