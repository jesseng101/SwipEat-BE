# Epic 4 Lifecycle & Abandon Implementation Note

This document summarizes the architecture, design choices, and guard ordering implemented for Group A tasks (**E4-T23 + E4-T09 + E4-T25**; Azure: AB#120, AB#124, AB#129; PR Closes #48).

---

## 1. Scope & Module Boundary

Group A owns:

- **E4-T23 (AB#120)**: Atomic deck handoff to `VOTING`, voting phase guards, submit row-locking guards, late ballot rejection (`409 ROUND_NOT_VOTING`), post-voting status/ballot GET recovery.
- **E4-T09 (AB#124)**: Non-filtering latest round selection (preventing resurrection of old rounds), Lobby fallback on `CANCELLED`, empty exclusions for Start after `CANCELLED`, `409 REMATCH_REQUIRED` for normal Start after `RESOLVED`/`NO_POSITIVE`, active phase blocking, Epic 2 Cancel restricted to `COLLECTING`/`NO_MATCH`, consistent `RoundDto` fields (`roundId`, `previousRoundId`, `roomStateVersion`).
- **E4-T25 (AB#129)**: Host-only Abandon Voting endpoint (`POST /rooms/:roomCode/round/abandon`), guard priority, accepted/pending voter counting (including departed voters), single room state version bump via shared helper, replay idempotency, `round:abandoned` socket event.

> **Explicit Boundary**: Auto-finalizer, tally calculation, Force Finish, rematch start execution, and group result endpoints are **NOT** implemented by Group A. They belong to Group B / Worker B. Group A does not import or depend on Worker B's uncommitted modules.

---

## 2. Shared Helper Commitment

### 2.1 `bumpRoomStateVersion`

Located at `src/modules/room/room-state-version.ts`:

```ts
export async function bumpRoomStateVersion(
  tx: PrismaTransactionClient,
  roomId: string,
): Promise<number>;
```

- Increments `rooms.stateVersion` atomically by 1 inside the caller's transaction (`stateVersion: { increment: 1 }`).
- Returns the newly incremented `stateVersion`.
- Used by Abandon and ready for consumption by Group B's finalization/rematch commands.

### 2.2 `lockRoomAndLatestRound`

Located at `src/modules/room/room-transaction.ts`:

```ts
export async function lockRoomAndLatestRound(
  tx: PrismaTransactionClient,
  roomId: string,
  callerId: string,
  now = new Date(),
): Promise<LockedRoomAndRound>;
```

- Reusable transactional availability and lock helper.
- Executes `SELECT ... FOR UPDATE` row locks on `rooms` and the latest `rounds` row in a consistent order (`rooms` -> `rounds`).
- Verifies room availability (`assertRoomAvailable`), participant presence, and returns locked entities with current Host role check.

---

## 3. Lifecycle Transitions & State Invariants

### 3.1 Atomic Transition to `VOTING` (E4-T23)

- In `src/modules/deck/deck.service.ts`, saving the generated deck updates `round.phase` directly to `VOTING` in the same transaction.
- `DECK_READY` is never externally persisted as the final voting phase; it functions purely as an internal generation state.
- Socket event `deck:ready` is preserved with its payload `{ roundId, deckId, deckVersion, placesCount }` so clients auto-enter Swipe seamlessly.

### 3.2 Latest Round Selection vs. CANCELLED (E4-T09)

- Previous implementation of `findActiveRound` filtered out `phase: { not: 'CANCELLED' }`. When a round was cancelled after a previous round had resolved, the query revived the older round as "active".
- Fixed in `findLatestRound`: queries the round with `roundNo: 'desc'` without filtering out `CANCELLED`.
- `findActiveRound`: checks the latest round. If the latest round is `CANCELLED`, it returns `null` (no active round). Older rounds are never resurrected.
- `loadContextState`: if the latest round is `CANCELLED`, returns Lobby state (`round: null`). If `RESOLVED` or `NO_POSITIVE`, the round remains visible in context for rematch review.

### 3.3 Start Context Rules (E4-T09)

- **Start after CANCELLED**: Allowed with empty exclusions (`excludedPlaceIds = []`), giving participants a clean slate.
- **Normal Start after RESOLVED / NO_POSITIVE**: Rejected with `409 REMATCH_REQUIRED` (`details: [{ field: "round", rule: "USE_REMATCH_START" }]`). Clients must use the Epic 4 rematch endpoint instead of starting a blind new round.
- **Active Round Blocking**: Starting a new round is blocked if the current latest round is in `COLLECTING`, `DECK_READY`, `VOTING`, `FINALIZING`, or `TIE_ROULETTE` (`409 DECK_ALREADY_FINALIZED` or `ROUND_NOT_READY`).
- **Epic 2 Cancel**: Limited strictly to `COLLECTING` and `NO_MATCH`. Cancelling during `VOTING` or later returns `409 CRITERIA_LOCKED`. Cancelling during voting must go through `POST .../round/abandon`.

### 3.4 Ballot Submission & Recovery Guards (E4-T23)

- `POST /rooms/:roomCode/voting/ballot`:
  - Executes inside a transaction acquiring row locks on `rooms` and `rounds`.
  - Accepts **new** ballots only when round phase is strictly `VOTING`.
  - If a new ballot is submitted after voting has ended (`FINALIZING`, `TIE_ROULETTE`, `RESOLVED`, `NO_POSITIVE`, `CANCELLED`), returns `409 ROUND_NOT_VOTING` containing an authoritative snapshot `{ roundId, phase, roomStateVersion }`.
  - If the round is in a pre-voting phase (`COLLECTING`, `NO_MATCH`), returns `409 ROUND_NOT_READY`.
  - **Equivalent retry preservation**: If the caller already has an accepted ballot and resubmits an equivalent payload, returns `200 ALREADY_ACCEPTED` even if the round phase has progressed beyond `VOTING`.
- `GET /rooms/:roomCode/voting`, `GET .../status`, `GET .../ballot/me`:
  - Continue to allow reads in `FINALIZING`, `TIE_ROULETTE`, `RESOLVED`, `NO_POSITIVE` so waiting participants can recover submission state and view roster status during tiebreaks and results.
  - If the latest round was `CANCELLED`, returns `409 ROUND_NOT_VOTING`.

---

## 4. Abandon Voting Endpoint (`POST /rooms/:roomCode/round/abandon`) (E4-T25)

### 4.1 Guard Priority Order

Adheres strictly to the specification check order:

1. `400 INVALID_ROOM_CODE`: Malformed room code parameter.
2. `401 INVALID_SESSION` / `403 NOT_A_PARTICIPANT`: Unauthenticated or unknown participant token.
3. `410 ROOM_CLOSED` / `ROOM_EXPIRED`: Room is inactive or expired (checked under room row lock).
4. `409 CONTEXT_NOT_STARTED`: No round found for room.
5. `403 NOT_HOST`: Caller is not the current room Host (caller's room role under lock, even if not in the round roster).
6. **Replay Check**: If the latest round is already `CANCELLED`, return `200 OK` immediately with `{ roundId, phase: "CANCELLED", roomStateVersion: room.stateVersion }` without emitting any socket event or incrementing `stateVersion`.
7. **Phase Checks**:
   - If round is `RESOLVED` or `NO_POSITIVE` -> `409 ROUND_ALREADY_TERMINAL` with `{ roundId, phase, roomStateVersion }`.
   - If round phase ≠ `VOTING` (e.g. `FINALIZING`, `TIE_ROULETTE`, `COLLECTING`) -> `409 INVALID_PHASE` with `{ roundId, phase, roomStateVersion }`.
8. `409 CONFIRMATION_REQUIRED`: Missing `confirm` field in request body.
9. `400 VALIDATION_ERROR`: `confirm` is present but not boolean `true` (`false` or non-boolean).
10. `409 ABANDON_NOT_ALLOWED`:
    - If accepted ballots count >= 2: Returns `409 ABANDON_NOT_ALLOWED` with message advising Force Finish.
    - If pending voters count == 0: Returns `409 ABANDON_NOT_ALLOWED`.

### 4.2 Voter Counting & Departed Voters

- **Accepted Ballots Count**: Count of accepted ballots for the round. Note that under PR #33 / PR #34 / TD-5, departed participants have `ballots.participant_id = NULL` via `SetNull`, but the ballot row remains. The query counts all ballots matching `roundId` (including orphaned ones).
- **Pending Voters Count**: Count of active non-excluded round participants who do not yet have an accepted ballot (`round_participants.excluded = false` and `participantId NOT IN (SELECT participant_id FROM ballots WHERE roundId = ...)`).

### 4.3 State Mutation & Socket Event

- Inside transaction:
  - Updates round phase to `CANCELLED` (`completedAt = now`).
  - Does NOT create any `RoundResult`.
  - Preserves all ballot audit records.
  - Bumps room version once via `bumpRoomStateVersion(tx, roomId)`.
- After transaction commit:
  - Emits `round:abandoned` with payload `{ roundId, roomStateVersion }` to room sockets (`room:<roomId>`).
- Response: `200 OK` with `{ roundId, phase: "CANCELLED", roomStateVersion }`.
