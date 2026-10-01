# SwipEat – API Contract (EPIC 1: Session & Identity Management)

|             |                                                                                               |
| ----------- | --------------------------------------------------------------------------------------------- |
| **Status**  | Draft v0.1 – for Dev Team review                                                              |
| **Owner**   | Nguyễn Anh Thy (Tech Lead)                                                                    |
| **Scope**   | EPIC 1 – Room creation, Guest onboarding, Lobby & real-time sync                              |
| **Related** | `prisma/schema.prisma`, SwipEat – Epic 1 Requirement Specification (BR-01…BR-12, FR-01…FR-16) |

This document is the agreement between Frontend and Backend. FE can mock against it from day one; BE must not change a request/response shape without updating this file in the same PR.

---

## 1. Conventions

- **Base URL (REST):** `/api/v1`
- **Format:** JSON, UTF-8. Field names in `camelCase`. Timestamps in ISO-8601 UTC (`2026-09-29T08:00:00.000Z`).
- **Realtime:** Socket.IO on the same host, default path `/socket.io`.
- **Authentication:** none in the account sense (BR-01). When a user creates or joins a room, the server returns an opaque **`participantToken`**. The client sends it:
  - REST: header `Authorization: Bearer <participantToken>`
  - Socket.IO: `io(URL, { auth: { token: participantToken } })`
- **Token storage (FE):** `localStorage` key `swipeat:session:<ROOMCODE>` → `{ "participantId": "...", "participantToken": "..." }`. Remove it on Leave or when the server answers `INVALID_SESSION`.
- **Server-side:** only the SHA-256 hash of the token is stored (`session_token_hash`).

---

## 2. Domain constants

| Constant                | Value                                             | Rule                                  |
| ----------------------- | ------------------------------------------------- | ------------------------------------- |
| `ROOM_CODE_LENGTH`      | 6                                                 | BR-04                                 |
| `ROOM_CODE_ALPHABET`    | `ABCDEFGHJKLMNPQRSTUVWXYZ23456789` (no `I O 0 1`) | BR-04                                 |
| `ROOM_TTL_HOURS`        | 24                                                | BR-06                                 |
| `MAX_PARTICIPANTS`      | 10 (Host included)                                | BR-07                                 |
| `NICKNAME_MIN / MAX`    | 2 / 20 characters                                 | BR-02                                 |
| `GRACE_PERIOD_SECONDS`  | 30 (env `GRACE_PERIOD_SECONDS`)                   | BR-11 – _value to be confirmed by PO_ |
| `ROOM_CODE_MAX_RETRIES` | 5                                                 | FR-04                                 |
| `EXPIRY_JOB_INTERVAL`   | every 5 minutes                                   | BR-06                                 |

---

## 3. Validation rules

### 3.1 Nickname (BR-02)

Applied identically on FE (instant feedback) and BE (authoritative):

1. `trim()` leading/trailing whitespace.
2. Collapse internal whitespace runs into a single space.
3. Unicode-normalize to **NFC** (so Vietnamese accents compare correctly).
4. Length after steps 1–3 must be **2–20** characters.
5. Allowed characters: Unicode letters, combining marks, numbers, single internal spaces.
   Regex: `^[\p{L}\p{M}\p{N}]+(?: [\p{L}\p{M}\p{N}]+)*$` (flag `u`).
6. **Normalized form** (used for uniqueness) = result of step 3, lower-cased with `toLocaleLowerCase('vi')`.

The _display_ nickname (after steps 1–3) is stored in `nickname`; the normalized form in `normalized_nickname`.

### 3.2 Room code (BR-04)

- Input is trimmed and **upper-cased** before lookup (users may type lowercase).
- Must match `^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$`, otherwise `INVALID_ROOM_CODE`.

### 3.3 Reference point (BR-03)

| Field   | Type   | Rule                                                            |
| ------- | ------ | --------------------------------------------------------------- |
| `lat`   | number | −90 … 90                                                        |
| `lng`   | number | −180 … 180                                                      |
| `label` | string | trimmed, 1–255 chars (address or place name shown in the Lobby) |

The reference point cannot be changed after creation (no update endpoint exists).

---

## 4. Shared data shapes (TypeScript)

