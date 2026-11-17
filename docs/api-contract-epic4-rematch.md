# SwipEat – API Contract Extension (EPIC 4: Rematch – E4-T11 & E4-T12)

> **Scope:** Rematch request (`POST /rooms/:roomCode/rematch/request`), Rematch decline (`POST /rooms/:roomCode/rematch/request/decline`), and Start Rematch (`POST /rooms/:roomCode/rematch/start`).
> **Result GET privacy rule:** `GET /rooms/:roomCode/round/result` remains strictly the 12 §9.1 keys; `rematchRequest` is exposed only in the supplementary `epic4` object on `GET /rooms/:roomCode/context/state`, never in result GET.

---

## 1. Rematch Request – `POST /api/v1/rooms/:roomCode/rematch/request` 🔒 (E4-T11)

- **Who:** Any current member of an `ACTIVE` room.
- **Allowed latest round phase:** `RESOLVED` or `NO_POSITIVE`.
- **Body:** None.

| Outcome                                     | HTTP  | Body                                                                                | Socket.IO Event (after commit) |
| ------------------------------------------- | ----- | ----------------------------------------------------------------------------------- | ------------------------------ |
| Created `PENDING` request                   | `201` | `{ rematchRequest: RematchRequestDto, roomStateVersion: number }`                   | `rematch:requested`            |
| Existing `PENDING` request (idempotent)     | `200` | `{ rematchRequest: RematchRequestDto, roomStateVersion: number }` (no version bump) | none                           |
| Prior request was `DECLINED`                | `409` | `REMATCH_ALREADY_DECLINED`                                                          | none                           |
| Latest round not `RESOLVED` / `NO_POSITIVE` | `409` | `INVALID_PHASE`                                                                     | none                           |

`RematchRequestDto`:

```ts
interface RematchRequestDto {
  requestId: string;
  roundId: string;
  status: 'PENDING' | 'DECLINED' | 'ACCEPTED';
  requestedByParticipantId: string | null; // null if requester later left the room
  createdAt: string;
  decidedAt: string | null;
}
```

---

## 2. Decline Rematch Request – `POST /api/v1/rooms/:roomCode/rematch/request/decline` 🔒 (E4-T11)

- **Who:** Current Host only (a former Host after transfer receives `403 NOT_HOST`).
- **Allowed latest round phase:** `RESOLVED` or `NO_POSITIVE`.
- **Body:** None.
- **Persistence:** Stores `decidedAt` and `decidedByParticipantId` on the `RematchRequest` row. The round result remains untouched.

| Outcome                     | HTTP  | Body                                                                                | Socket.IO Event (after commit) |
| --------------------------- | ----- | ----------------------------------------------------------------------------------- | ------------------------------ |
| `PENDING` -> `DECLINED`     | `200` | `{ rematchRequest: RematchRequestDto, roomStateVersion: number }`                   | `rematch:declined`             |
| Already `DECLINED` (replay) | `200` | `{ rematchRequest: RematchRequestDto, roomStateVersion: number }` (no version bump) | none                           |
| No request or `ACCEPTED`    | `409` | `NO_OPEN_REMATCH_REQUEST`                                                           | none                           |
| Caller not current Host     | `403` | `NOT_HOST`                                                                          | none                           |

---

## 3. Start Rematch – `POST /api/v1/rooms/:roomCode/rematch/start` 🔒 (E4-T12)

- **Who:** Current Host only (may be outside the previous round's roster). Works with a `PENDING` request (marks it `ACCEPTED`), with no request (direct start), or after a `DECLINED` request (direct start).
- **Body:** `{ "confirm": true }` (missing `confirm` -> `409 CONFIRMATION_REQUIRED`; `confirm: false` or non-boolean/non-object -> `400 VALIDATION_ERROR`). Validated before idempotent replay.
- **Preconditions (under room -> round `FOR UPDATE` lock):**
  1. Caller is current Host (`403 NOT_HOST`).
  2. Room is `ACTIVE` and not expired (`410 ROOM_CLOSED` / `ROOM_EXPIRED`).
  3. Body validation (`confirm` missing -> `409 CONFIRMATION_REQUIRED`; `confirm: false` or non-boolean -> `400 VALIDATION_ERROR`).
  4. Idempotent replay: latest round is already `COLLECTING` with `previousRoundId !== null` -> `200` with existing `ContextStateDto` (no new round, no version bump, no event).
  5. Latest round is `RESOLVED` or `NO_POSITIVE` (`409 INVALID_PHASE`, including `CANCELLED` which is never treated as rematch).
  6. `>= 3` current room participants (`409 NOT_ENOUGH_PARTICIPANTS`).
- **New round creation:**
  - `roundNo = prior.roundNo + 1`, `phase = COLLECTING`, `previousRoundId = prior.id`.
  - `excludedPlaceIds` = server-derived `DeckPlace.placeId` values (1..20, never `DeckPlace.id` UUIDs) from the immediately prior round's locked `MasterDeck` (not cumulative across earlier rounds).
  - Roster = all current room participants (including late joiners); criteria start `NOT_STARTED` (no `CriteriaRecord` created; no ballots/statuses/criteria copied).
  - Old `Round`, `MasterDeck`, `Ballot`, `RoundResult` remain immutable.
- **Response:** `201` (created) or `200` (idempotent replay) with `ContextStateDto` including `roundId`, `previousRoundId`, `roomStateVersion` on `round` and `status.round`.
- **Event (after commit, on `201` only):** `context:started` with `{ status }` to `room:<roomId>`.

---

## 4. Socket.IO Events (`room:<roomId>`)

| Event               | Payload                                                                                | Sent when                                                 |
| ------------------- | -------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| `rematch:requested` | `{ roundId, roomStateVersion, requestId, requestedByParticipantId }`                   | `201` created on `/rematch/request`                       |
| `rematch:declined`  | `{ roundId, roomStateVersion, requestId, requestedByParticipantId }`                   | `200` `PENDING -> DECLINED` on `/rematch/request/decline` |
| `context:started`   | `{ status: ContextStatusDto }` (with `roundId`, `previousRoundId`, `roomStateVersion`) | `201` created on `/rematch/start`                         |

No result data is ever carried by rematch events. `requestedByParticipantId` is `null` if the requester departed before decline.

---

## 5. Supplementary State on `GET /api/v1/rooms/:roomCode/context/state`

`GET /api/v1/rooms/:roomCode/context/state` includes the additive `epic4.rematchRequest` field (`RematchRequestDto | null`):

- When the active round is `RESOLVED` or `NO_POSITIVE`, returns the latest `RematchRequest` for that round (`PENDING` or `DECLINED`, or `null` if none).
- When the active round is `COLLECTING` with `previousRoundId !== null`, returns the latest `RematchRequest` for `previousRoundId` (`ACCEPTED` or `DECLINED`, or `null` if none).
- Survives page refresh, Host transfer, and requester departure (`requestedByParticipantId: null`).
- `GET /api/v1/rooms/:roomCode/round/result` never includes `rematchRequest` (strict 12-key §9.1 payload).
