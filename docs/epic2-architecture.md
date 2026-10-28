# SwipEat – EPIC 2 Technical Architecture

|              |                                                                                                          |
| ------------ | -------------------------------------------------------------------------------------------------------- |
| **Version**  | 1.0 – 28 Oct 2026                                                                                        |
| **Owner**    | Nguyễn Anh Thy (Tech Lead) – task E2-T22                                                                 |
| **Scope**    | EPIC 2 – Contextual Filtering & Hard Constraints, as built on `dev` (BE and FE)                          |
| **Contract** | [`api-contract-epic2.md`](api-contract-epic2.md) – endpoints, payloads, error codes, socket events       |
| **Data**     | [`place-data-decision.md`](place-data-decision.md), [`place-seed-scenarios.md`](place-seed-scenarios.md) |

This document explains **how** EPIC 2 is built: the components, the round lifecycle, the realtime flows and the data model. **What** each endpoint and event carries is defined only in the API contract; this file links to it instead of repeating it. Requirement ids are those of Epic 2 Specification v1.1.

---

## 1. Architecture

```mermaid
flowchart TB
  subgraph Browser["Browser (one tab per participant session)"]
    direction TB
    Pages["Pages<br/>Lobby · Criteria · Status · Deck"]
    Boundary["RoomConnectionBoundary<br/>+ ContextBoundary"]
    Watchers["watchLobby · watchContext<br/>(lib/*-realtime.ts)"]
    Stores["zustand stores<br/>lobby · context"]
    Api["api/*.ts<br/>fetch + zod schemas"]
    Session["localStorage<br/>swipeat:session:{CODE}"]
    Pages --> Boundary --> Watchers --> Stores
    Pages --> Api
    Watchers --> Api
    Api --> Session
  end

  subgraph BE["SwipEat-BE – Node.js 24, single instance"]
    direction TB
    Express["Express app<br/>/api/v1 routers"]
    IO["Socket.IO server<br/>rooms: room:{id}, participant:{id}"]
    Modules["Modules<br/>room · lobby · context · deck · place"]
    Job["Expiry job<br/>every 60 s"]
    Express --> Modules
    IO --> Modules
    Job --> Modules
  end

  DB[("PostgreSQL 15<br/>Prisma ORM")]

  Api -- "REST JSON<br/>Bearer participantToken" --> Express
  Watchers <-- "WebSocket<br/>auth.token" --> IO
  Modules --> DB
```

### 1.1 Backend (`SwipEat-BE`)

`src/server.ts` creates one HTTP server shared by Express and Socket.IO, registers the EPIC 2 hook on EPIC 1 membership changes, and starts the expiry job. `src/app.ts` builds the Express app (CORS for `FRONTEND_URL` only, 10 KB JSON limit, `/api/v1` routers, error handler) so tests can import it without listening.

| Module    | Owns                                                                                                | Key files                                                                              |
| --------- | --------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `room`    | Create room, preview, join (EPIC 1)                                                                 | `room.routes.ts`, `room.service.ts`                                                    |
| `lobby`   | Lobby state, leave / Host transfer, Socket.IO gateway, grace timer, connection registry, expiry job | `lobby.gateway.ts`, `lobby.service.ts`, `lobby.events.ts`, `grace-timer.ts`            |
| `context` | Rounds: start, cancel, criteria draft / submit, group status, recovery state                        | `context.service.ts`, `context.state.ts`, `context.validation.ts`, `context.events.ts` |
| `deck`    | Generate / Proceed, the pure ranking engine, deck persistence and deck events                       | `deck.service.ts`, `deck.engine.ts`, `deck.store.prisma.ts`, `deck.events.ts`          |
| `place`   | Place catalog behind the `PlaceProvider` port; demo seed                                            | `place.provider.local-seed.ts`, `place.seed-data.ts`, `place.mapping.ts`               |
| `health`  | `GET /api/v1/health`                                                                                | `health.routes.ts`                                                                     |

Cross-cutting pieces: `common/` (error classes and the `{ error: { code, message, details? } }` handler), `config/` (zod-validated env, domain constants), `lib/` (Prisma client, token hashing).

