# SwipEat – API Contract (EPIC 2: Contextual Filtering & Hard Constraints)

|              |                                                                                                                              |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------- |
| **Version**  | v0.5.3 – 17 Nov 2026                                                                                                         |
| **Owner**    | Nguyễn Anh Thy (Tech Lead) – task E2-T01                                                                                     |
| **Scope**    | EPIC 2 – Rounds, personal criteria, group completion, Proceed, Cancel, Master Deck generation, no-match and recovery         |
| **Based on** | Epic 2 Requirement Specification **v1.1** (Final – BA Approved, 23 Oct 2026). It replaces v1.0 and the BA Response of 12 Oct |
| **Extends**  | [`api-contract.md`](api-contract.md) (EPIC 1, v0.2.3) – conventions, auth, error shape, room availability, socket handshake  |
| **Data**     | [`place-data-decision.md`](place-data-decision.md) – data source, supported values, Place Card fields, mapping rules         |

Same rules as the EPIC 1 contract: FE mocks against it, QA writes expected results from it, BE implements it. **A PR that changes a request/response shape, an error code or a socket event must update this file in the same PR and tell the FE.**

Status marks (✅ merged · 🚧 open PR · ⏳ not built – task id in brackets) work as in EPIC 1. All endpoints and events are built, and the Spec v1.1 behaviours added in v0.5.0 are implemented as of v0.5.1 (§11).

Requirement ids (`US-`, `AC-`, `BR-`, `FR-`, `NFR-`, `VE-`, `BD-`, `UC-`, `WF-`) are the ids of Spec v1.1. **Spec §n** points to a section of Spec v1.1. The ids of v1.0 and the BA Response are no longer used.

---

## 1. Conventions

Everything in EPIC 1 §1 applies unchanged: base URL `/api/v1`, JSON camelCase, ISO-8601 UTC timestamps, 10 KB body limit, `Authorization: Bearer <participantToken>`, Socket.IO on the same host.

**Privacy rule (BR-13, NFR-04, BD-12) – applies to every response and event in this document:**

> Criteria **values** (radius, budget, cuisines, dietary, allergies) only ever appear in responses to their **own** Participant: `GET/PUT …/criteria/me`, `POST …/criteria/me/submit`, the `myCriteria` field of `GET …/context/state`, and the `criteria:updated` event sent to that Participant's own sockets. Every other payload – including those received by the Host – carries **status only**. The Master Deck never includes preference scores: the score is stored with the deck (Spec §8.3) but never sent to a client.

---

## 2. Domain constants and supported values

BE `src/config/constants.ts` ✅ [T03]; FE keeps an identical copy (T10). The options endpoint (§6.1) returns the same lists with labels, so the FE can render the form from it.

| Constant                      | Value                                                                                                                                                 | Rule         |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| `MIN_ROUND_PARTICIPANTS`      | 3 – room participants needed to start a round                                                                                                         | BR-02, FR-03 |
| `MIN_SUBMISSIONS_TO_GENERATE` | 3 – submitted Included Participants needed to generate                                                                                                | BR-06, BD-01 |
| `RADIUS_KM_OPTIONS`           | `1, 3, 5, 10, 15`                                                                                                                                     | BR-16, BD-05 |
| `BUDGET_OPTIONS`              | `NO_PREFERENCE`, `BUDGET`, `MODERATE`, `PREMIUM`                                                                                                      | BR-17, BD-07 |
| `CUISINE_OPTIONS`             | `VIETNAMESE`, `CHINESE`, `JAPANESE`, `KOREAN`, `THAI`, `INDIAN`, `ITALIAN`, `AMERICAN`, `FAST_FOOD`, `BBQ_HOTPOT`, `CAFE_DESSERT` (+ `NO_PREFERENCE`) | BR-18, BD-08 |
| `DIETARY_OPTIONS`             | `VEGETARIAN`, `VEGAN`, `HALAL`, `GLUTEN_FREE`                                                                                                         | BR-19, BD-09 |
| `ALLERGY_OPTIONS`             | `MILK`, `EGGS`, `FISH`, `CRUSTACEAN_SHELLFISH`, `TREE_NUTS`, `PEANUTS`, `WHEAT`, `SOY`, `SESAME`                                                      | BR-20, BD-10 |
| `MASTER_DECK_MAX_SIZE`        | 20                                                                                                                                                    | BR-31, BD-16 |

`NO_PREFERENCE` exists only for **budget** and **cuisines**. Dietary and allergies have no `NONE` value: an empty array means "no constraint" (BR-21, AC-02.3, BD-11). If the UI shows a label such as "No restrictions", choosing it sends `[]` – never a `NONE` string (AC-02.4, VE-07).

Budget categories (BR-17, BD-07), per person: `BUDGET` < 60,000 VND · `MODERATE` 60,000–150,000 VND (both ends inclusive) · `PREMIUM` > 150,000 VND. The bands decide a place's `priceLevel` in the catalog (`place-data-decision.md` §4); the API only carries the category.

Meaning of every value and how places are matched: [`place-data-decision.md`](place-data-decision.md) §4.

---

## 3. States (Spec §3.1)

Four independent state dimensions – never mixed in one field.

### 3.1 Round phase

<<<<<<< Updated upstream
A room has 0…n rounds (history is kept – Spec §8.4, BR-40). The **active round** is the latest round of the room whose phase is not `CANCELLED`. No active round = the room is in the **Lobby**.
=======
A room has 0…n rounds (history is kept – BA §17, §19). The **latest round** is the one with the highest `roundNo`. The **blocking active round** is the latest round while its phase is not terminal (`RESOLVED`, `NO_POSITIVE`, `CANCELLED` are terminal – EPIC 4). No blocking active round = a new round may start; the room is in the **Lobby** when there is no round or the latest one is `CANCELLED`. The phase enum now has 10 values (`VOTING`, `FINALIZING`, `TIE_ROULETTE`, `RESOLVED`, `NO_POSITIVE` added by EPIC 4) – see [`api-contract-epic4.md`](api-contract-epic4.md) §2, §2.1. *(Changed in EPIC 4 v0.1, E4-T01: this replaces "active round = latest round not `CANCELLED`".)*
>>>>>>> Stashed changes

```
                start (Host, ≥3 in room)          generate (Host, ≥3 submitted, confirm if pending)
  (no round) ──────────────────────────► COLLECTING ─────────────────────────────────► GENERATING ──► DECK_READY ──► EPIC 3
                                          │   ▲   ▲                                          │   │
                                 cancel   │   │   └──────── technical failure ───────────────┘   │ no eligible place
                                 (Host)   │   │                                                  ▼
                                          │   └──── an Included Participant edits ──────── NO_MATCH
                                          ▼                                                      │ cancel (Host)
                                      CANCELLED ◄────────────────────────────────────────────────┘
```

Transitions follow Spec §3.2. Room expiry or closure ends the round in any phase (BR-38).

| Phase        | Criteria editable                                                               | Host actions                                    |
| ------------ | ------------------------------------------------------------------------------- | ----------------------------------------------- |
| `COLLECTING` | yes                                                                             | Generate / Proceed, Cancel                      |
| `GENERATING` | no – `CRITERIA_LOCKED`                                                          | – (wait)                                        |
| `NO_MATCH`   | yes, Included Participants only – any edit moves the round back to `COLLECTING` | Cancel (Generate blocked: `CRITERIA_UNCHANGED`) |
| `DECK_READY` | no – `CRITERIA_LOCKED`                                                          | – (EPIC 3)                                      |
| `CANCELLED`  | – (no active round)                                                             | Start a new round                               |

`GENERATING` is held only during one generate request. It exists so that a criteria change arriving during generation is rejected instead of silently ignored (BR-15, VE-08).

### 3.2 Criteria status (per round participant)

`NOT_STARTED → DRAFT → SUBMITTED` (BR-14)

| `criteriaStatus` | When                                                                                                     |
| ---------------- | -------------------------------------------------------------------------------------------------------- |
| `NOT_STARTED`    | no criteria saved yet                                                                                    |
| `DRAFT`          | draft saved, or a submitted record was edited and not resubmitted (BR-14, FR-17). UI label "In Progress" |
| `SUBMITTED`      | valid record submitted                                                                                   |

### 3.3 Connection status

Managed by EPIC 1 and reported with EPIC 1 values: `CONNECTED` / `GRACE_PERIOD` (UI label "Reconnecting" – BR-36). A participant whose grace period ends is deleted from the room (EPIC 1): Spec §3.1 "removed membership".

A participant in `GRACE_PERIOD` keeps membership, round participation and criteria. A submitted record stays valid and counts (BR-36, AC-04.5, VE-09).