```ts
type RoomStatus = 'ACTIVE' | 'EXPIRED';
type ParticipantRole = 'HOST' | 'GUEST';
type ConnectionStatus = 'CONNECTED' | 'GRACE_PERIOD';

interface ReferencePoint {
  lat: number;
  lng: number;
  label: string;
}

interface RoomDto {
  roomCode: string; // "K7MX2Q"
  shareUrl: string; // `${FRONTEND_URL}/j/${shareToken}`
  referencePoint: ReferencePoint;
  status: RoomStatus;
  maxParticipants: number; // 10
  participantCount: number;
  createdAt: string;
  expiresAt: string;
}

// Returned before joining – does not expose the participant list
interface RoomPreviewDto {
  roomCode: string;
  referencePoint: ReferencePoint;
  participantCount: number;
  maxParticipants: number;
  expiresAt: string;
}

interface ParticipantDto {
  participantId: string; // UUID
  nickname: string;
  role: ParticipantRole;
  connectionStatus: ConnectionStatus;
  joinedAt: string;
}

interface SessionDto {
  // returned by create + join
  room: RoomDto;
  participant: ParticipantDto; // "me"
  participantToken: string; // store it, never display it
}

type LobbyEventType =
  | 'SNAPSHOT' // initial state / resync
  | 'PARTICIPANT_JOINED'
  | 'PARTICIPANT_LEFT' // explicit Leave
  | 'PARTICIPANT_TIMED_OUT' // grace period ended
  | 'PARTICIPANT_DISCONNECTED' // entered grace period
  | 'PARTICIPANT_RECONNECTED'
  | 'HOST_CHANGED'; // pending PO decision (see §8)

interface LobbyStateDto {
  room: RoomDto;
  participants: ParticipantDto[]; // sorted by joinedAt ASC, Host first
  lastEvent: {
    type: LobbyEventType;
    participantId?: string;
    nickname?: string;
  };
}
```

---

## 5. Error format

Every non-2xx REST response and every Socket.IO `connect_error` uses:

```json
{
  "error": {
    "code": "NICKNAME_TAKEN",
    "message": "This nickname is already used in the room. Please choose another one.",
    "details": [{ "field": "nickname", "rule": "unique" }]
  }
}
```

- `code` is stable – **FE switches on `code`, never on `message`**.
- `message` is user-safe English text; never contains stack traces, SQL, or Prisma errors (NFR-06).
- `details` is optional (present for `VALIDATION_ERROR`).

| HTTP | `code`                  | When                                             | Spec ref           |
| ---- | ----------------------- | ------------------------------------------------ | ------------------ |
| 400  | `VALIDATION_ERROR`      | Nickname / reference point invalid               | FR-02, FR-08       |
| 400  | `INVALID_ROOM_CODE`     | Code format invalid                              | UC-02 A1           |
| 401  | `INVALID_SESSION`       | Missing / unknown `participantToken`             | –                  |
| 403  | `NOT_A_PARTICIPANT`     | Token belongs to another room                    | FR-14              |
| 404  | `ROOM_NOT_FOUND`        | No room with this code / share token             | UC-02 A2           |
| 409  | `ROOM_FULL`             | 10 participants already                          | BR-07, UC-02 A4/A7 |
| 409  | `NICKNAME_TAKEN`        | Normalized nickname already in room              | FR-09, UC-02 A6/A8 |
| 410  | `ROOM_EXPIRED`          | Room past `expiresAt` or status `EXPIRED`        | BR-06, UC-02 A3/A7 |
| 429  | `RATE_LIMITED`          | Too many requests (optional, later)              | –                  |
| 500  | `INTERNAL_ERROR`        | Anything unexpected                              | NFR-06             |
| 503  | `ROOM_CODE_UNAVAILABLE` | Could not generate a unique code after 5 retries | FR-04              |

---

## 6. REST endpoints

