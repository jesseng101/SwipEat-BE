# SwipEat – API Contract (EPIC 2: Contextual Filtering & Hard Constraints)

|              |                                                                                                                                                                 |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Version**  | v0.4.3 – 22 Oct 2026 (draft for review)                                                                                                                         |
| **Owner**    | Nguyễn Anh Thy (Tech Lead) – task E2-T01                                                                                                                        |
| **Scope**    | EPIC 2 – Rounds, personal criteria, group completion, Proceed, Cancel, Master Deck generation, no-match and recovery                                            |
| **Based on** | BA Response of 12 Oct 2026 (baseline for Epic 2 Specification v1.1) – **wins over v1.0 where they differ**; Epic 2 Specification v1.0 (BR, FR, NFR, VE, BD ids) |
| **Extends**  | [`api-contract.md`](api-contract.md) (EPIC 1, v0.2.2) – conventions, auth, error shape, room availability, socket handshake                                     |
| **Data**     | [`place-data-decision.md`](place-data-decision.md) – data source, supported values, Place Card fields, mapping rules                                            |

Same rules as the EPIC 1 contract: FE mocks against it, QA writes expected results from it, BE implements it. **A PR that changes a request/response shape, an error code or a socket event must update this file in the same PR and tell the FE.**

Status marks (✅ merged · 🚧 open PR · ⏳ not built – task id in brackets) work as in EPIC 1. Everything is ⏳ at v0.4.0.

References written as **BA §n** point to the sections of the BA Response.

---

## 1. Conventions

Everything in EPIC 1 §1 applies unchanged: base URL `/api/v1`, JSON camelCase, ISO-8601 UTC timestamps, 10 KB body limit, `Authorization: Bearer <participantToken>`, Socket.IO on the same host.

**Privacy rule (BR-06, NFR-04, BA §12) – applies to every response and event in this document:**

> Criteria **values** (radius, budget, cuisines, dietary, allergies) only ever appear in responses to their **own** Participant: `GET/PUT …/criteria/me`, `POST …/criteria/me/submit`, the `myCriteria` field of `GET …/context/state`, and the `criteria:updated` event sent to that Participant's own sockets. Every other payload – including those received by the Host – carries **status only**. The Master Deck never includes preference scores (WF-04).

---

## 2. Domain constants and supported values

BE `src/config/constants.ts` [🚧 T03]; FE keeps an identical copy (T10). The options endpoint (§6.1) returns the same lists with labels, so the FE can render the form from it.

| Constant                      | Value                                                                                                                                                 | Rule         |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| `MIN_ROUND_PARTICIPANTS`      | 3 – room participants needed to start a round                                                                                                         | BR-02, BD-01 |
| `MIN_SUBMISSIONS_TO_GENERATE` | 3 – submitted current-round participants needed to generate                                                                                           | BA §4, §7    |
| `RADIUS_KM_OPTIONS`           | `1, 3, 5, 10, 15`                                                                                                                                     | BD-04        |
| `BUDGET_OPTIONS`              | `NO_PREFERENCE`, `BUDGET`, `MODERATE`, `PREMIUM`                                                                                                      | BD-05        |
| `CUISINE_OPTIONS`             | `VIETNAMESE`, `CHINESE`, `JAPANESE`, `KOREAN`, `THAI`, `INDIAN`, `ITALIAN`, `AMERICAN`, `FAST_FOOD`, `BBQ_HOTPOT`, `CAFE_DESSERT` (+ `NO_PREFERENCE`) | BA §2.1      |
| `DIETARY_OPTIONS`             | `VEGETARIAN`, `VEGAN`, `HALAL`, `GLUTEN_FREE`                                                                                                         | BA §2.2      |
| `ALLERGY_OPTIONS`             | `MILK`, `EGGS`, `FISH`, `CRUSTACEAN_SHELLFISH`, `TREE_NUTS`, `PEANUTS`, `WHEAT`, `SOY`, `SESAME`                                                      | BA §2.3      |
| `MASTER_DECK_MAX_SIZE`        | 20                                                                                                                                                    | BR-18, BD-12 |

`NO_PREFERENCE` exists only for **budget** and **cuisines**. Dietary and allergies have no "None" value: an empty array means "no constraint" (AC-02.3).

Meaning of every value and how places are matched: [`place-data-decision.md`](place-data-decision.md) §4.

---

## 3. States (BA §11)

Three independent states – never mixed in one field.

### 3.1 Round phase

A room has 0…n rounds (history is kept – BA §17, §19). The **active round** is the latest round of the room whose phase is not `CANCELLED`. No active round = the room is in the **Lobby**.

```
                start (Host, ≥3 in room)          generate (Host, ≥3 submitted, confirm if pending)
  (no round) ──────────────────────────► COLLECTING ─────────────────────────────────► GENERATING ──► DECK_READY ──► EPIC 3
                                          │   ▲   ▲                                          │   │
                                 cancel   │   │   └──────── technical failure ───────────────┘   │ no eligible place
                                 (Host)   │   │                                                  ▼
                                          │   └──── a participant edits / resubmits ────── NO_MATCH
                                          ▼                                                      │ cancel (Host)
                                      CANCELLED ◄────────────────────────────────────────────────┘
```

| Phase        | Criteria editable                                                | Host actions                                    |
| ------------ | ---------------------------------------------------------------- | ----------------------------------------------- |
| `COLLECTING` | yes                                                              | Generate (Proceed), Cancel                      |
| `GENERATING` | no – `CRITERIA_LOCKED`                                           | – (wait)                                        |
| `NO_MATCH`   | yes – any edit moves the round back to `COLLECTING` (§6.5, §6.6) | Cancel (Generate blocked: `CRITERIA_UNCHANGED`) |
| `DECK_READY` | no – `CRITERIA_LOCKED`                                           | – (EPIC 3)                                      |
| `CANCELLED`  | – (no active round)                                              | Start a new round                               |

`GENERATING` is held only during one generate request. It exists so that a criteria change arriving during generation is rejected instead of silently ignored (AC-02.6).

### 3.2 Criteria status (per current-round participant)

`NOT_STARTED → DRAFT → SUBMITTED`

| `criteriaStatus` | When                                                                                                |
| ---------------- | --------------------------------------------------------------------------------------------------- |
| `NOT_STARTED`    | no criteria saved yet                                                                               |
| `DRAFT`          | draft saved, or a submitted record was edited and not resubmitted (AC-02.5). UI label "In Progress" |
| `SUBMITTED`      | valid record submitted                                                                              |

### 3.3 Connection status

Managed by EPIC 1 and reported with EPIC 1 values: `CONNECTED` / `GRACE_PERIOD` (UI label "Reconnecting"). A participant whose grace period ends is deleted from the room (EPIC 1) and therefore leaves the round (BA §11.2 `REMOVED`).

A participant in `GRACE_PERIOD` is still a current-round participant. A submitted record stays valid and counts (BA §7).

### 3.4 Round membership