### 3.4 Round participation

Spec §3.1 values, as returned in `me.participation` (§4, §6.9):

| `participation` | Who                                                                                                           | Can do                                                      |
| --------------- | ------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| `ROSTER`        | Room participant captured in the Round Roster when the round started (BR-03, FR-04), before the set is locked | criteria, status                                            |
| `INCLUDED`      | Roster member that was submitted when the Included Participant Set was locked (BR-08, FR-26)                  | criteria (only after `NO_MATCH` / failure), status, deck    |
| `EXCLUDED`      | Roster member that was not submitted when the Host proceeded (BR-07, FR-26)                                   | Lobby / waiting; criteria and deck → `NOT_IN_CURRENT_ROUND` |
| `WAITING`       | **Late joiner** – joined the room after the round started (BR-03, BR-04, FR-22)                               | Lobby / waiting; criteria and deck → `NOT_IN_CURRENT_ROUND` |

`inRound = participation ∈ {ROSTER, INCLUDED}`. A participant who leaves or times out (EPIC 1) is no longer a room member: rejoining creates a new participant who is `WAITING` (EPIC 1).

The **Included Participant Set is locked** by the first generate request that passes its checks (§6.8 step 1). From then on it never changes for the round (BR-08, BD-19): excluded participants stay excluded after a Generation Failure or a No Match (AC-07.4, AC-08.2), and a later generate never excludes anyone else (§6.8). Before the lock every roster member is `ROSTER`; at the lock each becomes `INCLUDED` or `EXCLUDED`.

Excluded and waiting participants **stay room members and keep their capacity slot** (BR-04, BD-04). Joining the room is never blocked by a round (no change to EPIC 1 join).

**Host actions follow the room role, not round participation** (BR-05, FR-27, US-05, BD-03). Start (§6.2), Cancel (§6.3) and Generate (§6.8) check the caller's **current** room role (EPIC 1 `participants.role`, never a snapshot taken at round start). A Host who is not in the round – a late joiner who became Host by transfer, or a Host excluded at Proceed – can still Proceed / Cancel and never gets `NOT_IN_CURRENT_ROUND` for these actions (AC-05.1, UC-03). Round participation still decides criteria and deck access: such a Host has no criteria and does not receive the deck (AC-05.2, FR-36, VE-16). A Host transfer never changes round participation (AC-05.3).

### 3.5 Readiness (Host's Generate / Proceed buttons)

| Field                  | Value                                                                                                                                                                                                                                                                                                               |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `canGenerate`          | `phase = COLLECTING ∧ totalCount ≥ 3 ∧ submittedCount ≥ 3 ∧ ¬(setLocked ∧ pendingCount > 0) ∧ ¬sameInputAsLastNoMatch`                                                                                                                                                                                              |
| `requiresConfirmation` | `canGenerate ∧ pendingCount > 0` – only possible before the lock. `false`: Host sees **Generate** (FR-23). `true`: Host sees **Proceed with submitted Participants** and the WF-04 confirmation (FR-24, FR-25)                                                                                                      |
| `blockingReason`       | first that applies: `TOO_FEW_PARTICIPANTS` (`totalCount < 3`) → `NOT_ENOUGH_SUBMISSIONS` (`submittedCount < 3`, or the set is locked and an Included Participant is not submitted) → `NO_MATCH_UNCHANGED` (phase `NO_MATCH`, or the submitted set is identical to the one that produced the last no match) → `null` |

`totalCount` = round participants (roster before the lock, Included Participants after it), `pendingCount = totalCount − submittedCount`. If fewer than 3 possible submissions remain, generation is unavailable and the Host's way out is Cancel (BR-37, §6.3).

The pending participants named in the Proceed confirmation (FR-25) are the entries of `status.participants` whose `criteriaStatus ≠ SUBMITTED` – no extra field is needed.

The `setLocked ∧ pendingCount > 0` term (v0.5.0, built in v0.5.1) follows BR-08, BR-34 and the UC-04 precondition "all included criteria submitted". `setLocked` = `rounds.included_locked_at` is set.

---

## 4. Shared data shapes (TypeScript)

BE: `src/modules/context/context.types.ts`. FE copies them into `src/api/types.ts` (EPIC 2 section).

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
  roundId: string;
  roundNo: number; // 1, 2, … per room
  phase: RoundPhase;
  startedAt: string;
  previousRoundId?: string | null;
  roomStateVersion: number;
}
interface ContextStatusDto {
  round: RoundDto;
  participants: RoundParticipantStatusDto[]; // round participants only; Host first, then joinedAt ASC
  totalCount: number;
  submittedCount: number;
  pendingCount: number;
  canGenerate: boolean; // §3.5
  requiresConfirmation: boolean;
  blockingReason: BlockingReason | null;
}

// ─── Master Deck – Place Card snapshot (Spec §8.2) ──────────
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
  distanceKm: number; // estimated straight-line distance, 1 decimal (BR-26, BD-06)
  metadataSource: string; // provenance, e.g. "TEAM_SEED" (FR-47)
}
interface MasterDeckDto {
  roundNo: number;
  generatedAt: string;
  effectiveRadiusKm: RadiusKm; // smallest radius of the Included Participants (BR-16, FR-30)
  size: number; // = places.length, 1…20
  places: DeckPlaceDto[]; // ordered by rank; snapshot – never changes after generation
}

