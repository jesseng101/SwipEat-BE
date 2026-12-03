# SwipEat – API Contract (EPIC 1: Session & Identity Management)

|              |                                                                                                                  |
| ------------ | ---------------------------------------------------------------------------------------------------------------- |
| **Version**  | v0.2.4 – 16 Nov 2026                                                                                             |
| **Owner**    | Nguyễn Anh Thy (Tech Lead)                                                                                       |
| **Scope**    | EPIC 1 – Room creation, Guest onboarding, Lobby & real-time sync                                                 |
| **Based on** | Epic 1 Requirement Specification (BR-01…BR-12, FR-01…FR-16), BA decisions of 29 Sep 2026, `prisma/schema.prisma` |

This document is the agreement between Frontend, Backend and QA. FE mocks against it, QA writes expected results from it, BE implements it.

**Rule:** a PR that changes a request/response shape, an error code or a socket event must update this file in the same PR and tell the FE.

**EPIC 2** (context collection, criteria, Master Deck) is in [`api-contract-epic2.md`](api-contract-epic2.md); it builds on the conventions, errors and socket handshake defined here.

**EPIC 4** (consensus result, tie roulette, Force Finish, Abandon Voting, Rematch) is in [`api-contract-epic4.md`](api-contract-epic4.md).

### Implementation status

Every endpoint and event below carries one of these marks, so FE and QA know what they can already call:

| Mark | Meaning                                                     |
| ---- | ----------------------------------------------------------- |
| ✅   | Merged into `dev` – callable and testable now               |
| 🚧   | In an open PR – shape is final, behaviour may still change  |
| ⏳   | Not built yet (task id in brackets) – shape agreed, mock it |

---

## 1. Conventions

- **Base URL (REST):** `/api/v1`. Local: `http://localhost:4000/api/v1`.
- **Format:** JSON, UTF-8. Field names in `camelCase`. Timestamps are ISO-8601 UTC strings (`2026-09-29T08:00:00.000Z`).
- **Request body limit:** 10 KB.
- **CORS:** only `FRONTEND_URL` (local `http://localhost:5173`) is allowed.
- **Realtime:** Socket.IO on the same host and port as REST, default path `/socket.io`.
- **Authentication:** no accounts (BR-01). Create and join return an opaque **`participantToken`** (43 characters, base64url). The client sends it:
  - REST: header `Authorization: Bearer <participantToken>`
  - Socket.IO: `io(URL, { auth: { token: participantToken } })`
- **Token storage (FE):** `localStorage` key `swipeat:session:<ROOMCODE>` → `{ "participantId": "...", "participantToken": "..." }`. The key is shared by all tabs of the browser. Remove it on Leave, on `session:ended`, or when the server answers `INVALID_SESSION`.
- **Server side:** only the SHA-256 hex hash of the token is stored (`session_token_hash`); the raw token is never logged.
- **Share link:** `<FRONTEND_URL>/join/<ROOMCODE>`. The room code itself is the link – there is no separate share token.

---

## 2. Domain constants

Defined in BE `src/config/constants.ts`; FE keeps an identical copy in `src/lib/validation.ts`.

| Constant                    | Value                                                 | Rule      |
| --------------------------- | ----------------------------------------------------- | --------- |
| `ROOM_CODE_LENGTH`          | 6                                                     | BR-04     |
| `ROOM_CODE_ALPHABET`        | `A–Z` and `0–9` (36 characters)                       | BR-04, BA |
| `ROOM_CODE_MAX_RETRIES`     | 5 (on a code collision)                               | FR-04     |
| `ROOM_TTL_HOURS`            | 24 – `expiresAt = createdAt + 24h`, never extended    | BR-06     |
| `MAX_PARTICIPANTS`          | 10, Host included; participants in grace period count | BR-07     |
| `NICKNAME_MIN / MAX`        | 2 / 20 characters                                     | BR-02     |
| `REFERENCE_LABEL_MAX`       | 255 characters                                        | BR-03     |
| `GRACE_PERIOD_SECONDS`      | 60 (env `GRACE_PERIOD_SECONDS`)                       | BR-11, BA |
| `EXPIRY_JOB_CRON`           | every minute                                          | BR-06, BA |
| `ENDED_ROOM_RETENTION_DAYS` | 7 – `EXPIRED` / `CLOSED` rooms are deleted afterwards | NFR-05    |