**Design rules that hold across modules**

- **One lock per room.** Every state change of a round (start, save, submit, cancel, generate) runs in a transaction that first takes `SELECT … FOR UPDATE` on the room row. Concurrent tabs, double clicks and parallel requests are serialized there; unique constraints (§4) are the last line of defence (NFR-05).
- **Events after commit.** Socket events are emitted only after the transaction commits, from `context.events.ts` / `deck.events.ts`. A rolled-back change never reaches a client.
- **Full status, not deltas.** Every status change broadcasts the whole `ContextStatusDto`, built in one place (`buildContextStatus`). Clients replace their copy; there is no client-side merge logic.
- **Privacy by construction.** Criteria values are only read into responses for their owner and into the engine input. Room-wide payloads are built from status fields only (BR-13, NFR-04).
- **Pure engine.** `generateMasterDeck` in `deck.engine.ts` has no I/O: criteria + reference point + candidate places in, ranked deck or `NO_MATCH` out. It is unit-tested against the seed scenarios.
- **Ports for data access.** The generate flow talks to a `DeckStore` port (Prisma adapter `deck.store.prisma.ts`) and to a `PlaceProvider` port (today `LocalSeedProvider`). A real place API can replace the seed without touching the engine (`place-data-decision.md`).
- **EPIC 1 stays the owner of membership.** EPIC 2 subscribes to EPIC 1 membership events (`registerParticipantChangeHook` → `syncContextOnParticipantChange`) instead of changing join / leave / grace logic.

### 1.2 Frontend (`SwipEat-FE`)

React 18 + Vite + TypeScript, React Router 7, zustand stores, zod response schemas, `socket.io-client`, MSW for mock mode (`VITE_USE_MOCK=true`).

| Layer        | Responsibility                                                                                                                                                                                                              |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `routes.tsx` | `/room/:roomCode` is wrapped by `RoomConnectionBoundary` (one Socket.IO connection for the whole room); `criteria`, `status`, `deck` are also wrapped by `ContextBoundary`                                                  |
| Boundaries   | `RoomConnectionBoundary` owns the shared socket (`room-transport.ts`) so route changes swap listeners, not connections. `ContextBoundary` runs `watchContext`, waits for its own recovery and redirects with `contextRoute` |
| Watchers     | `watchLobby` owns membership / presence. `watchContext` is the single owner of EPIC 2 events and of `GET /context/state` recovery (ordered, cancellable, background refresh for presence-only changes)                      |
| Stores       | `stores/lobby.ts` (Lobby snapshot), `stores/context.ts` (round state, own criteria, local draft, conflict, recovering / reconnecting flags)                                                                                 |
| API          | `api/rooms.ts`, `api/context.ts`: typed fetch functions; every response is parsed with zod before it reaches a store                                                                                                        |
| Session      | `participantToken` per room in `localStorage` (`swipeat:session:<CODE>`). Tabs of one browser share the participant identity                                                                                                |

### 1.3 Deployment

| Part     | Target                                                                                                                                                                       | Status (T21)               |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------- |
| FE       | Static hosting on Vercel; `vercel.json` rewrites every path to `index.html` so `/join/:code` and `/room/:code` deep links work                                               | Project exists; CD pending |
| BE       | A host with long-lived WebSocket support (proposal: Render). **Exactly one instance**: Socket.IO rooms and the expiry job live in process memory, there is no shared adapter | Pending                    |
| Database | Managed PostgreSQL 15. `npm run db:deploy` then `npm run db:seed` on a new database                                                                                          | Pending                    |

Required BE env: `DATABASE_URL`, `PORT`, `FRONTEND_URL` (exact FE origin – CORS and share links), `GRACE_PERIOD_SECONDS`. FE env: `VITE_API_URL`, `VITE_USE_MOCK=false`. The `TEAM_SEED` catalog may be loaded on staging (demo / QA) but never on a public or production deployment (BR-41).

---

## 2. Round lifecycle

A room has 0…n rounds; the **active round** is the latest one that is not `CANCELLED`. No active round = Lobby. Contract §3.1 lists what is editable and which Host actions exist in each phase.