### 6.1 Create room — `POST /api/v1/rooms` (UC-01, FR-01…FR-05)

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
    "shareUrl": "https://swipeat.app/j/3vQ9x_Lk2PzR7mWc8tYbNa",
    "referencePoint": { "lat": 10.7725, "lng": 106.658, "label": "HCMUT – 268 Lý Thường Kiệt" },
    "status": "ACTIVE",
    "maxParticipants": 10,
    "participantCount": 1,
    "createdAt": "2026-09-29T08:00:00.000Z",
    "expiresAt": "2026-09-30T08:00:00.000Z"
  },
  "participant": {
    "participantId": "8b0c…",
    "nickname": "Thy",
    "role": "HOST",
    "connectionStatus": "CONNECTED",
    "joinedAt": "2026-09-29T08:00:00.000Z"
  },
  "participantToken": "Yx3…(43 chars)"
}
```

Errors: `VALIDATION_ERROR`, `ROOM_CODE_UNAVAILABLE`, `INTERNAL_ERROR`.

BE notes:

- Room + Host participant are created in **one transaction**.
- Code collision → catch Prisma `P2002` on `room_code`, regenerate, retry (max 5). The Host never resubmits (UC-01 A3).
- `shareToken` = 16 random bytes, base64url (22 chars). `participantToken` = 32 random bytes, base64url.

### 6.2 Room preview by code — `GET /api/v1/rooms/code/:roomCode` (FR-06, FR-07)

Response `200` → `{ "room": RoomPreviewDto }`

Errors: `INVALID_ROOM_CODE`, `ROOM_NOT_FOUND`, `ROOM_EXPIRED`, `ROOM_FULL`.

### 6.3 Room preview by share link — `GET /api/v1/rooms/link/:shareToken` (FR-06, FR-07)

Same response and errors as 6.2 (minus `INVALID_ROOM_CODE`). FE route `/j/:shareToken` calls this, then continues with the returned `roomCode`.

### 6.4 Join room — `POST /api/v1/rooms/:roomCode/participants` (UC-02, FR-08…FR-11)

Request:

```json
{ "nickname": "Bảo" }
```

Response `201 Created` → `SessionDto` (role `GUEST`).

Errors: `VALIDATION_ERROR`, `INVALID_ROOM_CODE`, `ROOM_NOT_FOUND`, `ROOM_EXPIRED`, `ROOM_FULL`, `NICKNAME_TAKEN`.

BE notes (FR-10 revalidation, NFR-04):

- Inside an interactive transaction: `SELECT … FROM rooms WHERE room_id = $1 FOR UPDATE` → re-check `status/expiresAt` and `COUNT(participants) < max_participants` → insert participant.
- The row lock serializes concurrent joins to the same room, so capacity cannot be exceeded.
- Nickname race: rely on `UNIQUE(room_id, normalized_nickname)`; map Prisma `P2002` → `409 NICKNAME_TAKEN`.
- After commit, broadcast `lobby:state` with `PARTICIPANT_JOINED` (§7).
- If the client already holds a valid token for this room, FE should **skip this call** and go straight to the Lobby (prevents duplicate participants from the same browser).

### 6.5 Lobby state — `GET /api/v1/rooms/:roomCode/lobby` 🔒

Header `Authorization: Bearer <participantToken>`.

Response `200` → `LobbyStateDto` (`lastEvent.type = "SNAPSHOT"`).

Errors: `INVALID_SESSION`, `NOT_A_PARTICIPANT`, `ROOM_NOT_FOUND`, `ROOM_EXPIRED`.

Used on page load / refresh before the socket connects, and as a fallback.

### 6.6 Leave room — `DELETE /api/v1/rooms/:roomCode/participants/me` 🔒 (FR-15)

Response `204 No Content`.

- Deletes the participant row immediately (frees nickname + slot), disconnects that participant's sockets, broadcasts `lobby:state` with `PARTICIPANT_LEFT`.
- Idempotent: calling it with an already-removed token returns `401 INVALID_SESSION`; FE treats that as success and clears local storage.

---

## 7. Socket.IO contract

### 7.1 Connecting

```ts
const socket = io(API_URL, { auth: { token: participantToken } });
```

On handshake the server:

1. Hashes the token and finds the participant → otherwise `connect_error` with `err.data = { error: { code: "INVALID_SESSION", … } }`.
2. Rejects if the room is expired → `connect_error` `ROOM_EXPIRED`.
3. If the participant was in `GRACE_PERIOD` → cancels the timer, sets `CONNECTED`, clears `disconnectedAt` (FR-16, **same row – no duplicate**).
4. If the same participant already has another open socket (second tab) → emits `session:replaced` to the **old** socket and disconnects it.
5. Joins the socket to Socket.IO room **`room:<roomId>`** (FR-14 isolation – events are only ever emitted to this channel).
6. Emits `lobby:state` (`SNAPSHOT`) to the connecting socket; if step 3 happened, also broadcasts `PARTICIPANT_RECONNECTED` to the room.

### 7.2 Server → Client events

| Event              | Payload         | Sent to                                      | When                                                                            |
| ------------------ | --------------- | -------------------------------------------- | ------------------------------------------------------------------------------- |
| `lobby:state`      | `LobbyStateDto` | whole room (or single socket for `SNAPSHOT`) | Any membership change: join, leave, disconnect, reconnect, timeout, host change |
| `room:expired`     | `{ roomCode }`  | whole room                                   | Expiry job marks the room `EXPIRED`; FE shows "Room expired" and returns Home   |
| `session:replaced` | `{}`            | old socket only                              | Same participant connected from another tab/device                              |

**Design choice:** every membership change broadcasts the **full** `LobbyStateDto` (≤ 10 participants, tiny payload) instead of deltas. The FE simply replaces its store with each payload it receives (Socket.IO delivers events on one connection in order). BE builds the payload from the database _after_ the change is committed, so it is always consistent. This removes a whole class of out-of-order / duplicate-event bugs (NFR-04). `lastEvent` is only for UI toasts ("Bảo joined").

### 7.3 Client → Server events

| Event        | Payload | Ack                              | Purpose                                               |
| ------------ | ------- | -------------------------------- | ----------------------------------------------------- |
| `lobby:sync` | `{}`    | `(state: LobbyStateDto) => void` | Force a resync (e.g. after the tab was in background) |

Leaving is done through REST (§6.6), not via socket, so there is exactly one code path.

### 7.4 Disconnect & grace period (BR-11, FR-16)

```
socket disconnect ──► participant has other open sockets? ──yes──► nothing
                              │ no
                              ▼
      set connectionStatus = GRACE_PERIOD, disconnectedAt = now
      broadcast lobby:state (PARTICIPANT_DISCONNECTED)
      start timer(GRACE_PERIOD_SECONDS)
                              │
          ┌───────────────────┴────────────────────┐
   reconnect before timer                    timer fires
          │                                        │
   cancel timer, CONNECTED              DELETE participant row
   broadcast PARTICIPANT_RECONNECTED    broadcast PARTICIPANT_TIMED_OUT