---

## 3. Validation rules

The same Zod schemas run on FE (instant feedback) and BE (authoritative): BE `src/modules/room/room.validation.ts`, FE `src/lib/validation.ts`.

### 3.1 Nickname (BR-02)

1. `trim()` leading/trailing whitespace.
2. Collapse internal whitespace (spaces, tabs, newlines) into one space.
3. Unicode-normalize to **NFC**.
4. Length after steps 1–3 must be **2–20 characters** (counted as code points, like Postgres `VARCHAR(20)`).
5. Allowed: Unicode letters, combining marks, numbers, single internal spaces. Emoji and symbols are rejected.
   Regex: `^[\p{L}\p{M}\p{N}]+(?: [\p{L}\p{M}\p{N}]+)*$` (flag `u`).
   Also rejected: anything matching `[\p{Me}\p{Variation_Selector}]` (flag `u`) – enclosing marks and variation selectors turn letters/digits into emoji (`1️⃣`, `A⃝`) although they are `\p{M}`.
6. **Normalized key** (uniqueness) = result of step 3, lower-cased with `toLocaleLowerCase('vi')`. `"bẢO"` and `"Bảo"` collide; `"Bảo"` and `"Bao"` do not.

The display nickname (after steps 1–3) is stored in `nickname`, the key in `normalized_nickname`. Responses always return the display nickname.

### 3.2 Room code (BR-04)

- Input is trimmed and **upper-cased** before lookup – `" ab12cd "` finds `AB12CD`.
- Must then match `^[A-Z0-9]{6}$`. Internal spaces or symbols are rejected.
- In a URL path a bad code returns `400 INVALID_ROOM_CODE`.

### 3.3 Reference point (BR-03)

| Field   | Type   | Rule                                                             |
| ------- | ------ | ---------------------------------------------------------------- |
| `lat`   | number | −90 … 90                                                         |
| `lng`   | number | −180 … 180                                                       |
| `label` | string | trimmed, 1–255 characters (address or place name shown in Lobby) |

The reference point cannot be changed after creation (no update endpoint).

### 3.4 Rule ids in `details[].rule`

| `rule`             | Field(s)                                | Meaning                                                    |
| ------------------ | --------------------------------------- | ---------------------------------------------------------- |
| `required`         | `nickname`                              | empty after trimming                                       |
| `min_length`       | `nickname`                              | fewer than 2 characters                                    |
| `max_length`       | `nickname`                              | more than 20 characters                                    |
| `charset`          | `nickname`                              | emoji, symbols or other forbidden characters               |
| `format`           | room code                               | not 6 × `A–Z0–9` after trim + uppercase                    |
| `unique`           | `nickname`                              | taken in this room (`NICKNAME_TAKEN`)                      |
| `connected_member` | `newHostParticipantId`                  | not a connected member (`INVALID_NEW_HOST`)                |
| any Zod issue code | other fields, e.g. `referencePoint.lat` | `invalid_type`, `too_small`, `too_big`, `invalid_format` … |

FE picks the user message from `rule` (and `field`); it never shows `message` as-is.

---

## 4. Shared data shapes (TypeScript)

BE: `src/modules/room/room.mapper.ts` and `src/modules/lobby/lobby.types.ts`. FE copies them into `src/api/types.ts`.