```mermaid
stateDiagram-v2
  direction LR
  [*] --> Lobby
  Lobby --> COLLECTING: Host starts<br/>(≥ 3 room participants)
  COLLECTING --> GENERATING: Host generates / proceeds<br/>(≥ 3 submitted, set locked)
  GENERATING --> DECK_READY: deck finalized
  GENERATING --> NO_MATCH: no eligible place
  GENERATING --> COLLECTING: technical failure<br/>(same input may retry)
  NO_MATCH --> COLLECTING: Included Participant edits
  COLLECTING --> CANCELLED: Host cancels
  NO_MATCH --> CANCELLED: Host cancels
  CANCELLED --> Lobby
  DECK_READY --> [*]: EPIC 3 (Review & Swipe)
```

Room expiry or closure ends the round in every phase (BR-38). The grace period never extends the room's lifetime.

The four independent state dimensions (Spec §3.1) and where they live:

| Dimension           | Values                                                            | Stored in                                                               |
| ------------------- | ----------------------------------------------------------------- | ----------------------------------------------------------------------- |
| Round phase         | `COLLECTING`, `GENERATING`, `NO_MATCH`, `DECK_READY`, `CANCELLED` | `rounds.phase`                                                          |
| Criteria status     | `NOT_STARTED`, `DRAFT`, `SUBMITTED`                               | `criteria_records.status` (no row = `NOT_STARTED`)                      |
| Connection status   | `CONNECTED`, `GRACE_PERIOD` (UI "Reconnecting")                   | `participants.connection_status` (EPIC 1)                               |
| Round participation | `ROSTER`, `INCLUDED`, `EXCLUDED`, `WAITING`                       | `round_participants` row + `excluded`; no row = `WAITING` (late joiner) |

`GENERATING` is held only for the duration of one generate request, so a criteria change that arrives meanwhile is rejected with `CRITERIA_LOCKED` instead of being silently ignored.

---

## 3. Realtime flows

Socket.IO handshake: the client connects with `auth: { token }`; the gateway hashes the token, finds the participant and joins two Socket.IO rooms: `room:<roomId>` (room-wide events) and `participant:<participantId>` (private events – own criteria, the deck). Every event below is emitted **after** the database commit.

### 3.1 Start a round and collect criteria

```mermaid
sequenceDiagram
  autonumber
  actor Host
  actor Guest
  participant FE as FE (each tab)
  participant API as BE REST
  participant DB as PostgreSQL
  participant WS as Socket.IO

  Host->>API: POST /rooms/:code/context/start
  API->>DB: lock room row · create round N · roster = room participants
  API-->>Host: 201 ContextStateDto
  API->>WS: context:started { status } → room:{id}
  WS-->>FE: all tabs, roster members route to /criteria, late joiners stay in the Waiting Lobby

  Guest->>API: PUT /context/criteria/me (draft)
  API->>DB: lock room · upsert criteria (roundId, participantId) · version + 1
  API-->>Guest: 200 { criteria: DRAFT }
  API->>WS: criteria:updated → participant:{guest} (other tabs of the same session)
  API->>WS: context:status-changed CRITERIA_SAVED → room:{id} (only if status changed)

  Guest->>API: POST /context/criteria/me/submit
  API->>DB: lock room · validate · save SUBMITTED
  API-->>Guest: 200 { criteria: SUBMITTED }
  API->>WS: context:status-changed CRITERIA_SUBMITTED → room:{id}
  WS-->>FE: everyone replaces the group status (no criteria values)
```

### 3.2 Generate the Master Deck

Generation uses two short transactions around a lock-free compute step, so the room row is never held while the engine runs.