// ─── Recovery (§6.9) ────────────────────────────────────────
type RoundParticipation = 'ROSTER' | 'INCLUDED' | 'EXCLUDED' | 'WAITING'; // §3.4
type WaitingReason = 'JOINED_DURING_ROUND' | 'NOT_SUBMITTED_WHEN_PROCEEDED';
interface ContextStateDto {
  round: RoundDto | null; // null = Lobby (no round, or the last one was cancelled)
  me: {
    participantId: string;
    role: 'HOST' | 'GUEST';
    inRound: boolean; // participation ∈ {ROSTER, INCLUDED}
    participation: RoundParticipation | null; // null when round = null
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
  | 'PARTICIPANT_LEFT' // explicit Leave or grace-period timeout (§8.3)
  | 'HOST_CHANGED'
  | 'PENDING_EXCLUDED' // Host proceeded; non-submitted participants left the round
  | 'ROUND_REOPENED' // NO_MATCH → COLLECTING after an edit, or failure → COLLECTING
  | 'DECK_READY'; // sent to the whole room without the deck
```

**Design choice (same as EPIC 1):** every status change broadcasts the **full** `ContextStatusDto` (≤ 10 people). BE builds it in one place after commit (`buildContextStatus`); FE replaces its store. A client whose own `participantId` is not in `status.participants` is not in the round any more → it reloads §6.9 and shows the waiting state (WF-07).

`me.participation` (v0.5.0) is additive: clients that only read `inRound` and `waitingReason` keep working.

---

## 5. Errors

Same shape and rules as EPIC 1 §5 (`{ error: { code, message, details? } }`; clients switch on `code`). New codes for EPIC 2:

| HTTP | `code`                    | When                                                                                                                                                                                                                                             | Ref                            |
| ---- | ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------ |
| 403  | `NOT_HOST`                | Host-only action (start, cancel, generate) called by a Guest. Nothing changes                                                                                                                                                                    | VE-03, VE-17, AC-01.3, AC-09.2 |
| 403  | `NOT_IN_CURRENT_ROUND`    | Waiting or excluded participant calls a criteria or deck action – never for Host actions                                                                                                                                                         | VE-10, VE-11, AC-07.4, AC-10.2 |
| 404  | `DECK_NOT_FOUND`          | `GET /deck` before a deck exists                                                                                                                                                                                                                 | –                              |
| 409  | `CONTEXT_NOT_STARTED`     | Round action while there is no active round (Lobby, or last round cancelled)                                                                                                                                                                     | –                              |
| 409  | `NOT_ENOUGH_PARTICIPANTS` | Start with < 3 room participants, or generate with < 3 round participants                                                                                                                                                                        | VE-01, AC-01.2, BR-37          |
| 409  | `NOT_ENOUGH_SUBMISSIONS`  | Generate with < 3 submitted round participants, or – once the Included set is locked – while an Included Participant is not submitted                                                                                                            | VE-02, AC-04.4, BR-06, BR-34   |
| 409  | `CONFIRMATION_REQUIRED`   | Generate while some roster members have not submitted and `proceedWithSubmittedOnly` is not `true`                                                                                                                                               | FR-25, AC-04.3                 |
| 409  | `DECK_ALREADY_FINALIZED`  | Start while the active round is `DECK_READY`, `VOTING`, `FINALIZING`, `TIE_ROULETTE`                                                                                                                                                             | BR-32, FR-03                   |
| 409  | `REMATCH_REQUIRED`        | Plain Start while the latest round is `RESOLVED` or `NO_POSITIVE` (Host must use Rematch)                                                                                                                                                        | BR-22, FR-25                   |
| 409  | `CRITERIA_LOCKED`         | Save / submit while `GENERATING` or `DECK_READY`; cancel while `GENERATING` or `DECK_READY` (cancel in `VOTING`, `FINALIZING` or `TIE_ROULETTE` is `INVALID_PHASE`: use Abandon Voting)                                                          | VE-08, VE-18, BR-15, AC-09.3   |
| 409  | `CRITERIA_UNCHANGED`      | Generate while `NO_MATCH`, or with the same submitted values from the same Participants as the last no match (a reverted edit counts as unchanged)                                                                                               | VE-13, FR-40, AC-07.3          |
| 409  | `GENERATION_IN_PROGRESS`  | Generate while the round is `GENERATING` – wait for `deck:*`. **Not a failure** (see below)                                                                                                                                                      | VE-15, BR-32, FR-37            |
| 422  | `NO_MATCHING_PLACES`      | Generate found no eligible place. No deck saved, round → `NO_MATCH`                                                                                                                                                                              | VE-12, BR-33, AC-07.1          |
| 503  | `GENERATION_FAILED`       | Place retrieval / technical failure. Nothing saved, round → `COLLECTING`; retryable with the same input                                                                                                                                          | VE-14, BR-35, AC-08.1          |
| 503  | `CATALOG_UNAVAILABLE`     | The `places` table has no rows at all (not merely none inside the search area), e.g. a deployment without the place catalog. Nothing saved, **no No Match fingerprint**, round → `COLLECTING`; retryable with the same input once data is loaded | Ops / deployment, AC-08.1      |

Reused from EPIC 1: `VALIDATION_ERROR` (VE-04…VE-07), `INVALID_ROOM_CODE`, `INVALID_SESSION`, `NOT_A_PARTICIPANT`, `ROOM_NOT_FOUND`, `ROOM_CLOSED` / `ROOM_EXPIRED` (VE-19), `INTERNAL_ERROR`.

**`GENERATION_IN_PROGRESS` and VE-15.** VE-15 asks a duplicate generation request to "return the existing operation outcome or deck". A duplicate that arrives after the deck is finalized gets `200` with that deck (§6.8). A duplicate that arrives while the first request is still running gets `409 GENERATION_IN_PROGRESS`: the outcome does not exist yet, and the running request will publish it through `deck:ready` / `deck:no-match` / `deck:failed`. **FE (T10, T14):** treat this code as "the deck is being generated" – keep the WF-05 generating state, show no error, and wait for the event (or reload §6.9). Together this meets VE-15 and FR-37 without a second deck.

### 5.1 Check order for every authenticated EPIC 2 endpoint

One shared guard (T09) – the same order everywhere so QA can predict the code:

1. `INVALID_ROOM_CODE` (path)
2. `INVALID_SESSION` → `NOT_A_PARTICIPANT` (token)
3. `ROOM_CLOSED` → `ROOM_EXPIRED` (EPIC 1 `assertRoomAvailable`, which checks `expiresAt` itself)
4. `CONTEXT_NOT_STARTED` (endpoints that need a round) → `NOT_IN_CURRENT_ROUND` (only for endpoints that need round participation: criteria §6.4–6.6, deck §6.10 – not for the Host actions §6.3, §6.8, see §3.4)
5. `NOT_HOST` (Host-only endpoints; the caller's current room role)
6. Phase / state checks of the endpoint (`CRITERIA_LOCKED`, `NOT_ENOUGH_SUBMISSIONS`, …)
7. Body validation (`VALIDATION_ERROR`)

Body validation runs last on purpose: when the round is locked, the user must see "locked", not field errors.

### 5.2 Criteria validation – `details[].field` / `rule` (BR-21…BR-23, FR-14)

`field` is the top-level body key (no array index). FE maps `field` + `rule` to the inline message (NFR-03).

| `field`     | `rule`              | When                                                                            | Draft (PUT) | Submit     |
| ----------- | ------------------- | ------------------------------------------------------------------------------- | ----------- | ---------- |
| `radiusKm`  | `required`          | `null` / missing                                                                | –           | ✔ VE-04    |
| `radiusKm`  | `unsupported_value` | not one of `1, 3, 5, 10, 15` (e.g. `2`, `"5"`, `-1`)                            | ✔           | ✔ VE-04    |
| `budget`    | `required`          | `null` / missing                                                                | –           | ✔ FR-10    |
| `budget`    | `unsupported_value` | not a budget code                                                               | ✔           | ✔ VE-05    |
| `cuisines`  | `required`          | empty array                                                                     | –           | ✔ FR-11    |
| `cuisines`  | `unsupported_value` | any element not a cuisine code                                                  | ✔           | ✔ VE-05    |
| `cuisines`  | `contradictory`     | `NO_PREFERENCE` together with a cuisine                                         | ✔           | ✔ VE-06    |
| `dietary`   | `unsupported_value` | any element not a dietary code – free text and `NONE` included                  | ✔           | ✔ VE-05/07 |
| `allergies` | `unsupported_value` | any element not an allergy code – free text and `NONE` included                 | ✔           | ✔ VE-05/07 |
| any array   | `duplicate`         | the same value twice in one field                                               | ✔           | ✔ BR-23    |
| any         | `invalid_type`      | wrong JSON type (e.g. `cuisines: "THAI"`); unknown extra keys are also rejected | ✔           | ✔          |

Values are case-sensitive codes; the server does not normalize free text (BR-23). The array model makes "selected and unselected at once" impossible to send. The FE keeps `NO_PREFERENCE` exclusive in the UI (BR-22); the server still validates.

**Budget and cuisine are "optional" preferences (BR-10, FR-10, FR-11)** in the sense that the Participant may answer **No Preference**. The API asks for that answer explicitly on submit (`"budget": "NO_PREFERENCE"`, `"cuisines": ["NO_PREFERENCE"]`), so an untouched field can be told apart from a deliberate "no preference". The FE may preselect No Preference; the form then submits without extra clicks.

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

### 5.3 VE-01…VE-20 → contract

| VE     | Condition (Spec §6)                                   | API result                                                                                                                                                                           | FE (screen)                                            |
| ------ | ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------ |
| VE-01  | Fewer than three eligible members at start            | `409 NOT_ENOUGH_PARTICIPANTS` on §6.2; Lobby button already disabled from participant count                                                                                          | WF-01                                                  |
| VE-02  | Fewer than three submitted members at Proceed         | `blockingReason` `NOT_ENOUGH_SUBMISSIONS` / `TOO_FEW_PARTICIPANTS`; generate → `409 NOT_ENOUGH_SUBMISSIONS` / `NOT_ENOUGH_PARTICIPANTS`; round stays `COLLECTING`                    | WF-03                                                  |
| VE-03  | Guest attempts a Host-only action                     | `403 NOT_HOST`, nothing changes                                                                                                                                                      | WF-01 / WF-03 toast                                    |
| VE-04  | Required radius missing or unsupported                | `400 VALIDATION_ERROR` `radiusKm` `required` (submit) \| `unsupported_value` (draft and submit)                                                                                      | WF-02 field error                                      |
| VE-05  | Unsupported budget, cuisine, dietary or allergy value | `400 VALIDATION_ERROR` `unsupported_value` on that field – never stored                                                                                                              | WF-02 field error                                      |
| VE-06  | No Preference conflicts with concrete values          | `400 VALIDATION_ERROR` `cuisines` `contradictory`                                                                                                                                    | WF-02 field error                                      |
| VE-07  | Dietary or allergy contains `NONE`                    | `400 VALIDATION_ERROR` `dietary` / `allergies` `unsupported_value` – never stored as a constraint                                                                                    | WF-02 field error                                      |
| VE-08  | Participant edits after generation lock               | `409 CRITERIA_LOCKED`; FE reloads §6.9 and shows the read-only, locked form                                                                                                          | WF-02                                                  |
| VE-09  | Participant is in `GRACE_PERIOD`                      | `connectionStatus = GRACE_PERIOD`, criteria kept, still counts (no error)                                                                                                            | WF-03 "Reconnecting"                                   |
| VE-10  | Late joiner opens the current criteria flow           | `403 NOT_IN_CURRENT_ROUND`; §6.9 `participation = WAITING`, `waitingReason = JOINED_DURING_ROUND`                                                                                    | WF-07                                                  |
| VE-11  | Excluded member attempts a current-round action       | `403 NOT_IN_CURRENT_ROUND`; §6.9 `participation = EXCLUDED`, `waitingReason = NOT_SUBMITTED_WHEN_PROCEEDED`                                                                          | WF-07                                                  |
| VE-12  | No eligible place remains                             | `422 NO_MATCHING_PLACES` + `deck:no-match`; round `NO_MATCH`; constraints never relaxed                                                                                              | WF-06                                                  |
| VE-13  | Retry after No Match with unchanged input             | `409 CRITERIA_UNCHANGED`; `blockingReason = NO_MATCH_UNCHANGED`                                                                                                                      | WF-06 Retry disabled                                   |
| VE-14  | Retrieval or generation fails                         | `503 GENERATION_FAILED` + `deck:failed`; nothing saved; round `COLLECTING`, input kept; Host may retry at once                                                                       | WF-05 retryable error                                  |
| VE-14b | Place catalog is empty (no rows in `places`)          | `503 CATALOG_UNAVAILABLE` + `deck:failed` with that code; nothing saved, **not** No Match (no fingerprint, so the unchanged input can retry once data is loaded); round `COLLECTING` | WF-05 variant: "Place data is not available right now" |
| VE-15  | Duplicate generation request                          | `200` with the existing deck; while still running → `409 GENERATION_IN_PROGRESS`, shown as "generating" (§5)                                                                         | WF-05                                                  |
| VE-16  | Host outside the Included set requests the deck       | Generate succeeds with `{ "deck": null }` for that Host; `GET /deck` → `403 NOT_IN_CURRENT_ROUND`                                                                                    | WF-03 / WF-07                                          |
| VE-17  | Guest attempts Cancel Round                           | `403 NOT_HOST`, nothing changes                                                                                                                                                      | WF-03                                                  |
| VE-18  | Cancel requested in an invalid phase                  | `409 CRITERIA_LOCKED` (`GENERATING` / `DECK_READY`); `409 CONTEXT_NOT_STARTED` without a round                                                                                       | WF-03 (button hidden)                                  |
| VE-19  | Room expires or closes                                | `410 ROOM_EXPIRED` / `ROOM_CLOSED` on every endpoint; `room:expired` / `room:closed` events (EPIC 1)                                                                                 | EPIC 1 terminal screens                                |
| VE-20  | `TEAM_SEED` metadata displayed                        | `metadataSource = "TEAM_SEED"` on every seeded `DeckPlaceDto`                                                                                                                        | WF-08 notice (§10.2 #12)                               |

---

## 6. REST endpoints

All under `/api/v1`. 🔒 = `Authorization: Bearer <participantToken>` required; check order §5.1.

| #    | Method & path                                         | Who                  | Purpose                        | Task |
| ---- | ----------------------------------------------------- | -------------------- | ------------------------------ | ---- |
| 6.1  | `GET /context/options`                                | public               | Supported values + labels      | T03  |
| 6.2  | `POST /rooms/:roomCode/context/start` 🔒              | Host                 | Start a round                  | T04  |
| 6.3  | `POST /rooms/:roomCode/context/cancel` 🔒             | Host                 | Cancel round, back to Lobby    | T06  |
| 6.4  | `GET /rooms/:roomCode/context/criteria/me` 🔒         | round participant    | My criteria                    | T05  |
| 6.5  | `PUT /rooms/:roomCode/context/criteria/me` 🔒         | round participant    | Save draft                     | T05  |
| 6.6  | `POST /rooms/:roomCode/context/criteria/me/submit` 🔒 | round participant    | Submit                         | T05  |
| 6.7  | `GET /rooms/:roomCode/context/status` 🔒              | any room participant | Group completion status        | T06  |
| 6.8  | `POST /rooms/:roomCode/deck/generate` 🔒              | Host                 | Generate / Proceed Master Deck | T08  |
| 6.9  | `GET /rooms/:roomCode/context/state` 🔒               | any room participant | Recover full EPIC 2 state      | T09  |
| 6.10 | `GET /rooms/:roomCode/deck` 🔒                        | Included Participant | Get finalized Master Deck      | T08  |

"Round participant" = `participation ∈ {ROSTER, INCLUDED}` (§3.4).

### 6.1 Context options – `GET /api/v1/context/options` ✅ [T03] (FR-08…FR-13, BR-16…BR-21)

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

The lists contain no "None" / "No restrictions" option for dietary and allergies; a UI label of that kind maps to `[]` (BR-21).

### 6.2 Start round – `POST /api/v1/rooms/:roomCode/context/start` 🔒 ✅ [T04] (UC-01, US-01, FR-01…FR-05)

Body: none (`{}` accepted).

| Situation                                                                   | Response                                                                               | AC / flow                                |
| --------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- | ---------------------------------------- |
| No active round, Host, ≥ 3 room participants                                | `201` → `ContextStateDto` (new round, phase `COLLECTING`); broadcast `context:started` | AC-01.1                                  |
| Active round `COLLECTING` / `GENERATING` / `NO_MATCH`                       | `200` → `ContextStateDto` of the existing round; nothing created or broadcast          | UC-01 alt. "concurrent equivalent start" |
| Latest round was `CANCELLED`                                                | `201` → new round `roundNo = last + 1`, `excludedPlaceIds = []`                        | FR-42, AC-08.10                          |
| Active round `DECK_READY` / `VOTING` / `FINALIZING` / `TIE_ROULETTE`        | `409 DECK_ALREADY_FINALIZED`                                                           | BR-32, FR-03                             |
| Latest round was `RESOLVED` / `NO_POSITIVE`                                 | `409 REMATCH_REQUIRED` (`details: [{ field: "round", rule: "USE_REMATCH_START" }]`)    | BR-22, FR-25                             |
| Guest                                                                       | `403 NOT_HOST`                                                                         | AC-01.3, VE-03                           |
| < 3 room participants (grace period included, as EPIC 1 `participantCount`) | `409 NOT_ENOUGH_PARTICIPANTS`                                                          | AC-01.2, VE-01                           |

Errors (order §5.1): `INVALID_ROOM_CODE`, `INVALID_SESSION`, `NOT_A_PARTICIPANT`, `ROOM_CLOSED`, `ROOM_EXPIRED`, `NOT_HOST`, `REMATCH_REQUIRED`, `DECK_ALREADY_FINALIZED`, `NOT_ENOUGH_PARTICIPANTS`.

Behaviour (NFR-05): one transaction that locks the room row (`SELECT … FOR UPDATE`, like EPIC 1 join), re-reads the active round and the participants, creates round `roundNo = last + 1` with every current room participant in the Round Roster (BR-03, FR-04), and `excludedPlaceIds = []` (rematch hook, §7; normal start after CANCELLED always uses empty exclusions). Two Host tabs clicking at once → one `201`, one `200` with the same round. A join is serialized by the same lock: it lands either before (in the roster) or after (`WAITING`, §3.4).

### 6.3 Cancel round – `POST /api/v1/rooms/:roomCode/context/cancel` 🔒 ✅ [T06] (UC-06, US-09, BR-09, FR-06, FR-07)

Host only. Allowed in `COLLECTING` and `NO_MATCH`. In one transaction: round → `CANCELLED`, every draft and submitted criteria of the round is deleted (not reused – BR-09, BD-20, NFR-08). Membership does not change; the room stays active. Broadcast `context:cancelled` (`{ roundNo, roundId, roomStateVersion }`); everyone (round participants and waiting participants) returns to the Lobby (AC-09.1). Cancelling a round in `VOTING` goes only through Abandon Voting (`POST /rooms/:roomCode/round/abandon`, Epic 4 T25). Response `204`.

The FE confirmation explains that the current round's criteria will not be reused (UC-06).

Errors: guard (§5.1), `NOT_HOST` (AC-09.2, VE-17), `CONTEXT_NOT_STARTED` (no active round – FE treats as success), `CRITERIA_LOCKED` (`GENERATING` / `DECK_READY` / `VOTING` / `FINALIZING` / `TIE_ROULETTE` – AC-09.3, VE-18).

### 6.4 My criteria – `GET /api/v1/rooms/:roomCode/context/criteria/me` 🔒 ✅ [T05] (FR-15, BR-11, AC-03.1)

Response `200` → `{ "criteria": MyCriteriaDto | null }` – `null` when nothing was saved yet. Never returns anybody else's record (BR-13).

Errors: guard (§5.1) incl. `CONTEXT_NOT_STARTED`, `NOT_IN_CURRENT_ROUND`.

### 6.5 Save draft – `PUT /api/v1/rooms/:roomCode/context/criteria/me` 🔒 ✅ [T05] (FR-14, FR-15, BR-11, BR-12, BD-13)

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

- Draft rules: every **provided** value must be supported (§5.2 "Draft" column, VE-04 "block save … as applicable"); missing required values are allowed until submit.
- Upsert on `(roundId, participantId)` – refresh, retries and several tabs always hit the same record (BR-12, FR-18). The latest server-accepted write is the one restored (AC-03.3); `version` increases on every save.
- Saving over a `SUBMITTED` record turns it into `DRAFT` (BR-14, FR-17).
- **In `NO_MATCH`:** only an Included Participant may save (BR-34, FR-39); excluded and waiting participants get `NOT_IN_CURRENT_ROUND` (AC-07.4). The save turns the record into `DRAFT` and moves the round back to `COLLECTING` (AC-07.2) → `context:status-changed` (`ROUND_REOPENED`).
- **FE:** do not call PUT just because the form was opened – only on Save Draft / debounced autosave after a real change.
- After commit: `criteria:updated` to the caller's other sockets; `context:status-changed` (`CRITERIA_SAVED`) to the room **only if** the status changed (`NOT_STARTED → DRAFT` or `SUBMITTED → DRAFT`).

Errors: guard (§5.1), `CRITERIA_LOCKED`, `VALIDATION_ERROR`.

### 6.6 Submit – `POST /api/v1/rooms/:roomCode/context/criteria/me/submit` 🔒 ✅ [T05] (FR-14, FR-16, FR-17, US-02)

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

Response `200` → `{ "criteria": MyCriteriaDto }` with `status: "SUBMITTED"` (AC-02.1). Submitting the same values again is fine (still one record – BR-12, AC-03.3).

- All §5.2 rules apply (AC-02.2 radius; AC-02.3 empty `dietary` / `allergies` are valid; AC-02.4 `NONE` rejected; AC-02.5 contradictory No Preference rejected).
- **In `NO_MATCH`:** Included Participants only (as §6.5). If the values differ from the stored submitted record, the round moves back to `COLLECTING` (`ROUND_REOPENED`). Identical values change nothing and the round stays `NO_MATCH` (AC-07.3).
- After commit: `criteria:updated` to own sockets, `context:status-changed` (`CRITERIA_SUBMITTED`) to the room.

Errors: guard (§5.1), `CRITERIA_LOCKED` (BR-15, VE-08), `VALIDATION_ERROR`. Room expired while the form was open → `410 ROOM_EXPIRED` (BR-38, VE-19).

### 6.7 Group status – `GET /api/v1/rooms/:roomCode/context/status` 🔒 ✅ [T06] (UC-03, US-04, FR-19, FR-20, FR-23…FR-25)

Any room participant may read it (Guests and waiting participants included – it holds status only, AC-04.1). Response `200` → `ContextStatusDto`:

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

Here the Host sees **Proceed with submitted Participants**; the WF-04 confirmation names "Huy" (the entry whose `criteriaStatus ≠ SUBMITTED`) and says Huy will not take part in this round (FR-25).

Errors: guard (§5.1) incl. `CONTEXT_NOT_STARTED`. Same payload as `context:status-changed`.

### 6.8 Generate Master Deck – `POST /api/v1/rooms/:roomCode/deck/generate` 🔒 ✅ [T08] (UC-04, US-06, US-08, FR-23…FR-29, FR-35…FR-42, BR-06…BR-08, BR-32…BR-35)

Body (optional):

```json
{ "proceedWithSubmittedOnly": true }
```

Send `true` after the Host has confirmed the WF-04 warning "participants who have not submitted will not take part in this round" (FR-25). Not needed when everybody has submitted (FR-23), and it has no effect once the Included set is locked.

The body is validated last, after every state check in the table below: a non-boolean `proceedWithSubmittedOnly` or an unknown field gives `400 VALIDATION_ERROR` (`details[].rule` = `invalid_type` / `unknown_field`), but only when no state error applies first (§5.1).

| Situation                                                    | Response                                               | Events                                                                         | Ref                   |
| ------------------------------------------------------------ | ------------------------------------------------------ | ------------------------------------------------------------------------------ | --------------------- |
| Ready, places found                                          | `201` → `{ "deck": MasterDeckDto }`                    | `deck:generating`, then `deck:ready` + `context:status-changed` (`DECK_READY`) | AC-06.1…06.7, AC-10.1 |
| Round already `DECK_READY`                                   | `200` → `{ "deck": MasterDeckDto }` – the existing one | none                                                                           | AC-06.8, VE-15        |
| Round `GENERATING`                                           | `409 GENERATION_IN_PROGRESS` (not a failure – §5)      | (the running request emits)                                                    | VE-15, FR-37          |
| Round `NO_MATCH`, or same set as last no match               | `409 CRITERIA_UNCHANGED`                               | none                                                                           | AC-07.3, VE-13, FR-40 |
| < 3 round participants                                       | `409 NOT_ENOUGH_PARTICIPANTS`                          | none                                                                           | BR-37                 |
| < 3 submitted                                                | `409 NOT_ENOUGH_SUBMISSIONS`                           | none                                                                           | AC-04.4, VE-02        |
| Included set locked and an Included Participant pending      | `409 NOT_ENOUGH_SUBMISSIONS`                           | none                                                                           | BR-08, BR-34, UC-05   |
| Pending roster members, no confirmation (set not locked yet) | `409 CONFIRMATION_REQUIRED`                            | none                                                                           | AC-04.2, FR-25        |
| No eligible place                                            | `422 NO_MATCHING_PLACES`                               | `deck:generating`, then `deck:no-match`                                        | AC-07.1, VE-12        |
| Technical failure                                            | `503 GENERATION_FAILED`                                | `deck:generating`, then `deck:failed`                                          | AC-08.1, VE-14        |
| Room expired / closed (also mid-generation)                  | `410 ROOM_EXPIRED` / `ROOM_CLOSED`, no deck            | EPIC 1 `room:expired` / `room:closed`                                          | BR-38, VE-19          |

Check order: guard (§5.1), `NOT_HOST`, then the rows above from top to bottom.

**Host outside the Included set** (§3.4 – a late joiner who became Host, or a Host excluded at Proceed): the same rows, status codes and events apply, but the body of the two success rows is `{ "deck": null }` – the deck goes only to Included Participants (BR-05, FR-27, AC-05.1, AC-05.2, VE-16). The FE then shows public status (§6.7, §6.9). Response type: `{ deck: MasterDeckDto | null }`.

Behaviour:

1. **Revalidate & lock (tx 1, row lock on the room – FR-28, FR-29):** checks above, in the same order as outside the lock – room `ACTIVE` / `expiresAt` first (§5.1 step 3), so a room that closes between the guard and the lock gives `410`. **First generate of the round:** every submitted roster member becomes `INCLUDED`, every other roster member `EXCLUDED` (`NOT_SUBMITTED_WHEN_PROCEEDED` – FR-26, AC-04.3); they stay in the room. **Later generates** (after a no match or a failure) reuse the locked set unchanged (BR-08): nobody else is excluded, whatever `proceedWithSubmittedOnly` says. The first generate also records `rounds.included_locked_at`. Round → `GENERATING`. Commit; emit `deck:generating` and, if anyone was excluded, `context:status-changed` (`PENDING_EXCLUDED`).
2. **Compute (no tx):** load the submitted criteria of the Included Participants – including Included Participants who left after the lock (BR-37, §8.3) – the candidate places and `round.excludedPlaceIds`; run the engine (§7).
3. **Finalize (tx 2, row lock on the room):** re-check room `ACTIVE` and `expiresAt` (BR-38) and that the round is still `GENERATING`; insert `MasterDeck` + items (`UNIQUE(roundId)` is the last line of defence – BR-32); round → `DECK_READY`. Commit; emit `deck:ready` to the Included Participants only and `context:status-changed` (`DECK_READY`) to the room (BR-39, FR-45).
4. **No match:** no deck row; round → `NO_MATCH`; criteria stay `SUBMITTED` (no automatic change – BR-33, NFR-07, BD-17); the submission set is fingerprinted (each included Participant plus the submitted **values**, not the record `version`; the order of ticked options is ignored) so an identical retry is refused, also after an edit that was reverted before resubmitting (`CRITERIA_UNCHANGED` – FR-40). Emit `deck:no-match`.
5. **Failure / exception in 2–3:** roll back; round → `COLLECTING`; criteria and the locked set stay as they are (BR-35, FR-41, AC-08.2); emit `deck:failed`; respond `GENERATION_FAILED`. A failure **never** records a fingerprint: the Host may retry at once with the same input (FR-42, AC-08.3, BD-18). `CRITERIA_UNCHANGED` only ever refers to the input of the last **no match**.

Exclusions are final for the round: an excluded participant does not come back after a failure or a no match – they wait for the next round (BR-08, BD-19).

A participant leaving between step 1 and 3 does not block finalization – the deck uses the criteria read in step 2.

### 6.9 Recover EPIC 2 state – `GET /api/v1/rooms/:roomCode/context/state` 🔒 ✅ [T09] (FR-43, NFR-09, US-03, AC-03.1, AC-03.2)

The one call the FE makes on page load, refresh and socket reconnect, before deciding the screen. Never creates anything. Any room participant may call it.

Response `200` → `ContextStateDto`:

```json
{
  "round": { "roundNo": 1, "phase": "COLLECTING", "startedAt": "…" },
  "me": {
    "participantId": "77ab…",
    "role": "GUEST",
    "inRound": true,
    "participation": "ROSTER",
    "waitingReason": null
  },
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

`me.participation` (v0.5.0) is additive: a client that reads only `inRound` and `waitingReason` keeps working.

Errors: `INVALID_ROOM_CODE`, `INVALID_SESSION`, `NOT_A_PARTICIPANT`, `ROOM_CLOSED`, `ROOM_EXPIRED`.

FE routing from the result:

| Condition                                          | Route / screen                                                                                                 |
| -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `round = null`                                     | `/room/:roomCode` – Lobby (WF-01)                                                                              |
| `me.inRound = false`                               | `/room/:roomCode` – Waiting Lobby (WF-07: "A round is in progress – you will join the next one", VE-10, VE-11) |
| `COLLECTING`, `myCriteria?.status !== 'SUBMITTED'` | `/room/:roomCode/criteria` (WF-02)                                                                             |
| `COLLECTING`, submitted                            | `/room/:roomCode/status` (WF-03)                                                                               |
| `GENERATING`                                       | `/room/:roomCode/status` (WF-05 generating)                                                                    |
| `NO_MATCH`                                         | `/room/:roomCode/status` (WF-06)                                                                               |
| `DECK_READY`                                       | `/room/:roomCode/deck` → EPIC 3 (BR-39, FR-45, AC-10.1)                                                        |

Exception: a Host with `inRound = false` may open `/room/:roomCode/status` explicitly (public status only) to use Proceed / Cancel (§3.4, US-05). Refresh and deep links still follow the table.

### 6.10 Master Deck – `GET /api/v1/rooms/:roomCode/deck` 🔒 ✅ [T08] (AC-10.1, FR-36, FR-46, Spec §8.2)

Response `200` → `{ "deck": MasterDeckDto }` – byte-for-byte the same for every Included Participant (BR-32, NFR-06).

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

Errors: guard (§5.1) incl. `NOT_IN_CURRENT_ROUND` (waiting and excluded participants never receive the deck – AC-10.2, FR-36), `DECK_NOT_FOUND`.

### 6.11 EPIC 1 endpoints

**No change** to preview, join, leave, `RoomDto` or `LobbyStateDto`. Joining during a round succeeds and makes a waiting participant (§3.4, BR-04). Leave / timeout of a round participant during a round: see §8.3.

---

## 7. Master Deck engine rules (T07 ✅ – what QA computes expected decks from)

Implemented as the pure function `generateMasterDeck` in `src/modules/deck/deck.engine.ts`; the concrete demo places and criteria sets QA can reproduce are in [`place-seed-scenarios.md`](place-seed-scenarios.md).

Input: submitted criteria of the Included Participants (§6.8 step 2), room reference point, candidate places (`place-data-decision.md` §5), `excludedPlaceIds` (empty in EPIC 2; filled by the EPIC 4 rematch – BR-40, FR-49).

1. Drop places in `excludedPlaceIds`.
2. `effectiveRadiusKm = min(radiusKm)` over the Included Participants (BR-16, FR-30, AC-06.1).
3. Distance: Haversine straight line, earth radius 6 371 000 m, from the room reference point (BR-26, BD-06). Eligible when `distanceMeters ≤ effectiveRadiusKm × 1000` (BR-27).
4. Exclude a place if, for **any** Included Participant, a selected dietary value is not in its `dietarySupportTags` (`VEGAN` also satisfies `VEGETARIAN`, not the reverse – BR-25, AC-06.2, AC-06.3) or a selected allergy is not in its `allergenAccommodationTags`. Missing metadata = not satisfied = excluded (BR-24, AC-06.4, BD-10). Never relaxed (NFR-07).
5. `totalScore = Σ participants [budget ≠ NO_PREFERENCE ∧ budget = place.priceLevel] + [cuisines ≠ [NO_PREFERENCE] ∧ cuisines ∩ place.cuisineTags ≠ ∅]` – at most one budget and one cuisine point per Included Participant (BR-28, BD-14). Missing `priceLevel` → no budget point, never excluded (BR-29).
6. Sort: `totalScore` desc → places with a rating before places without, `rating` desc → `distanceMeters` asc (unrounded) → `placeId` asc (ordinal string compare) (BR-30, AC-06.5, BD-15).
7. Take the first 20 (`MASTER_DECK_MAX_SIZE`); fewer when fewer are eligible, never an ineligible one (BR-31, AC-06.6, AC-06.7). Empty → `NO_MATCHING_PLACES`.
8. Snapshot each item (`DeckPlaceDto`) into the deck rows; `rank` = position, `distanceKm` = `Math.round(distanceMeters / 100) / 10` (FR-35).

Each deck item also **stores** its `totalScore` in `deck_places.total_score` (Spec §8.3). The score is never returned to clients (§1).

---

## 8. Socket.IO

Handshake, rooms and EPIC 1 events are unchanged (EPIC 1 §7). Additionally, on connect every socket joins **`participant:<participantId>`** (EPIC 1 already tracks sockets per participant). EPIC 2 events go to `room:<roomId>` unless stated.

### 8.1 Server → client events ✅

| Event                    | Payload                                                                                                                 | Sent to                                         | When / FE behaviour                                                                                                                                  | Task                                                                                                                                                                         |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `context:started`        | `{ status: ContextStatusDto }`                                                                                          | room                                            | §6.2 created a round. Members in `status.participants` go to `/criteria` (FR-05); others stay in the Waiting Lobby (WF-07)                           | T04                                                                                                                                                                          |
| `context:status-changed` | `{ status: ContextStatusDto, lastEvent: { type: ContextEventType, participantId?, nickname?, newHostParticipantId? } }` | room                                            | Any status change (§4 `ContextEventType`, FR-20). FE replaces `groupStatus`; if it is no longer in the list → reload §6.9 (waiting)                  | T06                                                                                                                                                                          |
| `context:cancelled`      | `{ roundNo: number }`                                                                                                   | room                                            | Host cancelled (§6.3). FE clears the context store and shows the Lobby (AC-09.1, FR-07)                                                              | T06                                                                                                                                                                          |
| `criteria:updated`       | `{ criteria: MyCriteriaDto }`                                                                                           | `participant:<id>` only                         | Own record changed from another tab. FE replaces the form if `version` is newer (and there are no unsaved edits; otherwise "Updated in another tab") | T05                                                                                                                                                                          |
| `deck:generating`        | `{ roundNo: number }`                                                                                                   | room                                            | Generation started. Round participants see WF-05 progress; Host's buttons disabled                                                                   | T08                                                                                                                                                                          |
| `deck:ready`             | `{ deck: MasterDeckDto }`                                                                                               | `participant:<id>` of each Included Participant | Deck locked. FE stores it and goes to EPIC 3 automatically – no Host click (BR-39, FR-45, AC-10.1, BD-21)                                            | T08                                                                                                                                                                          |
| `deck:no-match`          | `{ status: ContextStatusDto }`                                                                                          | room                                            | No eligible place (`status.round.phase = NO_MATCH`). FE shows WF-06                                                                                  | T08                                                                                                                                                                          |
| `deck:failed`            | `{ roundNo: number, error: { code: 'GENERATION_FAILED'                                                                  | 'CATALOG_UNAVAILABLE', message: string } }`     | room                                                                                                                                                 | Technical failure (`CATALOG_UNAVAILABLE`: the place catalog is empty). FE shows the WF-05 retryable error – a different screen from No Match; Host may retry at once (VE-14) | T08 |

`room:closed` / `room:expired` (EPIC 1 §7.2) end every EPIC 2 screen too – FE shows the EPIC 1 terminal screens (FR-44, VE-19).

**No event ever contains another participant's criteria**, and the deck only goes to Included Participants (BR-13, FR-36). Reviewers check this in T05/T06/T08 PRs (T22).

### 8.2 Client → server

None new. Resync after reconnect = `GET /context/state` (§6.9); EPIC 1 `lobby:sync` stays for the Lobby.

### 8.3 Disconnect, grace period, departure and Host change during a round (BR-36, BR-37, FR-20, FR-21)

EPIC 1 §7.4–7.5 run unchanged; EPIC 2 only adds a broadcast:

| EPIC 1 event                                 | Active round                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PARTICIPANT_DISCONNECTED`                   | `connectionStatus = GRACE_PERIOD`; participation and criteria kept; `context:status-changed` (BR-36)                                                                                                                                                                                                                                                                                                                                                                                                                |
| `PARTICIPANT_RECONNECTED`                    | back to `CONNECTED`, same participation and criteria (AC-03.2, FR-21); `context:status-changed`                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `PARTICIPANT_LEFT` / `PARTICIPANT_TIMED_OUT` | **Before the Included set is locked:** participant and criteria removed from the round; readiness recalculated (BR-37). **After the lock:** the departed Included Participant's submitted criteria **stay in the generation snapshot** until the round ends or is cancelled (BR-37). They are no longer a room member, so they leave `status.participants`, but their submission still counts in `totalCount`, `submittedCount` and the generation input. Both cases: `context:status-changed` (`PARTICIPANT_LEFT`) |
| `HOST_CHANGED`                               | `context:status-changed` (`HOST_CHANGED`, `newHostParticipantId`) – the new Host gets Proceed/Cancel; round, participation and criteria unchanged (AC-05.3)                                                                                                                                                                                                                                                                                                                                                         |

How: `criteria_records.participant_id` is set to `NULL` when the EPIC 1 participant row is deleted (`ON DELETE SET NULL`). The leave hook deletes such a record unless the round is locked and the record is `SUBMITTED`; locking the set also clears any left from before the lock. A departed Included Participant whose record was back in `DRAFT` (edited after a no match) has no valid submission left and is dropped (§10.3 question 3).

No deadline and no automatic removal other than the EPIC 1 grace period (BR-07: no forced collection timeout). In `DECK_READY` membership changes do not touch the deck (BR-32, Spec §8.3).

### 8.4 Room closed / expired (BR-38, FR-44, NFR-08, VE-19)

EPIC 1 close and expiry stay as they are. The grace period does **not** extend the room's lifetime: a room expires on time even while a participant is `GRACE_PERIOD`, and a returning participant sees Room Expired (BR-38). Rounds, criteria and decks are room-scoped and **cascade-deleted with the room** (T02). A generation running when the room expires fails its step-3 re-check → `410`, no deck (BR-38).

---

## 9. FE routes (EPIC 2)

| Route                      | Screen                                                                                                                             | Calls                       |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | --------------------------- |
| `/room/:roomCode`          | Lobby + Start (WF-01); Waiting Lobby for late joiners / excluded participants (WF-07)                                              | EPIC 1 + 6.9, 6.2           |
| `/room/:roomCode/criteria` | Personal criteria form (WF-02)                                                                                                     | 6.1, 6.9 (or 6.4), 6.5, 6.6 |
| `/room/:roomCode/status`   | Group status + Generate / Proceed / Cancel (WF-03), Proceed confirmation (WF-04), generating and failure (WF-05), no match (WF-06) | 6.7, 6.8, 6.3               |
| `/room/:roomCode/deck`     | Deck ready → EPIC 3; demo-data notice for `TEAM_SEED` (WF-08)                                                                      | 6.10                        |

Every EPIC 2 route calls 6.9 on load and redirects according to the §6.9 table, so a deep link or refresh always lands on the right screen (FR-43, NFR-09).

---

## 10. Decisions

### 10.1 BA decisions (Spec v1.1 §10)

| BD          | Decision                                                                                     | Where            |
| ----------- | -------------------------------------------------------------------------------------------- | ---------------- |
| BD-01       | At least three valid Included Participants are required for generation                       | §2, §3.5, §6.8   |
| BD-02       | Proceed with ≥ 3 submissions after Host confirmation; pending members excluded, stay in room | §3.4, §3.5, §6.8 |
| BD-03       | Host outside the round keeps phase-valid controls, has no criteria and gets no deck          | §3.4, §6.8       |
| BD-04       | Late joiners enter the room, take a capacity slot and wait for the next round                | §3.4, §6.11      |
| BD-05…BD-11 | Supported radius, distance, budget bands, cuisine, dietary, allergy values; no `NONE`        | §2, §5.2, §7     |
| BD-12       | Criteria private; only status is shared                                                      | §1, §8.1         |
| BD-13       | Server-side draft; latest server-confirmed state is restored                                 | §6.5, §6.9       |
| BD-14…BD-16 | Scoring, ranking, one locked deck of ≤ 20 places                                             | §7               |
| BD-17       | No Match: no automatic relaxation; changed criteria required before retry                    | §6.5, §6.6, §6.8 |
| BD-18       | Generation Failure: no partial deck; locked input kept; same-input retry allowed             | §6.8             |
| BD-19       | Excluded at Proceed = excluded until the round ends or is cancelled                          | §3.4, §6.8       |
| BD-20       | Cancel: Host only, `COLLECTING` / `NO_MATCH`; criteria invalidated; back to Lobby            | §6.3             |
| BD-21       | Included Participants move to EPIC 3 automatically when the deck is ready                    | §8.1             |
| BD-22       | `excludedPlaceIds` rematch hook                                                              | §6.2, §7         |
| BD-23       | Team seed is demo / QA data only, with a visible safety-limitation notice                    | §10.2 #12, §5.3  |

### 10.2 Technical decisions (Tech Lead)

| #   | Topic                     | Decision                                                                                                                                                                                                                                                                                                                                                                                                   | Status                                                               |
| --- | ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| 1   | Dietary / allergy "none"  | No `NONE` value – an empty array means no constraint                                                                                                                                                                                                                                                                                                                                                       | BA confirmed (v1.1): BR-21, AC-02.4, BD-11                           |
| 2   | Exclusions after failure  | Participants excluded at Proceed stay excluded for the round, also after a failure or a no match                                                                                                                                                                                                                                                                                                           | BA confirmed (v1.1): BR-08, AC-07.4, AC-08.2, BD-19                  |
| 3   | Connection status values  | Reuse EPIC 1 `CONNECTED` / `GRACE_PERIOD`; UI shows "Reconnecting"                                                                                                                                                                                                                                                                                                                                         | BA confirmed (v1.1): BR-36, Spec §3.1                                |
| 4   | Multiple tabs             | Last write wins on the single record; other tabs informed by `criteria:updated`                                                                                                                                                                                                                                                                                                                            | BA confirmed (v1.1): AC-03.3                                         |
| 5   | Submit body               | Submit sends the values (save + submit in one call)                                                                                                                                                                                                                                                                                                                                                        | Technical (Spec §11 boundary)                                        |
| 6   | Unchanged-input check     | Fingerprint of the submitted set at no match: each Participant plus their submitted values (radius, budget, cuisines, dietary, allergies), **not** the record `version`; an identical set → `CRITERIA_UNCHANGED`, also after an edit that was reverted. A failure records no fingerprint                                                                                                                   | Technical; meets FR-40, FR-42, AC-07.3 (QC B3, v0.5.2)               |
| 7   | Cancelled criteria        | Deleted (not kept, not reused)                                                                                                                                                                                                                                                                                                                                                                             | BA confirmed (v1.1): BR-09, BD-20, NFR-08                            |
| 8   | Distance                  | Haversine metres for filtering and sorting; `distanceKm` rounded to 0.1 km for display                                                                                                                                                                                                                                                                                                                     | BA confirmed (v1.1): BR-26, BD-06                                    |
| 9   | Host outside the round    | Host actions follow the current room role, deck access follows round participation; Generate returns `{ deck: null }` to such a Host (§3.4, §6.8)                                                                                                                                                                                                                                                          | BA confirmed (v1.1): BR-05, FR-27, US-05, VE-16, BD-03               |
| 10  | `VEGAN` and `VEGETARIAN`  | A `VEGAN` tag also satisfies a `VEGETARIAN` requirement, never the reverse (§7 rule 4)                                                                                                                                                                                                                                                                                                                     | BA confirmed (v1.1): BR-25, AC-06.2, AC-06.3, BD-09                  |
| 11  | Effective radius          | The smallest submitted radius of the Included Participants wins; QA uses the 5 / 3 / 10 km scenario in `place-seed-scenarios.md`                                                                                                                                                                                                                                                                           | BA confirmed (v1.1): AC-06.1, BR-16                                  |
| 12  | Demo seed data            | The seed's dietary / allergen tags are invented: dev, demo and QA only (staging allowed), never seeded into a public or production deployment. While `metadataSource = "TEAM_SEED"`, the FE shows the demo-data notice **before** users rely on dietary or allergy information (WF-08), not only as a small banner on the deck                                                                             | BA confirmed (v1.1), stricter: BR-41, FR-48, AC-10.3, VE-20, BD-23   |
| 13  | `GENERATION_IN_PROGRESS`  | A duplicate generate while one is running answers `409 GENERATION_IN_PROGRESS`; the FE shows it as "generating", not as an error (§5)                                                                                                                                                                                                                                                                      | Technical; meets VE-15, FR-37                                        |
| 14  | Required budget / cuisine | Submit needs an explicit `NO_PREFERENCE` when the Participant has no preference (§5.2)                                                                                                                                                                                                                                                                                                                     | Technical; meets BR-10, FR-10, FR-11                                 |
| 15  | Leave during a round      | Every room screen has a Leave control: Lobby, criteria, status and deck. It calls the existing `DELETE /participants/me`; no new endpoint, event or error. The confirmation dialog (Lobby `LeaveRoomDialog`, reused) names the effect: not-yet-submitted criteria are discarded; a submission made after the Included set is locked stays in the round (§8.3); a Host leaving hands the room over (BR-36). | Technical; meets FR-20, FR-21, TC_EP2_61, TC_EP2_126 (QC B5, v0.5.2) |

Decisions 13–14 are new in v0.5.0. They keep the observable behaviour of Spec v1.1 within the Tech Lead's implementation boundary (Spec §11).

### 10.3 Open questions (to the BA)

Spec v1.1 is silent on the points below. Until the BA answers, the contract follows the "Interim rule" column (Spec §11: business behaviour changes are recorded, not assumed).

| #   | Question                                                                                                                                                      | Interim rule                                                                                                                                                                         |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | After `NO_MATCH`, an Included Participant edits (record → `DRAFT`) and never resubmits. May the Host Proceed a second time to exclude them, or only Cancel?   | No second Proceed (BR-08 locks the set for the round): generate answers `NOT_ENOUGH_SUBMISSIONS`; the Host waits or cancels (§6.8).                                                  |
| 2   | After a Generation Failure the round is `COLLECTING` again. May an Included Participant edit criteria before the Host retries?                                | Yes (BR-15 allows edits until generation starts; BR-35 "unless the user edits"). The Included set stays locked.                                                                      |
| 3   | An Included Participant leaves after the lock while their record is `DRAFT` (edited after `NO_MATCH`). Keep the last submitted values or treat it as missing? | Treated as missing: the single record now holds the draft, so the earlier submitted values no longer exist. The record is dropped and the round counts one fewer participant (§8.3). |
| 4   | Is a retry "unchanged" when the final criteria values equal the last no match, even after an edit and revert (new record `version`)?                          | Yes: unchanged is judged by values, not by `version` (§10.2 #6, QC B3). The BA may still prefer "any new submission is a change".                                                    |
| 5   | Must Leave be available on the criteria, status and deck screens during a round, and how is unsaved criteria warned about?                                    | Yes: Leave is on every room screen with a confirmation that names the effect (§10.2 #15, QC B5).                                                                                     |

The v0.4.3 open question about the budget bands is closed: BR-17, BD-07 (§2).

---

## 11. Changelog

| Version | Date       | Change                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ------- | ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0.3.0   | 2026-10-13 | Initial EPIC 2 contract (E2-T01) – draft for team review                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| 0.4.0   | 2026-10-13 | Aligned with the BA Response of 12 Oct: new supported values; round phases `COLLECTING/GENERATING/NO_MATCH/DECK_READY/CANCELLED`; separate criteria and connection status; Proceed with submitted participants (`proceedWithSubmittedOnly`, `NOT_ENOUGH_SUBMISSIONS`, `CONFIRMATION_REQUIRED`); late joiners allowed (`ROUND_IN_PROGRESS` removed, `NOT_ROUND_MEMBER` → `NOT_IN_CURRENT_ROUND`); `NO_MATCH` with `CRITERIA_UNCHANGED`; Cancel in `NO_MATCH`; Place Card snapshot; deck only to round participants; `excludedPlaceIds`; missing rating sorts last.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| 0.4.1   | 2026-10-19 | E2-T03 / E2-T07 implementation (no shape change): `GET /context/options` and the engine marked 🚧; `places` table, `PlaceProvider` and demo seed added; seed scenarios documented in `place-seed-scenarios.md`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| 0.4.2   | 2026-10-21 | Tech Lead decisions §10.2 #9–12. Host actions (start, cancel, generate) follow the current room role and never return `NOT_IN_CURRENT_ROUND` (§3.4, §5, §5.1); Generate returns `{ deck: null }` to a Host outside the round (**FE: generate response schema must accept `deck: null`**); room availability re-checked first inside the generate lock (§6.8); a Host outside the round may open `/status` (§6.9). `VEGAN` ⊇ `VEGETARIAN` and effective-radius reading recorded; open question 1 (8 km) closed; demo-seed usage rule.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| 0.4.3   | 2026-10-22 | E2-T08 / E2-T16 implementation (no shape change): `POST /deck/generate` and `GET /deck` marked 🚧; generate runs as two transactions on the room row lock, emits `deck:generating`, `deck:ready`, `deck:no-match`, `deck:failed` and the matching `context:status-changed` events.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| 0.5.0   | 2026-10-28 | Aligned with **Epic 2 Specification v1.1** (BA Final, 23 Oct). All references use v1.1 ids (US-01..10, BR-01..41, FR-01..49, NFR-01..12, VE-01..20, BD-01..23, WF-01..08); §5.3 now maps VE-01..VE-20; §10.1 lists BD-01..23; §10.2 #1–4, #7–12 marked BA confirmed, #12 tightened (notice before dietary/allergy info, no seed in production), #13–14 added; §10.3 budget question closed, three v1.1 open questions added. Status marks: all v0.4.3 endpoints and events ✅. **Additive shape change:** `me.participation` (`ROSTER/INCLUDED/EXCLUDED/WAITING`) in `ContextStateDto` ⏳ T09. **Behaviour (⏳):** a later generate reuses the locked Included set and answers `NOT_ENOUGH_SUBMISSIONS` while an Included Participant is pending – no second Proceed (§3.5, §6.8, T06/T08); an Included Participant leaving after the lock keeps their submission in the snapshot (§8.3, T02/T06); each deck item stores `totalScore`, never returned (§7, T02/T07/T08). **Clarified (no code change):** `GENERATION_IN_PROGRESS` is "generating" for the FE (VE-15); Generation Failure never blocks a same-input retry; budget/cuisine "optional" = explicit No Preference; a "No restrictions" label sends `[]`; pending nicknames for the Proceed dialog come from `status.participants`; grace period does not extend the room lifetime (BR-38). |
| 0.5.1   | 2026-10-28 | Implementation of the v0.5.0 behaviours (status marks ⏳ → built): locked Included set and no second Proceed (`rounds.included_locked_at`, §3.5, §6.8); departed Included submission kept after the lock (`criteria_records.participant_id` nullable, §8.3); `me.participation` (§3.4, §6.9); `deck_places.total_score` (§7). §10.3 question 3 interim rule changed: a departed Included Participant whose record is `DRAFT` is treated as missing (the submitted values were overwritten). Seed: `places.typical_price_vnd` and four places at 59,999 / 60,000 / 150,000 / 150,001 VND (`place-seed-scenarios.md`); API shapes unchanged.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| 0.5.2   | 2026-10-30 | QC fixes (Vy, 28 Oct): **B3** – the no-match fingerprint uses the submitted values, not the record `version` (§6.8 step 4, §10.2 #6, §10.3 #4), so an edit that is reverted before resubmitting still answers `CRITERIA_UNCHANGED`; **B5** – Leave is available on the criteria, status and deck screens (§10.2 #15, §10.3 #5), reusing `DELETE /participants/me`. No request/response shape, error code or socket event changed.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| 0.5.3   | 2026-11-17 | New `503 CATALOG_UNAVAILABLE` (also in `deck:failed`): generation on an empty place catalog no longer ends as a misleading No Match. Found on production (no seed by design, BR-41): every Generate showed "No matching places". The round returns to `COLLECTING` without recording a fingerprint. FE shows a dedicated message.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