```ts
type RoomStatus = 'ACTIVE' | 'EXPIRED' | 'CLOSED';
type ParticipantRole = 'HOST' | 'GUEST';
type ConnectionStatus = 'CONNECTED' | 'GRACE_PERIOD';

interface ReferencePoint {
  lat: number;
  lng: number;
  label: string;
}

interface RoomDto {
  roomCode: string; // "K7MX2Q"
  shareUrl: string; // `${FRONTEND_URL}/join/${roomCode}`
  referencePoint: ReferencePoint;
  status: RoomStatus;
  maxParticipants: number; // 10
  participantCount: number; // every participant row: CONNECTED + GRACE_PERIOD
  createdAt: string;
  expiresAt: string;
}

/** Returned before joining – no share link, status or participant list. */
interface RoomPreviewDto {
  roomCode: string;
  referencePoint: ReferencePoint;
  participantCount: number;
  maxParticipants: number;
  expiresAt: string;
}

interface ParticipantDto {
  participantId: string; // UUID – public, NOT a credential
  nickname: string;
  role: ParticipantRole;
  connectionStatus: ConnectionStatus;
  joinedAt: string;
}

/** Returned by create + join. The only time the raw token leaves the server. */
interface SessionDto {
  room: RoomDto;
  participant: ParticipantDto; // "me"
  participantToken: string; // store it, never display it
}

type LobbyEventType =
  | 'SNAPSHOT' // initial state / resync
  | 'PARTICIPANT_JOINED'
  | 'PARTICIPANT_LEFT' // explicit Leave
  | 'PARTICIPANT_DISCONNECTED' // last socket gone, grace period started
  | 'PARTICIPANT_RECONNECTED' // came back within the grace period
  | 'PARTICIPANT_TIMED_OUT' // grace period ended, row deleted
  | 'HOST_CHANGED'; // Host left (chose a successor) or timed out

interface LobbyStateDto {
  room: RoomDto;
  participants: ParticipantDto[]; // Host first, then joinedAt ASC
  lastEvent: {
    type: LobbyEventType;
    participantId?: string; // who the event is about
    nickname?: string;
    newHostParticipantId?: string; // only for HOST_CHANGED [✅ H5/H6]
  };
}
```

---

## 5. Errors

Every non-2xx REST response, every Socket.IO `connect_error` (`err.data`) and a failed `lobby:sync` ack (§7.3) use:

```json
{
  "error": {
    "code": "NICKNAME_TAKEN",
    "message": "This nickname is already used in the room. Please choose another one.",
    "details": [{ "field": "nickname", "rule": "unique" }]
  }
}
```

- `code` is stable – **clients switch on `code`, never on `message`**.
- `message` is user-safe English. It never contains stack traces, file paths, SQL or Prisma text (NFR-06).
- `details` is present only for field-level errors (see §3.4). For validation errors `message` is the first issue's message.

| HTTP | `code`                  | When                                                                             | Ref                |
| ---- | ----------------------- | -------------------------------------------------------------------------------- | ------------------ |
| 400  | `VALIDATION_ERROR`      | Body field invalid (with `details`), or body is not valid JSON (no `details`)    | FR-02, FR-08       |
| 413  | `VALIDATION_ERROR`      | Body larger than 10 KB                                                           | –                  |
| 400  | `INVALID_ROOM_CODE`     | Room code in the URL has a bad format                                            | UC-02 A1           |
| 400  | `NEW_HOST_REQUIRED`     | Host leaves while others are connected without `newHostParticipantId`            | BA                 |
| 400  | `INVALID_NEW_HOST`      | `newHostParticipantId` is not a CONNECTED member of the room                     | BA                 |
| 401  | `INVALID_SESSION`       | Missing or unknown `participantToken`                                            | –                  |
| 403  | `NOT_A_PARTICIPANT`     | Token belongs to another room                                                    | FR-14              |
| 404  | `ROOM_NOT_FOUND`        | No room with this code                                                           | UC-02 A2           |
| 404  | `NOT_FOUND`             | Unknown endpoint                                                                 | –                  |
| 409  | `ROOM_FULL`             | 10 participants already (grace period included)                                  | BR-07, UC-02 A4/A7 |
| 409  | `NICKNAME_TAKEN`        | Normalized nickname already in the room (grace period included)                  | FR-09, UC-02 A6/A8 |
| 410  | `ROOM_CLOSED`           | Room status `CLOSED`                                                             | BA                 |
| 410  | `ROOM_EXPIRED`          | Room status `EXPIRED`, or `expiresAt` has passed even if the job has not run yet | BR-06, UC-02 A3/A7 |
| 429  | `RATE_LIMITED`          | Too many requests (reserved, not implemented)                                    | –                  |
| 500  | `INTERNAL_ERROR`        | Anything unexpected; fixed message `Something went wrong. Please try again.`     | NFR-06             |
| 503  | `ROOM_CODE_UNAVAILABLE` | No unique room code after 5 attempts                                             | FR-04              |