```mermaid
sequenceDiagram
  autonumber
  actor Host
  participant API as BE deck.service
  participant DB as PostgreSQL
  participant ENG as deck.engine (pure)
  participant WS as Socket.IO

  Host->>API: POST /rooms/:code/deck/generate { proceedWithSubmittedOnly? }
  rect rgb(235, 242, 255)
    note over API,DB: tx 1 – revalidate and lock
    API->>DB: SELECT … FOR UPDATE room · check room, Host, phase, counts
    API->>DB: lock Included set (mark pending as excluded) · phase = GENERATING
  end
  API->>WS: deck:generating → room:{id}
  API->>DB: read submitted criteria of Included · candidate places
  API->>ENG: generateMasterDeck(criteria, reference point, places, excludedPlaceIds)
  ENG-->>API: ranked places (≤ 20) or NO_MATCH
  alt places found
    rect rgb(235, 255, 240)
      note over API,DB: tx 2 – finalize
      API->>DB: lock room · re-check ACTIVE / expiresAt / GENERATING
      API->>DB: insert master_decks + deck_places · phase = DECK_READY
    end
    API-->>Host: 201 { deck } ({ deck: null } for a Host outside the round)
    API->>WS: deck:ready { deck } → participant:{id} of each Included Participant
    API->>WS: context:status-changed DECK_READY → room:{id}
  else no eligible place
    API->>DB: phase = NO_MATCH · store input fingerprint
    API-->>Host: 422 NO_MATCHING_PLACES
    API->>WS: deck:no-match { status } → room:{id}
  else technical failure
    API->>DB: roll back · phase = COLLECTING (set and criteria kept)
    API-->>Host: 503 GENERATION_FAILED
    API->>WS: deck:failed → room:{id}
  end
```

A duplicate request while the first one runs gets `409 GENERATION_IN_PROGRESS` (the FE keeps showing "generating"); a duplicate after finalization gets `200` with the same deck. `UNIQUE(round_id)` on `master_decks` guarantees one deck per round even if two requests reach tx 2 (BR-32).

### 3.3 Disconnect, reconnect and recovery

```mermaid
sequenceDiagram
  autonumber
  participant FE as FE tab
  participant WS as Socket.IO gateway
  participant API as BE REST
  participant DB as PostgreSQL
  participant Others as Other tabs

  FE--xWS: connection lost
  WS->>DB: participant → GRACE_PERIOD · start grace timer (GRACE_PERIOD_SECONDS)
  WS-->>Others: lobby:state + context:status-changed PARTICIPANT_DISCONNECTED
  note over FE: banner "Reconnecting…", criteria form disabled, local edits kept

  alt back within the grace period
    FE->>WS: reconnect (same token)
    WS->>DB: participant → CONNECTED · cancel timer
    WS-->>Others: context:status-changed PARTICIPANT_RECONNECTED
    FE->>API: GET /rooms/:code/context/state
    API-->>FE: round, me (inRound, waitingReason), status, myCriteria, deck
    note over FE: contextRoute() picks the screen, same participant, same record
  else grace period expires
    WS->>DB: delete participant (EPIC 1) · EPIC 2 hook updates the round
    WS-->>Others: lobby:state + context:status-changed PARTICIPANT_LEFT
    note over FE: old token → INVALID_SESSION, rejoin = new participant, WAITING
  end
```

`GET /context/state` is the only recovery call: the FE makes it on page load, refresh, socket reconnect and when a tab becomes visible, and it never creates anything (FR-43, NFR-09). Room expiry is handled by the job in `lobby.gateway.ts`: every 60 s it marks past-due `ACTIVE` rooms `EXPIRED`, emits `room:expired`, and deletes rooms that ended more than 7 days ago (cascading to all EPIC 2 data).

---

## 4. Data model

Prisma schema: `prisma/schema.prisma`. Table names are the `@@map` names.