```

- Timers live in memory (`Map<participantId, NodeJS.Timeout>`) – single backend instance (Tech Stack doc §6).
- On backend start-up: any participant still in `GRACE_PERIOD` whose `disconnectedAt` is older than the grace period is deleted; the rest get a fresh timer for the remaining time.
- Participants in `GRACE_PERIOD` **still count** towards capacity and **keep** their nickname (they may come back).

### 7.5 Room expiry job (BR-06)

Every 5 minutes (`node-cron`):

1. `UPDATE rooms SET status='EXPIRED' WHERE status='ACTIVE' AND expires_at <= now() RETURNING room_id, room_code`.
2. For each: emit `room:expired` to `room:<roomId>`, then `io.in('room:<roomId>').disconnectSockets()`.
3. Rooms with `expires_at` older than 7 days are deleted (cascade deletes participants) – data minimization (NFR-05).

REST calls also check `expiresAt` directly, so correctness does not depend on the job's timing.

---

## 8. Open decisions (need PO confirmation)

| #   | Question                                            | Proposed default in this contract                                                                                                                              |
| --- | --------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | What happens when the **Host leaves** or times out? | Host role transfers to the earliest-joined remaining participant; `HOST_CHANGED` broadcast. If nobody remains, the room stays `ACTIVE` but empty until expiry. |
| 2   | Grace period length                                 | 30 seconds                                                                                                                                                     |
| 3   | Can a nickname be reused after its owner leaves?    | Yes – the row is deleted on Leave / timeout, so the nickname is free again.                                                                                    |

Changing any of these only affects BE logic and the constant table – the endpoint and event shapes stay the same.

---

## 9. FE routes (for reference)

| Route                  | Screen                             | Calls              |
| ---------------------- | ---------------------------------- | ------------------ |
| `/`                    | Home (WF-01) – Create / enter code | 6.2 on "Join"      |
| `/create`              | Create Room (WF-02)                | 6.1                |
| `/j/:shareToken`       | resolves link → Join Room          | 6.3                |
| `/room/:roomCode/join` | Join Room (WF-03)                  | 6.2 (on load), 6.4 |
| `/room/:roomCode`      | Lobby (WF-04)                      | 6.5, socket, 6.6   |

---

## 10. Changelog

| Version | Date       | Change                    |
| ------- | ---------- | ------------------------- |
| 0.1     | 2026-09-29 | Initial draft (Tech Lead) |