**Room availability check** – one shared function (`assertRoomAvailable`) used by every endpoint and the socket handshake, always in this order: not found → `CLOSED` → expired.

---

## 6. REST endpoints

### 6.0 Health – `GET /api/v1/health` ✅

`200` → `{ "status": "ok" }`. No auth.

### 6.1 Create room – `POST /api/v1/rooms` ✅ (UC-01, FR-01…FR-05)

Request:

```json
{
  "nickname": "Thy",
  "referencePoint": { "lat": 10.7725, "lng": 106.658, "label": "HCMUT – 268 Lý Thường Kiệt" }
}
```

Response `201 Created` → `SessionDto`:

```json
{
  "room": {
    "roomCode": "K7MX2Q",
    "shareUrl": "http://localhost:5173/join/K7MX2Q",
    "referencePoint": { "lat": 10.7725, "lng": 106.658, "label": "HCMUT – 268 Lý Thường Kiệt" },
    "status": "ACTIVE",
    "maxParticipants": 10,
    "participantCount": 1,
    "createdAt": "2026-09-29T08:00:00.000Z",
    "expiresAt": "2026-09-30T08:00:00.000Z"
  },
  "participant": {
    "participantId": "8b0c1d2e-3f4a-4b5c-9d6e-7f8a9b0c1d2e",
    "nickname": "Thy",
    "role": "HOST",
    "connectionStatus": "CONNECTED",
    "joinedAt": "2026-09-29T08:00:00.000Z"
  },
  "participantToken": "Yx3…(43 characters)"
}
```

Errors: `VALIDATION_ERROR`, `ROOM_CODE_UNAVAILABLE`.

Behaviour:

- Room and Host are created in one transaction.
- A room code collision is retried with a new code, up to 5 times; the Host never resubmits (UC-01 A3).

### 6.2 Room preview – `GET /api/v1/rooms/:roomCode` ✅ (FR-06, FR-07)

One endpoint for both the Home code input and the share link `/join/:roomCode`.

Response `200` → `{ "room": RoomPreviewDto }`

Errors (in check order): `INVALID_ROOM_CODE`, `ROOM_NOT_FOUND`, `ROOM_CLOSED`, `ROOM_EXPIRED`, `ROOM_FULL`.

### 6.3 Join room – `POST /api/v1/rooms/:roomCode/participants` ✅ (UC-02, FR-08…FR-11)

Request:

```json
{ "nickname": "Bảo" }
```

Response `201 Created` → `SessionDto` (role `GUEST`, `room.participantCount` includes the new guest).

Errors: `INVALID_ROOM_CODE`, `VALIDATION_ERROR`, `ROOM_NOT_FOUND`, `ROOM_CLOSED`, `ROOM_EXPIRED`, `ROOM_FULL`, `NICKNAME_TAKEN`.

Behaviour (FR-10, NFR-04):