| Who                                                                      | In the current round?                                            | Can do                                                      |
| ------------------------------------------------------------------------ | ---------------------------------------------------------------- | ----------------------------------------------------------- |
| Room participants present when the round started                         | yes                                                              | criteria, status, deck                                      |
| **Late joiner** – joined the room after the round started (BA §6)        | no                                                               | Lobby / waiting; criteria and deck → `NOT_IN_CURRENT_ROUND` |
| **Excluded** – had not submitted when the Host proceeded (BA §4, AC-P03) | no – for the rest of this round, also after a generation failure | Lobby / waiting; criteria and deck → `NOT_IN_CURRENT_ROUND` |
| Left / timed out (EPIC 1)                                                | no – row deleted                                                 | rejoining = new participant (EPIC 1); waits for next round  |

Late joiners and excluded participants **stay room members and keep their capacity slot** (BA §4, §6). Joining the room is never blocked by a round (no change to EPIC 1 join).

**Host actions follow the room role, not round membership** (BA §5, UC-03 E4 / AC-04.4; §10.2 #9). Start (§6.2), Cancel (§6.3) and Generate (§6.8) check the caller's **current** room role (EPIC 1 `participants.role`, never a snapshot taken at round start). A Host who is not in the current round – a late joiner who became Host by transfer, or a Host excluded at Proceed – can still Proceed / Cancel and never gets `NOT_IN_CURRENT_ROUND` for these actions. Round membership still decides criteria and deck access: such a Host has no criteria and does not receive the deck (BA §6, §16).

### 3.5 Readiness (Host's Generate button)

| Field                  | Value                                                                                                                                                                                                                                            |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `canGenerate`          | `phase = COLLECTING ∧ totalCount ≥ 3 ∧ submittedCount ≥ 3 ∧ ¬sameInputAsLastNoMatch`                                                                                                                                                             |
| `requiresConfirmation` | `canGenerate ∧ pendingCount > 0` – FE shows the Proceed warning (BA §4) before calling §6.8                                                                                                                                                      |
| `blockingReason`       | first that applies: `TOO_FEW_PARTICIPANTS` (`totalCount < 3`) → `NOT_ENOUGH_SUBMISSIONS` (`submittedCount < 3`) → `NO_MATCH_UNCHANGED` (phase `NO_MATCH`, or the submitted set is identical to the one that produced the last no match) → `null` |

`totalCount` = current-round participants, `pendingCount = totalCount − submittedCount`. If fewer than 3 participants remain, the Host's way out is Cancel (§6.3).

---

## 4. Shared data shapes (TypeScript)

BE: `src/modules/context/context.types.ts`. FE copies them into `src/api/types.ts` (EPIC 2 section).

```ts
type RoundPhase = 'COLLECTING' | 'GENERATING' | 'NO_MATCH' | 'DECK_READY' | 'CANCELLED';

type RadiusKm = 1 | 3 | 5 | 10 | 15;
type Budget = 'NO_PREFERENCE' | 'BUDGET' | 'MODERATE' | 'PREMIUM';
type PriceLevel = Exclude<Budget, 'NO_PREFERENCE'>;
type Cuisine =
  | 'VIETNAMESE'
  | 'CHINESE'
  | 'JAPANESE'
  | 'KOREAN'
  | 'THAI'
  | 'INDIAN'
  | 'ITALIAN'
  | 'AMERICAN'
  | 'FAST_FOOD'
  | 'BBQ_HOTPOT'
  | 'CAFE_DESSERT';
type CuisineSelection = Cuisine | 'NO_PREFERENCE';
type Dietary = 'VEGETARIAN' | 'VEGAN' | 'HALAL' | 'GLUTEN_FREE';
type Allergy =
  | 'MILK'
  | 'EGGS'
  | 'FISH'
  | 'CRUSTACEAN_SHELLFISH'
  | 'TREE_NUTS'
  | 'PEANUTS'
  | 'WHEAT'
  | 'SOY'
  | 'SESAME';

// ─── Options (§6.1) ─────────────────────────────────────────
interface OptionDto<T> {
  value: T;
  label: string; // English UI text
}
interface ContextOptionsDto {
  radiusKm: OptionDto<RadiusKm>[];
  budget: OptionDto<Budget>[]; // NO_PREFERENCE first
  cuisines: OptionDto<CuisineSelection>[]; // NO_PREFERENCE first
  dietary: OptionDto<Dietary>[];
  allergies: OptionDto<Allergy>[];
  maxDeckSize: number; // 20
  minParticipants: number; // 3
  minSubmissions: number; // 3
}

// ─── Criteria (own record only, §6.4–6.6) ───────────────────
/** Request body of PUT (draft) and POST submit. */
interface CriteriaInput {
  radiusKm: RadiusKm | null;
  budget: Budget | null;
  cuisines: CuisineSelection[]; // [] = not chosen yet; ["NO_PREFERENCE"] = no preference
  dietary: Dietary[]; // [] = no dietary constraint
  allergies: Allergy[]; // [] = no allergy
}
type CriteriaStatus = 'NOT_STARTED' | 'DRAFT' | 'SUBMITTED';
interface MyCriteriaDto extends CriteriaInput {
  status: Exclude<CriteriaStatus, 'NOT_STARTED'>; // no record = NOT_STARTED
  version: number; // +1 on every save; lets tabs ignore stale events
  submittedAt: string | null; // last successful submit, null while DRAFT
  updatedAt: string;
}

// ─── Group status (status only – never criteria values) ─────
interface RoundParticipantStatusDto {
  participantId: string;
  nickname: string;
  role: 'HOST' | 'GUEST';
  criteriaStatus: CriteriaStatus; // §3.2
  connectionStatus: 'CONNECTED' | 'GRACE_PERIOD'; // §3.3, EPIC 1 values
}
type BlockingReason = 'TOO_FEW_PARTICIPANTS' | 'NOT_ENOUGH_SUBMISSIONS' | 'NO_MATCH_UNCHANGED';
interface RoundDto {
  roundNo: number; // 1, 2, … per room
  phase: RoundPhase;
  startedAt: string;
}
interface ContextStatusDto {
  round: RoundDto;
  participants: RoundParticipantStatusDto[]; // current-round only; Host first, then joinedAt ASC
  totalCount: number;
  submittedCount: number;
  pendingCount: number;
  canGenerate: boolean; // §3.5
  requiresConfirmation: boolean;
  blockingReason: BlockingReason | null;
}

// ─── Master Deck – Place Card snapshot (BA §13) ─────────────
interface DeckPlaceDto {
  rank: number; // 1…20, the order of the deck
  placeId: string;
  name: string;
  photoUrl: string;
  address: string;
  latitude: number;
  longitude: number;
  cuisineTags: Cuisine[];
  priceLevel: PriceLevel | null;
  rating: number | null; // 0.0–5.0
  menuPreview: string; // short text shown on the card
  menuUrl: string | null;
  dietarySupportTags: Dietary[];
  allergenAccommodationTags: Allergy[];
  distanceKm: number; // estimated straight-line distance, 1 decimal (BA §9)
  metadataSource: string; // provenance, e.g. "TEAM_SEED"
}
interface MasterDeckDto {
  roundNo: number;
  generatedAt: string;
  effectiveRadiusKm: RadiusKm; // smallest submitted radius (BR-10)
  size: number; // = places.length, 1…20
  places: DeckPlaceDto[]; // ordered by rank; snapshot – never changes after generation
}

// ─── Recovery (§6.9) ────────────────────────────────────────
type WaitingReason = 'JOINED_DURING_ROUND' | 'NOT_SUBMITTED_WHEN_PROCEEDED';
interface ContextStateDto {
  round: RoundDto | null; // null = Lobby (no round, or the last one was cancelled)
  me: {
    participantId: string;
    role: 'HOST' | 'GUEST';
    inRound: boolean;
    waitingReason: WaitingReason | null; // set when round ≠ null and inRound = false
  };
  status: ContextStatusDto | null; // null when round = null
  myCriteria: MyCriteriaDto | null; // only when inRound and something was saved
  deck: MasterDeckDto | null; // only when inRound and phase = DECK_READY
}

type ContextEventType =
  | 'CRITERIA_SAVED' // draft saved, or submitted record edited → DRAFT
  | 'CRITERIA_SUBMITTED'
  | 'PARTICIPANT_DISCONNECTED'
  | 'PARTICIPANT_RECONNECTED'
  | 'PARTICIPANT_LEFT' // explicit Leave or grace-period timeout; criteria removed
  | 'HOST_CHANGED'
  | 'PENDING_EXCLUDED' // Host proceeded; non-submitted participants left the round
  | 'ROUND_REOPENED' // NO_MATCH → COLLECTING after an edit, or failure → COLLECTING
  | 'DECK_READY'; // sent to the whole room without the deck
```

**Design choice (same as EPIC 1):** every status change broadcasts the **full** `ContextStatusDto` (≤ 10 people). BE builds it in one place after commit (`buildContextStatus`); FE replaces its store. A client whose own `participantId` is not in `status.participants` is not in the round any more → it reloads §6.9 and shows the waiting state.

---

## 5. Errors

Same shape and rules as EPIC 1 §5 (`{ error: { code, message, details? } }`; clients switch on `code`). New codes for EPIC 2:

| HTTP | `code`                    | When                                                                                             | Ref            |
| ---- | ------------------------- | ------------------------------------------------------------------------------------------------ | -------------- |
| 403  | `NOT_HOST`                | Host-only action (start, cancel, generate) called by a Guest. Nothing changes                    | VE-02, AC-C02  |
| 403  | `NOT_IN_CURRENT_ROUND`    | Late joiner or excluded participant calls a criteria or deck action – never for Host actions     | BA §6, AC-P03  |
| 404  | `DECK_NOT_FOUND`          | `GET /deck` before a deck exists                                                                 | –              |
| 409  | `CONTEXT_NOT_STARTED`     | Round action while there is no active round (Lobby, or last round cancelled)                     | –              |
| 409  | `NOT_ENOUGH_PARTICIPANTS` | Start with < 3 room participants, or generate with < 3 current-round participants                | VE-01, VE-09   |
| 409  | `NOT_ENOUGH_SUBMISSIONS`  | Generate with < 3 submitted current-round participants                                           | AC-P02         |
| 409  | `CONFIRMATION_REQUIRED`   | Generate while some participants have not submitted and `proceedWithSubmittedOnly` is not `true` | BA §4          |
| 409  | `DECK_ALREADY_FINALIZED`  | Start while the active round is `DECK_READY`                                                     | UC-01 A5       |
| 409  | `CRITERIA_LOCKED`         | Save / submit while `GENERATING` or `DECK_READY`; cancel while `GENERATING` or `DECK_READY`      | VE-06, AC-02.6 |
| 409  | `CRITERIA_UNCHANGED`      | Generate while `NO_MATCH`, or with exactly the submission set that produced the last no match    | BA §14         |
| 409  | `GENERATION_IN_PROGRESS`  | Generate while the round is `GENERATING` – wait for `deck:*`                                     | BR-21          |
| 422  | `NO_MATCHING_PLACES`      | Generate found no eligible place. No deck saved, round → `NO_MATCH`                              | VE-10, BR-19   |
| 503  | `GENERATION_FAILED`       | Place retrieval / technical failure. Nothing saved, round → `COLLECTING`; retryable              | VE-11, BA §15  |

Reused from EPIC 1: `VALIDATION_ERROR` (VE-03…VE-05), `INVALID_ROOM_CODE`, `INVALID_SESSION`, `NOT_A_PARTICIPANT`, `ROOM_NOT_FOUND`, `ROOM_CLOSED` / `ROOM_EXPIRED` (VE-13), `INTERNAL_ERROR`.

### 5.1 Check order for every authenticated EPIC 2 endpoint

One shared guard (T09) – the same order everywhere so QA can predict the code:

1. `INVALID_ROOM_CODE` (path)
2. `INVALID_SESSION` → `NOT_A_PARTICIPANT` (token)
3. `ROOM_CLOSED` → `ROOM_EXPIRED` (EPIC 1 `assertRoomAvailable`, which checks `expiresAt` itself)
4. `CONTEXT_NOT_STARTED` (endpoints that need a round) → `NOT_IN_CURRENT_ROUND` (only for endpoints that need round membership: criteria §6.4–6.6, deck §6.10 – not for the Host actions §6.3, §6.8, see §3.4)
5. `NOT_HOST` (Host-only endpoints; the caller's current room role)
6. Phase / state checks of the endpoint (`CRITERIA_LOCKED`, `NOT_ENOUGH_SUBMISSIONS`, …)
7. Body validation (`VALIDATION_ERROR`)

Body validation runs last on purpose: when the round is locked, the user must see "locked", not field errors.

### 5.2 Criteria validation – `details[].field` / `rule` (BA §2.4, §10)

`field` is the top-level body key (no array index). FE maps `field` + `rule` to the inline message (NFR-03).

| `field`     | `rule`              | When                                                                            | Draft (PUT) | Submit   |
| ----------- | ------------------- | ------------------------------------------------------------------------------- | ----------- | -------- |
| `radiusKm`  | `required`          | `null` / missing                                                                | –           | ✔ VE-03  |
| `radiusKm`  | `unsupported_value` | not one of `1, 3, 5, 10, 15` (e.g. `2`, `"5"`, `-1`)                            | ✔           | ✔ VE-03  |
| `budget`    | `required`          | `null` / missing                                                                | –           | ✔ VE-04  |
| `budget`    | `unsupported_value` | not a budget code                                                               | ✔           | ✔ VE-04  |
| `cuisines`  | `required`          | empty array                                                                     | –           | ✔ VE-04  |
| `cuisines`  | `unsupported_value` | any element not a cuisine code                                                  | ✔           | ✔ VE-04  |
| `cuisines`  | `contradictory`     | `NO_PREFERENCE` together with a cuisine                                         | ✔           | ✔ BA §10 |
| `dietary`   | `unsupported_value` | any element not a dietary code – free text included                             | ✔           | ✔ VE-05  |
| `allergies` | `unsupported_value` | any element not an allergy code – free text included                            | ✔           | ✔ VE-05  |
| any array   | `duplicate`         | the same value twice in one field                                               | ✔           | ✔ BA §10 |
| any         | `invalid_type`      | wrong JSON type (e.g. `cuisines: "THAI"`); unknown extra keys are also rejected | ✔           | ✔        |

Values are case-sensitive codes; the server does not normalize free text. The array model makes "selected and unselected at once" (BA §10) impossible to send. The FE keeps `NO_PREFERENCE` exclusive in the UI; the server still validates.

All failing fields are reported together (one `details` entry per field, first rule only). `message` is the first entry's message. Example:

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Choose a maximum travel distance.",
    "details": [
      { "field": "radiusKm", "rule": "required" },
      { "field": "allergies", "rule": "unsupported_value" }
    ]
  }
}
```

### 5.3 VE-01…VE-13 → contract

| VE    | Condition                             | API result                                                                                                                                                              | FE (screen)            |
| ----- | ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| VE-01 | Host starts with < 3 participants     | `409 NOT_ENOUGH_PARTICIPANTS` on §6.2; Lobby button already disabled from participant count                                                                             | WF-01 / WF-06          |
| VE-02 | Guest calls Host-only action          | `403 NOT_HOST`, nothing changes                                                                                                                                         | WF-06 toast            |
| VE-03 | Radius missing / invalid              | `400 VALIDATION_ERROR` `radiusKm` `required` \| `unsupported_value`                                                                                                     | WF-02 field error      |
| VE-04 | Unsupported budget / cuisine          | `400 VALIDATION_ERROR` `budget` / `cuisines` `unsupported_value` (also `required`, `contradictory`, `duplicate`)                                                        | WF-02 field error      |
| VE-05 | Unsupported hard-constraint free text | `400 VALIDATION_ERROR` `dietary` / `allergies` `unsupported_value` – never stored                                                                                       | WF-02 field error      |
| VE-06 | Edit after lock                       | `409 CRITERIA_LOCKED`; FE reloads §6.9 and shows the locked state                                                                                                       | WF-06                  |
| VE-07 | Some participants incomplete          | Not a blocker any more (BA §4): with ≥ 3 submitted, `requiresConfirmation = true` and the Host may Proceed; generate without confirmation → `409 CONFIRMATION_REQUIRED` | WF-03                  |
| VE-08 | Participant reconnecting              | `connectionStatus = GRACE_PERIOD`, criteria kept, still counts (no error)                                                                                               | WF-03                  |
| VE-09 | Fewer than three                      | `blockingReason` `TOO_FEW_PARTICIPANTS` / `NOT_ENOUGH_SUBMISSIONS`; generate → `409 NOT_ENOUGH_PARTICIPANTS` / `NOT_ENOUGH_SUBMISSIONS`; Host gets Cancel (§6.3)        | WF-03 / WF-06          |
| VE-10 | No eligible places                    | `422 NO_MATCHING_PLACES` + `deck:no-match`; round `NO_MATCH`; retry blocked until someone edits (`CRITERIA_UNCHANGED`)                                                  | WF-05                  |
| VE-11 | Retrieval / generation failure        | `503 GENERATION_FAILED` + `deck:failed`; nothing saved; round `COLLECTING`; Host can retry                                                                              | WF-04 error            |
| VE-12 | Duplicate generation request          | `200` with the existing deck (no error); concurrent duplicate while running → `409 GENERATION_IN_PROGRESS`                                                              | WF-04                  |
| VE-13 | Room expires / closes                 | `410 ROOM_EXPIRED` / `ROOM_CLOSED` on every endpoint; `room:expired` / `room:closed` events (EPIC 1)                                                                    | WF-06 (EPIC 1 screens) |

---

## 6. REST endpoints

All under `/api/v1`. 🔒 = `Authorization: Bearer <participantToken>` required; check order §5.1.

| #    | Method & path                                         | Who                  | Purpose                        | Task |
| ---- | ----------------------------------------------------- | -------------------- | ------------------------------ | ---- |
| 6.1  | `GET /context/options`                                | public               | Supported values + labels      | T03  |
| 6.2  | `POST /rooms/:roomCode/context/start` 🔒              | Host                 | Start a round                  | T04  |
| 6.3  | `POST /rooms/:roomCode/context/cancel` 🔒             | Host                 | Cancel round, back to Lobby    | T06  |
| 6.4  | `GET /rooms/:roomCode/context/criteria/me` 🔒         | current-round member | My criteria                    | T05  |
| 6.5  | `PUT /rooms/:roomCode/context/criteria/me` 🔒         | current-round member | Save draft                     | T05  |
| 6.6  | `POST /rooms/:roomCode/context/criteria/me/submit` 🔒 | current-round member | Submit                         | T05  |
| 6.7  | `GET /rooms/:roomCode/context/status` 🔒              | any room participant | Group completion status        | T06  |
| 6.8  | `POST /rooms/:roomCode/deck/generate` 🔒              | Host                 | Proceed / generate Master Deck | T08  |
| 6.9  | `GET /rooms/:roomCode/context/state` 🔒               | any room participant | Recover full EPIC 2 state      | T09  |
| 6.10 | `GET /rooms/:roomCode/deck` 🔒                        | current-round member | Get finalized Master Deck      | T08  |

### 6.1 Context options – `GET /api/v1/context/options` 🚧 [T03] (FR-06…FR-10, BA §2)

No auth (static values). Response `200` → `ContextOptionsDto`:

```json
{
  "radiusKm": [
    { "value": 1, "label": "1 km" },
    { "value": 3, "label": "3 km" },
    { "value": 5, "label": "5 km" },
    { "value": 10, "label": "10 km" },
    { "value": 15, "label": "15 km" }
  ],
  "budget": [
    { "value": "NO_PREFERENCE", "label": "No preference" },
    { "value": "BUDGET", "label": "Budget" },
    { "value": "MODERATE", "label": "Moderate" },
    { "value": "PREMIUM", "label": "Premium" }
  ],
  "cuisines": [
    { "value": "NO_PREFERENCE", "label": "No preference" },
    { "value": "VIETNAMESE", "label": "Vietnamese" },
    { "value": "CHINESE", "label": "Chinese" },
    { "value": "JAPANESE", "label": "Japanese" },
    { "value": "KOREAN", "label": "Korean" },
    { "value": "THAI", "label": "Thai" },
    { "value": "INDIAN", "label": "Indian" },
    { "value": "ITALIAN", "label": "Italian" },
    { "value": "AMERICAN", "label": "American" },
    { "value": "FAST_FOOD", "label": "Fast Food" },
    { "value": "BBQ_HOTPOT", "label": "BBQ/Hotpot" },
    { "value": "CAFE_DESSERT", "label": "Café & Dessert" }
  ],
  "dietary": [
    { "value": "VEGETARIAN", "label": "Vegetarian" },
    { "value": "VEGAN", "label": "Vegan" },
    { "value": "HALAL", "label": "Halal" },
    { "value": "GLUTEN_FREE", "label": "Gluten-Free" }
  ],
  "allergies": [
    { "value": "MILK", "label": "Milk" },
    { "value": "EGGS", "label": "Eggs" },
    { "value": "FISH", "label": "Fish" },
    { "value": "CRUSTACEAN_SHELLFISH", "label": "Crustacean Shellfish" },
    { "value": "TREE_NUTS", "label": "Tree Nuts" },
    { "value": "PEANUTS", "label": "Peanuts" },
    { "value": "WHEAT", "label": "Wheat" },
    { "value": "SOY", "label": "Soy" },
    { "value": "SESAME", "label": "Sesame" }
  ],
  "maxDeckSize": 20,
  "minParticipants": 3,
  "minSubmissions": 3
}
```

### 6.2 Start round – `POST /api/v1/rooms/:roomCode/context/start` 🔒 ⏳ [T04] (UC-01, FR-01…FR-04)

Body: none (`{}` accepted).

| Situation                                                                   | Response                                                                               | AC / flow         |
| --------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- | ----------------- |
| No active round, Host, ≥ 3 room participants                                | `201` → `ContextStateDto` (new round, phase `COLLECTING`); broadcast `context:started` | AC-01.1           |
| Active round `COLLECTING` / `GENERATING` / `NO_MATCH`                       | `200` → `ContextStateDto` of the existing round; nothing created or broadcast          | AC-01.4, UC-01 A4 |
| Active round `DECK_READY`                                                   | `409 DECK_ALREADY_FINALIZED`                                                           | UC-01 A5          |
| Guest                                                                       | `403 NOT_HOST`                                                                         | AC-01.3           |
| < 3 room participants (grace period included, as EPIC 1 `participantCount`) | `409 NOT_ENOUGH_PARTICIPANTS`                                                          | AC-01.2           |

Errors (order §5.1): `INVALID_ROOM_CODE`, `INVALID_SESSION`, `NOT_A_PARTICIPANT`, `ROOM_CLOSED`, `ROOM_EXPIRED`, `NOT_HOST`, `DECK_ALREADY_FINALIZED`, `NOT_ENOUGH_PARTICIPANTS`.

Behaviour (NFR-05): one transaction that locks the room row (`SELECT … FOR UPDATE`, like EPIC 1 join), re-reads the active round and the participants, creates round `roundNo = last + 1` with every current room participant as a round participant (BR-03), and `excludedPlaceIds = []` (rematch hook, §7). Two Host tabs clicking at once → one `201`, one `200` with the same round. A join is serialized by the same lock: it lands either before (in the round) or after (late joiner, §3.4).

### 6.3 Cancel round – `POST /api/v1/rooms/:roomCode/context/cancel` 🔒 ⏳ [T06] (BA §5, AC-C01…C03)

Host only. Allowed in `COLLECTING` and `NO_MATCH`. In one transaction: round → `CANCELLED`, every draft and submitted criteria of the round is deleted (not reused – BA §5, NFR-08). Membership does not change; the room stays active. Broadcast `context:cancelled`; everyone (round members and waiting participants) returns to the Lobby. Response `204`.

Errors: guard (§5.1), `NOT_HOST` (AC-C02), `CONTEXT_NOT_STARTED` (no active round – FE treats as success), `CRITERIA_LOCKED` (`GENERATING` / `DECK_READY`).

### 6.4 My criteria – `GET /api/v1/rooms/:roomCode/context/criteria/me` 🔒 ⏳ [T05] (FR-12, AC-03.1)

Response `200` → `{ "criteria": MyCriteriaDto | null }` – `null` when nothing was saved yet. Never returns anybody else's record.

Errors: guard (§5.1) incl. `CONTEXT_NOT_STARTED`, `NOT_IN_CURRENT_ROUND`.

### 6.5 Save draft – `PUT /api/v1/rooms/:roomCode/context/criteria/me` 🔒 ⏳ [T05] (FR-12, FR-14, FR-15, BA §12)

Body: full `CriteriaInput` (PUT replaces the draft – send every field, `null` / `[]` for "not chosen"):

```json
{
  "radiusKm": 3,
  "budget": null,
  "cuisines": ["KOREAN", "JAPANESE"],
  "dietary": [],
  "allergies": ["PEANUTS"]
}
```

Response `200` → `{ "criteria": MyCriteriaDto }` with `status: "DRAFT"`.

- Draft rules: every **provided** value must be supported (§5.2 "Draft" column); missing required values are allowed until submit.
- Upsert on `(roundId, participantId)` – refresh, retries and several tabs always hit the same record (BR-08). The last value confirmed by the server is the one restored (BA §12); `version` increases on every save.
- Saving over a `SUBMITTED` record turns it into `DRAFT` (AC-02.5).
- **In `NO_MATCH`:** the save turns the record into `DRAFT` and moves the round back to `COLLECTING` (BA §14) → `context:status-changed` (`ROUND_REOPENED`).
- **FE:** do not call PUT just because the form was opened – only on Save Draft / debounced autosave after a real change.
- After commit: `criteria:updated` to the caller's other sockets; `context:status-changed` (`CRITERIA_SAVED`) to the room **only if** the status changed (`NOT_STARTED → DRAFT` or `SUBMITTED → DRAFT`).

Errors: guard (§5.1), `CRITERIA_LOCKED`, `VALIDATION_ERROR`.

### 6.6 Submit – `POST /api/v1/rooms/:roomCode/context/criteria/me/submit` 🔒 ⏳ [T05] (FR-11, FR-13, FR-15)

Body: full `CriteriaInput` (the values being submitted – saved and submitted in one step, so no race with a draft from another tab):

```json
{
  "radiusKm": 5,
  "budget": "MODERATE",
  "cuisines": ["NO_PREFERENCE"],
  "dietary": ["VEGETARIAN"],
  "allergies": []
}
```

Response `200` → `{ "criteria": MyCriteriaDto }` with `status: "SUBMITTED"`. Submitting the same values again is fine (still one record – AC-03.3).

- All §5.2 rules apply (AC-02.2; AC-02.3: empty `dietary` / `allergies` are valid).
- **In `NO_MATCH`:** if the values differ from the stored submitted record, the round moves back to `COLLECTING` (`ROUND_REOPENED`). Identical values change nothing and the round stays `NO_MATCH`.
- After commit: `criteria:updated` to own sockets, `context:status-changed` (`CRITERIA_SUBMITTED`) to the room.

Errors: guard (§5.1), `CRITERIA_LOCKED` (AC-02.6), `VALIDATION_ERROR`. Room expired while the form was open → `410 ROOM_EXPIRED` (AC-07.1).

### 6.7 Group status – `GET /api/v1/rooms/:roomCode/context/status` 🔒 ⏳ [T06] (UC-03, FR-16…FR-21)

Any room participant may read it (Guests and waiting participants included – it holds status only). Response `200` → `ContextStatusDto`:

```json
{
  "round": { "roundNo": 1, "phase": "COLLECTING", "startedAt": "2026-10-20T08:00:00.000Z" },
  "participants": [
    {
      "participantId": "8b0c…",
      "nickname": "Thy",
      "role": "HOST",
      "criteriaStatus": "SUBMITTED",
      "connectionStatus": "CONNECTED"
    },
    {
      "participantId": "3f1a…",
      "nickname": "Bảo",
      "role": "GUEST",
      "criteriaStatus": "SUBMITTED",
      "connectionStatus": "CONNECTED"
    },
    {
      "participantId": "c2d4…",
      "nickname": "Vy",
      "role": "GUEST",
      "criteriaStatus": "SUBMITTED",
      "connectionStatus": "GRACE_PERIOD"
    },
    {
      "participantId": "77ab…",
      "nickname": "Huy",
      "role": "GUEST",
      "criteriaStatus": "DRAFT",
      "connectionStatus": "CONNECTED"
    }
  ],
  "totalCount": 4,
  "submittedCount": 3,
  "pendingCount": 1,
  "canGenerate": true,
  "requiresConfirmation": true,
  "blockingReason": null
}
```

Errors: guard (§5.1) incl. `CONTEXT_NOT_STARTED`. Same payload as `context:status-changed`.

### 6.8 Generate Master Deck – `POST /api/v1/rooms/:roomCode/deck/generate` 🔒 🚧 [T07 ✅ engine, T08 API] (UC-04, FR-21…FR-29, BA §4, §14, §15)

Body (optional):

```json
{ "proceedWithSubmittedOnly": true }
```

Send `true` after the Host has confirmed the warning "participants who have not submitted will not take part in this round". Not needed when everybody has submitted.

The body is validated last, after every state check in the table below: a non-boolean `proceedWithSubmittedOnly` or an unknown field gives `400 VALIDATION_ERROR` (`details[].rule` = `invalid_type` / `unknown_field`), but only when no state error applies first (§5.1).

| Situation                                      | Response                                               | Events                                                                         | AC                |
| ---------------------------------------------- | ------------------------------------------------------ | ------------------------------------------------------------------------------ | ----------------- |
| Ready, places found                            | `201` → `{ "deck": MasterDeckDto }`                    | `deck:generating`, then `deck:ready` + `context:status-changed` (`DECK_READY`) | AC-05.1…5, AC-P01 |
| Round already `DECK_READY`                     | `200` → `{ "deck": MasterDeckDto }` – the existing one | none                                                                           | AC-05.6           |
| Round `GENERATING`                             | `409 GENERATION_IN_PROGRESS`                           | (the running request emits)                                                    | BR-21             |
| Round `NO_MATCH`, or same set as last no match | `409 CRITERIA_UNCHANGED`                               | none                                                                           | BA §14            |
| < 3 current-round participants                 | `409 NOT_ENOUGH_PARTICIPANTS`                          | none                                                                           | VE-09             |
| < 3 submitted                                  | `409 NOT_ENOUGH_SUBMISSIONS`                           | none                                                                           | AC-P02            |
| Pending participants, no confirmation          | `409 CONFIRMATION_REQUIRED`                            | none                                                                           | BA §4             |
| No eligible place                              | `422 NO_MATCHING_PLACES`                               | `deck:generating`, then `deck:no-match`                                        | AC-06.1           |
| Technical failure                              | `503 GENERATION_FAILED`                                | `deck:generating`, then `deck:failed`                                          | BA §15            |
| Room expired / closed (also mid-generation)    | `410 ROOM_EXPIRED` / `ROOM_CLOSED`, no deck            | EPIC 1 `room:expired` / `room:closed`                                          | AC-07.2           |

Check order: guard (§5.1), `NOT_HOST`, then the rows above from top to bottom.

**Host outside the current round** (§3.4 – a late joiner who became Host, or a Host excluded at Proceed): the same rows, status codes and events apply, but the body of the two success rows is `{ "deck": null }` – the deck goes only to round participants (BA §6, §16). The FE then shows public status (§6.7, §6.9). Response type: `{ deck: MasterDeckDto | null }`.

Behaviour:

1. **Revalidate & lock (tx 1, row lock on the room):** checks above, in the same order as outside the lock – room `ACTIVE` / `expiresAt` first (§5.1 step 3), so a room that closes between the guard and the lock gives `410`. Mark every non-submitted round participant as **excluded** (`NOT_SUBMITTED_WHEN_PROCEEDED` – AC-P03); they stay in the room. Round → `GENERATING`. Commit; emit `deck:generating` and, if anyone was excluded, `context:status-changed` (`PENDING_EXCLUDED`).
2. **Compute (no tx):** load the submitted criteria of the remaining round participants, the candidate places and `round.excludedPlaceIds`; run the engine (§7).
3. **Finalize (tx 2, row lock on the room):** re-check room `ACTIVE` and `expiresAt` (AC-07.2) and that the round is still `GENERATING`; insert `MasterDeck` + items (`UNIQUE(roundId)` is the last line of defence); round → `DECK_READY`. Commit; emit `deck:ready` to the round participants only and `context:status-changed` (`DECK_READY`) to the room.
4. **No match:** no deck row; round → `NO_MATCH`; criteria stay `SUBMITTED` (no automatic change – AC-06.2); the submission set is fingerprinted so an identical retry is refused (`CRITERIA_UNCHANGED`). Emit `deck:no-match`.
5. **Failure / exception in 2–3:** roll back; round → `COLLECTING`; criteria and exclusions stay as they are, so a retry uses the same submission set (BA §15); emit `deck:failed`; respond `GENERATION_FAILED`.

Exclusions are final for the round: an excluded participant does not come back after a failure or a no match – they wait for the next round.

A participant leaving between step 1 and 3 does not block finalization – the deck uses the criteria read in step 2.

### 6.9 Recover EPIC 2 state – `GET /api/v1/rooms/:roomCode/context/state` 🔒 ⏳ [T09] (FR-33, NFR-09, AC-03.1/03.2)

The one call the FE makes on page load, refresh and socket reconnect, before deciding the screen. Never creates anything. Any room participant may call it.

Response `200` → `ContextStateDto`:

```json
{
  "round": { "roundNo": 1, "phase": "COLLECTING", "startedAt": "…" },
  "me": { "participantId": "77ab…", "role": "GUEST", "inRound": true, "waitingReason": null },
  "status": {
    "round": { "…": "…" },
    "participants": ["…"],
    "totalCount": 4,
    "submittedCount": 3,
    "pendingCount": 1,
    "canGenerate": true,
    "requiresConfirmation": true,
    "blockingReason": null
  },
  "myCriteria": {
    "radiusKm": 3,
    "budget": null,
    "cuisines": ["KOREAN"],
    "dietary": [],
    "allergies": ["PEANUTS"],
    "status": "DRAFT",
    "version": 4,
    "submittedAt": null,
    "updatedAt": "…"
  },
  "deck": null
}
```

Errors: `INVALID_ROOM_CODE`, `INVALID_SESSION`, `NOT_A_PARTICIPANT`, `ROOM_CLOSED`, `ROOM_EXPIRED`.

FE routing from the result:

| Condition                                          | Route / screen                                                                                        |
| -------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `round = null`                                     | `/room/:roomCode` – Lobby                                                                             |
| `me.inRound = false`                               | `/room/:roomCode` – Lobby with waiting banner ("A round is in progress – you will join the next one") |
| `COLLECTING`, `myCriteria?.status !== 'SUBMITTED'` | `/room/:roomCode/criteria`                                                                            |
| `COLLECTING`, submitted                            | `/room/:roomCode/status`                                                                              |
| `GENERATING`                                       | `/room/:roomCode/status` (WF-04 generating)                                                           |
| `NO_MATCH`                                         | `/room/:roomCode/status` (WF-05)                                                                      |
| `DECK_READY`                                       | `/room/:roomCode/deck` → EPIC 3                                                                       |

Exception: a Host with `inRound = false` may open `/room/:roomCode/status` explicitly (public status only) to use Proceed / Cancel (§3.4). Refresh and deep links still follow the table.

### 6.10 Master Deck – `GET /api/v1/rooms/:roomCode/deck` 🔒 🚧 [T08] (AC-05.5, FR-28, BA §13)

Response `200` → `{ "deck": MasterDeckDto }` – byte-for-byte the same for every current-round participant (BR-20, NFR-06).

```json
{
  "deck": {
    "roundNo": 1,
    "generatedAt": "2026-10-20T08:12:00.000Z",
    "effectiveRadiusKm": 3,
    "size": 2,
    "places": [
      {
        "rank": 1,
        "placeId": "seed-hcmut1-014",
        "name": "Cơm Tấm Ba Ghiền",
        "photoUrl": "https://…/seed-hcmut1-014.jpg",
        "address": "84 Đặng Văn Ngữ, Phú Nhuận",
        "latitude": 10.7953,
        "longitude": 106.6719,
        "cuisineTags": ["VIETNAMESE"],
        "priceLevel": "BUDGET",
        "rating": 4.5,
        "menuPreview": "Cơm tấm sườn bì chả · Canh chua · Trà đá",
        "menuUrl": null,
        "dietarySupportTags": [],
        "allergenAccommodationTags": ["PEANUTS", "TREE_NUTS"],
        "distanceKm": 2.8,
        "metadataSource": "TEAM_SEED"
      },
      { "rank": 2, "placeId": "seed-hcmut1-027", "…": "…" }
    ]
  }
}
```

Errors: guard (§5.1) incl. `NOT_IN_CURRENT_ROUND` (late joiners do not receive the deck – BA §16), `DECK_NOT_FOUND`.

### 6.11 EPIC 1 endpoints

**No change** to preview, join, leave, `RoomDto` or `LobbyStateDto`. Joining during a round succeeds and makes a late joiner (§3.4). On Leave / timeout of a current-round participant, the round removes them and their criteria and broadcasts `context:status-changed` (`PARTICIPANT_LEFT`) in addition to EPIC 1 `lobby:state`.

---

## 7. Master Deck engine rules (T07 🚧 – what QA computes expected decks from)

Implemented as the pure function `generateMasterDeck` in `src/modules/deck/deck.engine.ts`; the concrete demo places and criteria sets QA can reproduce are in [`place-seed-scenarios.md`](place-seed-scenarios.md).

Input: submitted criteria of the non-excluded current-round participants, room reference point, candidate places (`place-data-decision.md` §5), `excludedPlaceIds` (empty in EPIC 2; filled by the EPIC 4 rematch – BA §17).

1. Drop places in `excludedPlaceIds`.
2. `effectiveRadiusKm = min(radiusKm)`.
3. Distance: Haversine straight line, earth radius 6 371 000 m, from the room reference point (BA §9). Eligible when `distanceMeters ≤ effectiveRadiusKm × 1000`.
4. Exclude a place if, for **any** participant, a selected dietary value is not in its `dietarySupportTags` (`VEGAN` also satisfies `VEGETARIAN`, not the reverse – §10.2 #10) or a selected allergy is not in its `allergenAccommodationTags`. Missing metadata = not satisfied = excluded. Never relaxed (NFR-07, BA §2.4).
5. `totalScore = Σ participants [budget ≠ NO_PREFERENCE ∧ budget = place.priceLevel] + [cuisines ≠ [NO_PREFERENCE] ∧ cuisines ∩ place.cuisineTags ≠ ∅]`. Missing `priceLevel` → no budget point, never excluded (BA §8).
6. Sort: `totalScore` desc → places with a rating before places without, `rating` desc → `distanceMeters` asc (unrounded) → `placeId` asc (ordinal string compare).
7. Take the first 20 (`MASTER_DECK_MAX_SIZE`). Empty → `NO_MATCHING_PLACES`.
8. Snapshot each item (`DeckPlaceDto`) into the deck rows; `rank` = position, `distanceKm` = `Math.round(distanceMeters / 100) / 10`.

The score is never returned to clients.

---

## 8. Socket.IO

Handshake, rooms and EPIC 1 events are unchanged (EPIC 1 §7). Additionally, on connect every socket joins **`participant:<participantId>`** (EPIC 1 already tracks sockets per participant). EPIC 2 events go to `room:<roomId>` unless stated.

### 8.1 Server → client events ⏳

| Event                    | Payload                                                                                                                 | Sent to                                              | When / FE behaviour                                                                                                                                  | Task |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ---- |
| `context:started`        | `{ status: ContextStatusDto }`                                                                                          | room                                                 | §6.2 created a round. Members in `status.participants` go to `/criteria`; others stay in the Lobby (waiting)                                         | T04  |
| `context:status-changed` | `{ status: ContextStatusDto, lastEvent: { type: ContextEventType, participantId?, nickname?, newHostParticipantId? } }` | room                                                 | Any status change (§4 `ContextEventType`). FE replaces `groupStatus`; if it is no longer in the list → reload §6.9 (waiting)                         | T06  |
| `context:cancelled`      | `{ roundNo: number }`                                                                                                   | room                                                 | Host cancelled (§6.3). FE clears the context store and shows the Lobby (AC-C03)                                                                      | T06  |
| `criteria:updated`       | `{ criteria: MyCriteriaDto }`                                                                                           | `participant:<id>` only                              | Own record changed from another tab. FE replaces the form if `version` is newer (and there are no unsaved edits; otherwise "Updated in another tab") | T05  |
| `deck:generating`        | `{ roundNo: number }`                                                                                                   | room                                                 | Generation started. Round members see WF-04 progress; Host's buttons disabled                                                                        | T08  |
| `deck:ready`             | `{ deck: MasterDeckDto }`                                                                                               | `participant:<id>` of each current-round participant | Deck locked. FE stores it and goes to EPIC 3 automatically – no Host click (BA §16)                                                                  | T08  |
| `deck:no-match`          | `{ status: ContextStatusDto }`                                                                                          | room                                                 | No eligible place (`status.round.phase = NO_MATCH`). FE shows WF-05                                                                                  | T08  |
| `deck:failed`            | `{ roundNo: number, error: { code: 'GENERATION_FAILED', message: string } }`                                            | room                                                 | Technical failure. FE shows WF-04 retryable error; Host may retry                                                                                    | T08  |

`room:closed` / `room:expired` (EPIC 1 §7.2) end every EPIC 2 screen too – FE shows the EPIC 1 terminal screens (FR-32).

**No event ever contains another participant's criteria**, and the deck only goes to round participants. Reviewers check this in T05/T06/T08 PRs (T22).

### 8.2 Client → server

None new. Resync after reconnect = `GET /context/state` (§6.9); EPIC 1 `lobby:sync` stays for the Lobby.

### 8.3 Disconnect, grace period, Host change during a round (BR-13, FR-17…FR-19, BA §7)

EPIC 1 §7.4–7.5 run unchanged; EPIC 2 only adds a broadcast:

| EPIC 1 event                                 | Active round                                                                                                                                 |
| -------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `PARTICIPANT_DISCONNECTED`                   | `connectionStatus = GRACE_PERIOD`; criteria kept; `context:status-changed`                                                                   |
| `PARTICIPANT_RECONNECTED`                    | back to `CONNECTED`, same membership and criteria (AC-03.2); `context:status-changed`                                                        |
| `PARTICIPANT_LEFT` / `PARTICIPANT_TIMED_OUT` | participant and criteria removed from the round; readiness recalculated; `context:status-changed` (`PARTICIPANT_LEFT`) (AC-04.3)             |
| `HOST_CHANGED`                               | `context:status-changed` (`HOST_CHANGED`, `newHostParticipantId`) – the new Host gets Proceed/Cancel; round and criteria unchanged (AC-04.4) |

No deadline and no automatic removal other than the EPIC 1 grace period (BA B3). In `DECK_READY` membership changes do not touch the deck (BR-20).

### 8.4 Room closed / expired (BR-22, FR-32, NFR-08)

EPIC 1 close and expiry stay as they are. Rounds, criteria and decks are room-scoped and **cascade-deleted with the room** (T02). A generation running when the room expires fails its step-3 re-check → `410`, no deck (AC-07.2).

---

## 9. FE routes (EPIC 2)

| Route                      | Screen                                                                        | Calls                       |
| -------------------------- | ----------------------------------------------------------------------------- | --------------------------- |
| `/room/:roomCode`          | Lobby + Start (WF-01); waiting banner for late joiners / excluded             | EPIC 1 + 6.9, 6.2           |
| `/room/:roomCode/criteria` | Personal criteria form (WF-02)                                                | 6.1, 6.9 (or 6.4), 6.5, 6.6 |
| `/room/:roomCode/status`   | Group status + Proceed / Cancel (WF-03), generating (WF-04), no match (WF-05) | 6.7, 6.8, 6.3               |
| `/room/:roomCode/deck`     | Deck ready → EPIC 3                                                           | 6.10                        |

Every EPIC 2 route calls 6.9 on load and redirects according to the §6.9 table, so a deep link or refresh always lands on the right screen.

---

## 10. Decisions

### 10.1 From the BA Response (12 Oct 2026)

| BA     | Decision                                                                               | Where            |
| ------ | -------------------------------------------------------------------------------------- | ---------------- |
| B1, §2 | Fixed cuisine (11), dietary (4) and allergy (9) values                                 | §2, §6.1         |
| B2, §3 | Team-managed seed dataset                                                              | data doc         |
| B3, §4 | Proceed with ≥ 3 submitted, Host confirms, non-submitted excluded but stay in the room | §3.4, §3.5, §6.8 |
| B4, §5 | Cancel Round in `COLLECTING` / `NO_MATCH`                                              | §6.3             |
| B5, §6 | Late joiners enter the room and wait; `NOT_IN_CURRENT_ROUND`                           | §3.4, §6.11      |
| §11    | Separate round phase, criteria status, connection status                               | §3               |
| §13    | Place Card snapshot fields                                                             | §4, §6.10        |
| §14    | `NO_MATCH` phase; no retry with unchanged input                                        | §6.5, §6.6, §6.8 |
| §16    | Deck goes to round participants only; automatic move to EPIC 3                         | §8.1             |
| §17    | `excludedPlaceIds` rematch hook; round history kept                                    | §6.2, §7         |

### 10.2 Technical decisions (Tech Lead)

| #   | Topic                    | Decision                                                                                                                                                                                                      |
| --- | ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Dietary / allergy "none" | No `NONE` value – an empty array means no constraint (AC-02.3)                                                                                                                                                |
| 2   | Exclusions after failure | Participants excluded at Proceed stay excluded for the round, also after a failure or a no match (same submission set – BA §15)                                                                               |
| 3   | Connection status values | Reuse EPIC 1 `CONNECTED` / `GRACE_PERIOD`; UI shows "Reconnecting"                                                                                                                                            |
| 4   | Multiple tabs            | Last write wins on the single record; other tabs informed by `criteria:updated`                                                                                                                               |
| 5   | Submit body              | Submit sends the values (save + submit in one call)                                                                                                                                                           |
| 6   | Unchanged-input check    | Fingerprint of the submitted set at no match; an identical set → `CRITERIA_UNCHANGED`                                                                                                                         |
| 7   | Cancelled criteria       | Deleted (not kept, not reused – BA §5, NFR-08)                                                                                                                                                                |
| 8   | Distance                 | Haversine metres for filtering and sorting; `distanceKm` rounded to 0.1 km for display                                                                                                                        |
| 9   | Host outside the round   | Host actions follow the current room role, deck access follows round membership; Generate returns `{ deck: null }` to such a Host (§3.4, §6.8 – BA §5, §6, §16, AC-04.4)                                      |
| 10  | `VEGAN` and `VEGETARIAN` | A `VEGAN` tag also satisfies a `VEGETARIAN` requirement, never the reverse (§7 rule 4) – it can never admit a place that breaks the constraint                                                                |
| 11  | Effective radius         | The smallest submitted radius wins. The 8 km in AC-05.1 is not a supported radius and is read as an example only; QA uses the 5 / 3 / 10 km scenario in `place-seed-scenarios.md`                             |
| 12  | Demo seed data           | The seed's dietary / allergen tags are invented: dev, demo and QA only, never seeded into a public or production deployment. The FE shows a demo-data notice on the deck while `metadataSource = "TEAM_SEED"` |

Decisions 9–12 (v0.4.2) interpret the BA Response where it is silent. They are recorded here as required by BA §21, so the BA can confirm or override them in Epic 2 Specification v1.1.

### 10.3 Still open (to the BA)

| #   | Question                                                                                |
| --- | --------------------------------------------------------------------------------------- |
| 1   | Budget bands used to curate seed `priceLevel`: < 60k / 60–150k / > 150k VND per person. |

---

## 11. Changelog

| Version | Date       | Change                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ------- | ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0.3.0   | 2026-10-13 | Initial EPIC 2 contract (E2-T01) – draft for team review                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| 0.4.0   | 2026-10-13 | Aligned with the BA Response of 12 Oct: new supported values; round phases `COLLECTING/GENERATING/NO_MATCH/DECK_READY/CANCELLED`; separate criteria and connection status; Proceed with submitted participants (`proceedWithSubmittedOnly`, `NOT_ENOUGH_SUBMISSIONS`, `CONFIRMATION_REQUIRED`); late joiners allowed (`ROUND_IN_PROGRESS` removed, `NOT_ROUND_MEMBER` → `NOT_IN_CURRENT_ROUND`); `NO_MATCH` with `CRITERIA_UNCHANGED`; Cancel in `NO_MATCH`; Place Card snapshot; deck only to round participants; `excludedPlaceIds`; missing rating sorts last. |
| 0.4.1   | 2026-10-19 | E2-T03 / E2-T07 implementation (no shape change): `GET /context/options` and the engine marked 🚧; `places` table, `PlaceProvider` and demo seed added; seed scenarios documented in `place-seed-scenarios.md`.                                                                                                                                                                                                                                                                                                                                                   |
| 0.4.2   | 2026-10-21 | Tech Lead decisions §10.2 #9–12. Host actions (start, cancel, generate) follow the current room role and never return `NOT_IN_CURRENT_ROUND` (§3.4, §5, §5.1); Generate returns `{ deck: null }` to a Host outside the round (**FE: generate response schema must accept `deck: null`**); room availability re-checked first inside the generate lock (§6.8); a Host outside the round may open `/status` (§6.9). `VEGAN` ⊇ `VEGETARIAN` and effective-radius reading recorded; open question 1 (8 km) closed; demo-seed usage rule.                              |
| 0.4.3   | 2026-10-22 | E2-T08 / E2-T16 implementation (no shape change): `POST /deck/generate` and `GET /deck` marked 🚧; generate runs as two transactions on the room row lock, emits `deck:generating`, `deck:ready`, `deck:no-match`, `deck:failed` and the matching `context:status-changed` events.                                                                                                                                                                                                                                                                                |