```mermaid
erDiagram
  rooms ||--o{ participants : has
  rooms ||--o{ rounds : has
  rounds ||--o{ round_participants : roster
  participants ||--o{ round_participants : "takes part"
  rounds ||--o{ criteria_records : collects
  participants ||--o{ criteria_records : owns
  rounds ||--o| master_decks : "finalizes at most one"
  master_decks ||--|{ deck_places : "1 to 20 items"
  places ||..o{ deck_places : "copied into (snapshot, no FK)"

  rooms {
    uuid room_id PK
    varchar room_code UK "6 chars, A-Z 0-9"
    float ref_lat
    float ref_lng
    enum status "ACTIVE · CLOSED · EXPIRED"
    int max_participants "10"
    timestamptz expires_at "created_at + 24 h"
  }
  participants {
    uuid participant_id PK
    uuid room_id FK
    varchar nickname
    enum role "HOST · GUEST"
    enum connection_status "CONNECTED · GRACE_PERIOD"
    char session_token_hash UK
    timestamptz joined_at
  }
  rounds {
    uuid round_id PK
    uuid room_id FK
    int round_no "UK with room_id"
    enum phase
    text[] excluded_place_ids "rematch hook"
    text last_no_match_fingerprint
  }
  round_participants {
    uuid round_participant_id PK
    uuid round_id FK
    uuid participant_id FK
    bool excluded "true = excluded at Proceed"
  }
  criteria_records {
    uuid criteria_id PK
    uuid round_id FK
    uuid participant_id FK
    int radius_km
    text budget
    text[] cuisines
    text[] dietary
    text[] allergies
    enum status "DRAFT · SUBMITTED"
    int version
  }
  master_decks {
    uuid deck_id PK
    uuid round_id FK, UK
    int effective_radius_km
    int size
  }
  deck_places {
    uuid deck_place_id PK
    uuid deck_id FK
    int rank "UK with deck_id"
    varchar place_id
    float distance_km
    text metadata_source
  }
  places {
    varchar place_id PK "e.g. seed-hcmut1-001"
    float latitude
    float longitude
    text[] cuisine_tags
    enum price_level "nullable"
    float rating "nullable"
    text[] dietary_support_tags
    text[] allergen_accommodation_tags
    text metadata_source "TEAM_SEED"
  }
```

| Guarantee                                     | Enforced by                                                     | Rule          |
| --------------------------------------------- | --------------------------------------------------------------- | ------------- |
| Round numbers never collide; history is kept  | `UNIQUE(room_id, round_no)`                                     | Spec §8.4     |
| One roster row per person per round           | `UNIQUE(round_id, participant_id)` on `round_participants`      | BR-03         |
| One Criteria Record per participant per round | `UNIQUE(round_id, participant_id)` on `criteria_records`        | BR-12, NFR-05 |
| At most one finalized deck per round          | `UNIQUE(round_id)` on `master_decks`                            | BR-32         |
| Deck order is stable                          | `UNIQUE(deck_id, rank)` on `deck_places`                        | BR-30         |
| Deck never changes when the catalog changes   | `deck_places` copies every Place Card field (no FK to `places`) | Spec §8.3     |
| Ending a room removes all its EPIC 2 data     | `ON DELETE CASCADE` from `rooms` down to `deck_places`          | NFR-08        |

`deck_places` also holds the card fields not drawn above (`name`, `photo_url`, `address`, coordinates, tags, `price_level`, `rating`, `menu_preview`, `menu_url`). Criteria values are stored as text codes; their allowed values are enforced by `context.validation.ts`, not by database enums, so the supported lists can change without a migration.

**Spec v1.1 additions** (contract v0.5.1): `rounds.included_locked_at` marks the locked Included set (no second Proceed, BR-08); `criteria_records.participant_id` is nullable with `ON DELETE SET NULL`, so a departed Included Participant's `SUBMITTED` record stays in the generation snapshot after the lock (BR-37); `deck_places.total_score` stores the ranking score, never returned (Spec §8.3); `places.typical_price_vnd` is the spend per person that `price_level` follows (BR-17).

---

## 5. Where to look next

| Question                                            | Document                                               |
| --------------------------------------------------- | ------------------------------------------------------ |
| Request / response shapes, error codes, check order | [`api-contract-epic2.md`](api-contract-epic2.md) §4–§6 |
| Socket events and who receives them                 | [`api-contract-epic2.md`](api-contract-epic2.md) §8    |
| Ranking rules QA computes expected decks from       | [`api-contract-epic2.md`](api-contract-epic2.md) §7    |
| Place data source, supported values, mapping        | [`place-data-decision.md`](place-data-decision.md)     |
| Seed places and reproducible deck scenarios         | [`place-seed-scenarios.md`](place-seed-scenarios.md)   |
| EPIC 1 conventions, auth, lobby events              | [`api-contract.md`](api-contract.md)                   |
| Running the full stack locally                      | `README.md` of both repositories                       |