- Runs in a transaction that locks the room row (`SELECT … FOR UPDATE`), then re-checks availability and capacity, so concurrent joins can never exceed 10 (12 simultaneous joins on a room with only the Host → exactly 9 succeed, 3 × `ROOM_FULL`).
- Duplicate nicknames are caught by `UNIQUE(room_id, normalized_nickname)`, also under concurrency (`"An"` and `"an"` at the same time → one `201`, one `NICKNAME_TAKEN`). A nickname held by someone in grace period is still taken.
- After commit, the lobby is notified with `PARTICIPANT_JOINED` (§7.2). A failed broadcast never turns the join into an error.
- **FE:** if a valid session for this room is already stored, skip this call and go straight to the Lobby (no duplicate participant from the same browser).

### 6.4 Lobby state – `GET /api/v1/rooms/:roomCode/lobby` 🔒 ✅ [H1 + H2]

Header `Authorization: Bearer <participantToken>`.

Response `200` → `LobbyStateDto` with `lastEvent.type = "SNAPSHOT"`.

Errors (in check order): `INVALID_SESSION`, `NOT_A_PARTICIPANT`, `ROOM_CLOSED`, `ROOM_EXPIRED`.

Used on page load / refresh before the socket connects, by `/join/:roomCode` to detect an existing session, and as a fallback.

### 6.5 Leave room – `DELETE /api/v1/rooms/:roomCode/participants/me` 🔒 ✅ [H5]

Optional request body (only when a Host leaves while others are connected):

```json
{ "newHostParticipantId": "3f1a2b4c-5d6e-4f70-8a9b-0c1d2e3f4a5b" }
```

Response `204 No Content`. Errors: `INVALID_SESSION`, `NOT_A_PARTICIPANT`, `ROOM_CLOSED`, `ROOM_EXPIRED`, `VALIDATION_ERROR` (id is not a UUID), `NEW_HOST_REQUIRED`, `INVALID_NEW_HOST`.

`ROOM_EXPIRED` (410) is returned when the room is past `expiresAt` (even if the expiry job has not run yet) or already `EXPIRED`; Leave does not succeed on such a room. FE: treat it like a completed leave (the room is gone for everyone): show the expired screen and clear the stored session. A `CLOSED` room has no participant rows left, so it answers `401 INVALID_SESSION` (same handling).

| Who leaves                                                         | Server                                                                                                                                       | Broadcast                                             |
| ------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| Guest                                                              | Deletes the row – nickname and slot are free again                                                                                           | `lobby:state` `PARTICIPANT_LEFT`                      |
| Host, others `CONNECTED`                                           | `newHostParticipantId` required; in one transaction that person becomes `HOST` and the old Host is deleted. The server never picks on Leave. | `lobby:state` `HOST_CHANGED` + `newHostParticipantId` |
| Host, nobody else `CONNECTED` (alone, or the rest in grace period) | Closes the room (§7.6)                                                                                                                       | `room:closed`                                         |

In every case all tabs of the leaver get `session:ended` and are disconnected.
Calling it again with a removed token returns `401 INVALID_SESSION` – FE treats that as success and clears storage.

---

## 7. Socket.IO

### 7.1 Connecting ✅ [H3]

```ts
const socket = io(API_URL, { auth: { token: participantToken } });
```

Handshake:

1. Missing or unknown token → `connect_error` with `err.data = { error: { code: "INVALID_SESSION", … } }`.
2. Room availability check → `connect_error` `ROOM_CLOSED` / `ROOM_EXPIRED`.
3. Unexpected failure → `connect_error` `INTERNAL_ERROR` (fixed message).
4. Success → the socket joins channel **`room:<roomId>`** (FR-14: events never cross rooms) and receives `lobby:state` `SNAPSHOT` – to this socket only.

Also on connect:

- ✅ [H6] If the participant was in `GRACE_PERIOD`: cancel the timer, set `CONNECTED`, broadcast `PARTICIPANT_RECONNECTED` – same row, same role (a Host coming back is still Host).
- ✅ [H4] **Several tabs = one participant.** All tabs share the token; opening or closing one tab while another stays open changes nothing and broadcasts nothing.

### 7.2 Server → client events

