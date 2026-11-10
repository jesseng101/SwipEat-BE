# SwipEat – API Contract (EPIC 3: Voting Session & Ballot Persistence)

|              |                                                                                                                                                               |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Version**  | v0.1.0 – 10 Nov 2026                                                                                                                                          |
| **Scope**    | EPIC 3 – Locked Deck Delivery, Voting Entry, Roster Vote Status, Real-time Status Changes, Ballot Persistence                                                 |
| **Based on** | Epic 3 Requirement Specification **v1.2** (Final – BA Approved, 03 Nov 2026)                                                                                  |
| **Extends**  | [`api-contract-epic2.md`](api-contract-epic2.md) and [`api-contract.md`](api-contract.md) – conventions, Bearer auth, room availability, error response shape |

Same rules as the EPIC 1 & EPIC 2 contracts: FE mocks against it, QA writes expected test cases from it, BE implements it. Any change to a request/response shape, error code, or socket event must update this contract in the same PR.

---

## 1. Conventions & Secrecy Rule

- **Base URL**: `/api/v1`
- **Headers**: `Authorization: Bearer <participantToken>`, `Content-Type: application/json`
- **Format**: JSON, `camelCase` keys, ISO-8601 UTC timestamps with millisecond precision (`YYYY-MM-DDTHH:mm:ss.sssZ`).

### Secrecy & Privacy Rule (BR-14, BR-19, FR-14, NFR-02)

> **The server never stores or exposes swipe drafts, swipe progress, interim selections, or vote counts.**
>
> - `GET /rooms/:roomCode/voting/status` and `vote:status-changed` payloads only carry **status** (`PENDING` | `SUBMITTED`) per participant.
> - No response or socket broadcast contains choices, running totals, swipe counts, or `superLikePlaceId`.
> - `PENDING` means no accepted ballot has been stored on the server for this participant in this round.

---

## 2. Error Codes

Extends Epic 1 and Epic 2 error codes. Error response format:

```json
{
  "error": {
    "code": "ERROR_CODE",
    "message": "User-safe description",
    "details": []
  }
}
```

| HTTP Status | Code                         | Meaning / Trigger                                                                     | Spec Ref     |
| ----------- | ---------------------------- | ------------------------------------------------------------------------------------- | ------------ |
| **400**     | `INVALID_ROOM_CODE`          | Room code does not match `^[A-Z0-9]{6}$`                                              | §1           |
| **401**     | `INVALID_SESSION`            | Bearer token missing, invalid, or expired session                                     | §1           |
| **403**     | `NOT_ROUND_PARTICIPANT`      | Caller is a late joiner or was excluded from the current round                        | BR-02, VE-01 |
| **409**     | `ROUND_NOT_READY`            | Round is not in active voting phase (`DECK_READY`)                                    | BR-01, VE-03 |
| **409**     | `DECK_INVALID`               | Locked deck is missing, empty (0 places), > 20 places, or has duplicate place IDs     | FR-31, VE-23 |
| **409**     | `ALREADY_SUBMITTED_CONFLICT` | Participant already submitted an accepted ballot and attempted to submit another with | BR-16, FR-25 |
| **410**     | `ROOM_CLOSED`                | Room was explicitly closed by the host                                                | VE-04        |
| **410**     | `ROOM_EXPIRED`               | Room passed its TTL expiry timestamp                                                  | VE-04        |

---

## 3. Endpoints

### 3.1. GET `/rooms/:roomCode/voting` – Voting Entry

Loads the locked Master Deck and places for active voting. Only eligible, non-excluded round participants may call this endpoint.

- **Auth**: `Bearer <participantToken>`
- **Pre-conditions**:
  - Room is `ACTIVE`.
  - Active round is in `DECK_READY` phase.
  - Participant is included in `round_participants` and `excluded = false`.

#### Response `200 OK`

```json
{
  "deckId": "c4b8e219-5d31-4e78-9e12-321456789abc",
  "deckVersion": 1,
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

- `places`: Sorted strictly by `rank` ASC (1 to $N$, $N \le 20$). Every eligible client receives the exact same place order.
- `myStatus`: `'PENDING' | 'SUBMITTED'`.
- `roster`: Sorted `HOST` first, then by `joinedAt` ASC.

---

### 3.2. GET `/rooms/:roomCode/voting/status` – Voting Roster Status

Returns the current voting status of all eligible participants in the round. Used by the Waiting Room / Roster widget to display who has submitted.

- **Auth**: `Bearer <participantToken>`
- **Pre-conditions**: Same as §3.1.

#### Response `200 OK`

```json
[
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
]
```

---

### 3.3. POST `/rooms/:roomCode/voting/ballot` – Ballot Submission (T05)

Submits the complete, immutable ballot for the current round.

- **Auth**: `Bearer <participantToken>`
- **Request Body**:

```json
{
  "deckId": "c4b8e219-5d31-4e78-9e12-321456789abc",
  "deckVersion": 1,
  "superLikePlaceId": "seed-hcmut1-001",
  "choices": [
    { "placeId": "seed-hcmut1-001", "decision": "LIKE" },
    { "placeId": "seed-hcmut1-002", "decision": "PASS" }
  ]
}
```

Behavior & Idempotency:

- All cards in the locked deck must have a decision (`LIKE` or `PASS`).
- `superLikePlaceId`, if provided, must belong to the deck and have decision `LIKE` (BR-23).
- Resubmitting the identical ballot (matching `normalizedHash`) succeeds idempotently (returns `200 OK` with existing ballot details).
- Submitting a conflicting ballot after acceptance returns `409 ALREADY_SUBMITTED_CONFLICT`.
- On successful commit, triggers `vote:status-changed` to all eligible participants.

---

## 4. Socket.IO Real-time Events

### 4.1. Server to Client: `vote:status-changed` (T06, FR-33)

Broadcast immediately after an accepted ballot transaction commits.

- **Target Channel**: Sent to `participant:<id>` room for each non-excluded participant of the current round.
  > **Note**: Not broadcast to `room:<roomId>` to ensure late joiners and excluded observers cannot listen in on round status (BR-19).
- **Payload**:

```json
{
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

- Clients MUST discard any payload where `updatedAt` is older than the latest received timestamp to avoid out-of-order race conditions.