| Event           | Payload              | Sent to                         | When / FE behaviour                                                                                                                                         | Status   |
| --------------- | -------------------- | ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| `lobby:state`   | `LobbyStateDto`      | connecting socket               | `SNAPSHOT` right after connecting                                                                                                                           | ✅ H3    |
| `lobby:state`   | `LobbyStateDto`      | whole room                      | Every membership change: join, leave, disconnect, reconnect, timeout, host change. FE replaces its store with the payload                                   | ✅ H3–H6 |
| `session:ended` | `{ reason: "LEFT" }` | every socket of one participant | That participant left (maybe from another tab). FE clears the session and goes Home                                                                         | ✅ H4/H5 |
| `room:closed`   | `{ roomCode }`       | whole room                      | Room closed. FE shows "This room has been closed" with a Back to Home button                                                                                | ✅ H5/H7 |
| `room:expired`  | `{ roomCode }`       | whole room                      | Expiry job marked the room `EXPIRED`. FE shows "This room has expired. Please create a new room to continue." with Back to Home – **no automatic redirect** | ✅ H7    |

**Design choice:** every change broadcasts the **full** `LobbyStateDto` (≤ 10 people) instead of deltas. BE builds it from the database after the change is committed, through one builder (`buildLobbyState`); FE simply replaces its store. `lastEvent` is only for toasts ("Bảo joined", "An is now the host").

### 7.3 Client → server events

| Event        | Payload | Ack                                             | Purpose                                                                                        | Status |
| ------------ | ------- | ----------------------------------------------- | ---------------------------------------------------------------------------------------------- | ------ |
| `lobby:sync` | `{}`    | `(res: LobbyStateDto \| ErrorResponse) => void` | Force a resync (after reconnect, or when the tab was hidden). Safe to send right on `connect`. | ✅ H3  |

```ts
/** Same shape as every REST error (§5). */
interface ErrorResponse {
  error: { code: string; message: string };
}
```

- Success → the ack receives `LobbyStateDto` with `lastEvent.type = "SNAPSHOT"`.
- Unexpected server failure → the ack receives `{ error: { code: "INTERNAL_ERROR", message: "Something went wrong. Please try again." } }`. **FE:** check `"error" in res` before replacing the store; on error keep the current state and retry later (or fall back to §6.4).

Leaving goes through REST (§6.5), not the socket, so there is one code path.

### 7.4 Disconnect and grace period ✅ [H4 + H6] (BR-11, FR-16)

```
socket disconnect ─► participant still has another open socket? ─yes─► nothing
                               │ no
                               ▼
       connectionStatus = GRACE_PERIOD, disconnectedAt = now
       broadcast lobby:state (PARTICIPANT_DISCONNECTED)
       start timer (GRACE_PERIOD_SECONDS = 60)
                               │
         ┌─────────────────────┴──────────────────────┐
  reconnect in time                              timer fires
         │                                             │
  cancel timer, CONNECTED                 Guest: delete row,
  broadcast PARTICIPANT_RECONNECTED              broadcast PARTICIPANT_TIMED_OUT
                                          Host:  see §7.5
```

- Sockets the server closes itself (`session:ended`, room closed / expired) never start a grace period.
- Timers live in memory (single backend instance). On start-up, participants whose `disconnectedAt` is older than 60 s are processed as timed out; the rest get a timer for the remaining time.
- Participants in grace period **still count** towards capacity and **keep** their nickname.

### 7.5 Host timeout ✅ [H6]

When the Host's grace period ends, in one transaction:

- the earliest-joined `CONNECTED` participant becomes `HOST` and the old Host row is deleted → broadcast `HOST_CHANGED` with `newHostParticipantId`;
- if nobody is `CONNECTED` → close the room (§7.6).

If the old Host comes back later their token is gone; they can rejoin as a new Guest.

### 7.6 Close room ✅ [H7]

`status = CLOSED`, `closedAt = now`, delete all participants, cancel their grace timers, emit `room:closed` to `room:<roomId>`, disconnect every socket of the room. Anyone coming back gets `ROOM_CLOSED`.

### 7.7 Expiry job ✅ [H7] (BR-06)

Every minute:

1. `UPDATE rooms SET status = 'EXPIRED' WHERE status = 'ACTIVE' AND expires_at <= now() RETURNING room_id, room_code`.
2. For each room: emit `room:expired`, cancel grace timers, disconnect its sockets.
3. Delete rooms that have been `EXPIRED` or `CLOSED` for more than 7 days (participants cascade).

REST calls and the handshake check `expiresAt` themselves, so correctness never depends on the job's timing. FE also sets a local timer to `room.expiresAt` that shows the expired screen.

---

## 8. BA decisions (29 Sep 2026)

| #   | Question                                             | Decision                                                         |
| --- | ---------------------------------------------------- | ---------------------------------------------------------------- |
| 1   | Grace period length                                  | 60 seconds                                                       |
| 2   | Host leaves while others are connected               | The leaving Host must choose the new Host                        |
| 3   | Host times out                                       | Earliest-joined connected participant becomes Host automatically |
| 4   | Host leaves / times out and nobody else is connected | Room becomes `CLOSED` for everyone                               |
| 5   | Room code alphabet                                   | A–Z and 0–9, 6 characters                                        |
| 6   | Share link                                           | `/join/<ROOMCODE>`                                               |
| 7   | Same browser, several tabs                           | One participant; Leave in one tab ends the session in all tabs   |
| 8   | Room expires while people are in the Lobby           | Message + Back to Home button, no automatic redirect             |
| 9   | Nickname reuse after its owner leaves                | Allowed – the row is deleted on Leave / timeout                  |

---

## 9. FE routes

| Route             | Screen                                            | Calls                                              |
| ----------------- | ------------------------------------------------- | -------------------------------------------------- |
| `/`               | Home (WF-01) – create a room or enter a code      | 6.2 on "Join"                                      |
| `/create`         | Create Room (WF-02)                               | 6.1                                                |
| `/join/:roomCode` | Join Room (WF-03) – share link and Home land here | 6.4 if a session is stored, otherwise 6.2 then 6.3 |
| `/room/:roomCode` | Lobby (WF-04)                                     | 6.4, socket, 6.5                                   |

---

## 10. Changelog

| Version | Date       | Change                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ------- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 0.1     | 2026-09-29 | Initial draft (Tech Lead)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| 0.2     | 2026-10-01 | Aligned with the BA decisions of 29 Sep and the code on `dev`: grace period 60 s; room code A–Z0–9; share link `/join/<code>` (no share token, single preview endpoint `GET /rooms/:roomCode`); `CLOSED` status + `ROOM_CLOSED`; `NEW_HOST_REQUIRED`, `INVALID_NEW_HOST`, `NOT_FOUND`, `413` for large bodies; `details[].rule` ids; Host transfer rules; several tabs = one participant (`session:ended` replaces `session:replaced`); `room:closed`; expiry job every minute + 7-day cleanup; health endpoint; `newHostParticipantId` in `lastEvent`; implementation status marks. |
| 0.2.1   | 2026-10-07 | `lobby:sync` ack: on an unexpected failure it receives the §5 error shape (`INTERNAL_ERROR`) instead of a `LobbyStateDto` (§5, §7.3).                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| 0.2.2   | 2026-10-07 | Nickname: enclosing marks and variation selectors are rejected (`charset`), so keycap/circled emoji such as `1️⃣` fail like other emoji (§3.1). Matches the FE rule.                                                                                                                                                                                                                                                                                                                                                                                                                  |
| 0.2.3   | 2026-10-07 | Status marks: everything in §6–§7 is merged into `dev` (✅), including §7.1 connect/reconnect/multi-tab and `lobby:sync`. No shape changes.                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| 0.2.4   | 2026-11-16 | §6.5 Leave: documents `ROOM_CLOSED` / `ROOM_EXPIRED` (410) in the error list and the FE handling. Behaviour unchanged.                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
