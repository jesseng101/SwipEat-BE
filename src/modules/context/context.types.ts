// src/modules/context/context.types.ts
// Shared EPIC 2 types — mirrors docs/api-contract-epic2.md §4 and §8 (v0.4.0).
// The FE keeps an identical copy in src/api/types.ts (EPIC 2 section) – change both together.
// Allowed values are listed in docs/place-data-decision.md §4; the runtime lists live in
// src/config/constants.ts (T03).

import type { Epic4StateDto } from '../result/result.types.js';
export type { Epic4StateDto };

// Mirrors the Prisma RoundPhase enum (Epic 2 to 4). FINALIZING and TIE_ROULETTE are internal
// to the finalization transaction; RESOLVED, NO_POSITIVE and CANCELLED are terminal.
export type RoundPhase =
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

export type RadiusKm = 1 | 3 | 5 | 10 | 15;
export type Budget = 'NO_PREFERENCE' | 'BUDGET' | 'MODERATE' | 'PREMIUM';
export type PriceLevel = Exclude<Budget, 'NO_PREFERENCE'>;
export type Cuisine =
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
export type CuisineSelection = Cuisine | 'NO_PREFERENCE';
export type Dietary = 'VEGETARIAN' | 'VEGAN' | 'HALAL' | 'GLUTEN_FREE';
export type Allergy =
  | 'MILK'
  | 'EGGS'
  | 'FISH'
  | 'CRUSTACEAN_SHELLFISH'
  | 'TREE_NUTS'
  | 'PEANUTS'
  | 'WHEAT'
  | 'SOY'
  | 'SESAME';

// ─── Options (§6.1) ──────────────────────────────────────────────────────────

export interface OptionDto<T> {
  value: T;
  /** English UI text */
  label: string;
}

export interface ContextOptionsDto {
  radiusKm: OptionDto<RadiusKm>[];
  /** NO_PREFERENCE first */
  budget: OptionDto<Budget>[];
  /** NO_PREFERENCE first */
  cuisines: OptionDto<CuisineSelection>[];
  dietary: OptionDto<Dietary>[];
  allergies: OptionDto<Allergy>[];
  maxDeckSize: number;
  minParticipants: number;
  minSubmissions: number;
}

// ─── Criteria – own record only (§6.4–6.6) ───────────────────────────────────

/** Request body of PUT criteria/me (draft) and POST criteria/me/submit. */
export interface CriteriaInput {
  radiusKm: RadiusKm | null;
  budget: Budget | null;
  /** [] = not chosen yet; ["NO_PREFERENCE"] = no preference */
  cuisines: CuisineSelection[];
  /** [] = no dietary constraint */
  dietary: Dietary[];
  /** [] = no allergy */
  allergies: Allergy[];
}

export type CriteriaStatus = 'NOT_STARTED' | 'DRAFT' | 'SUBMITTED';

export interface MyCriteriaDto extends CriteriaInput {
  /** No record = NOT_STARTED */
  status: Exclude<CriteriaStatus, 'NOT_STARTED'>;
  /** +1 on every save; lets tabs ignore stale `criteria:updated` events */
  version: number;
  /** Last successful submit; null while DRAFT */
  submittedAt: string | null;
  updatedAt: string;
}

// ─── Group status – never contains criteria values (§3, §6.7) ────────────────

export interface RoundParticipantStatusDto {
  participantId: string;
  nickname: string;
  role: 'HOST' | 'GUEST';
  criteriaStatus: CriteriaStatus;
  /** EPIC 1 values; UI shows GRACE_PERIOD as "Reconnecting" */
  connectionStatus: 'CONNECTED' | 'GRACE_PERIOD';
}

export type BlockingReason =
  'TOO_FEW_PARTICIPANTS' | 'NOT_ENOUGH_SUBMISSIONS' | 'NO_MATCH_UNCHANGED';

export interface RoundDto {
  roundId: string;
  roundNo: number;
  phase: RoundPhase;
  startedAt: string;
  previousRoundId?: string | null;
  roomStateVersion: number;
}

export interface ContextStatusDto {
  round: RoundDto;
  /** Current-round participants only; Host first, then joinedAt ASC */
  participants: RoundParticipantStatusDto[];
  totalCount: number;
  submittedCount: number;
  pendingCount: number;
  canGenerate: boolean;
  /** Host must confirm "Proceed with submitted participants" */
  requiresConfirmation: boolean;
  blockingReason: BlockingReason | null;
}

// ─── Master Deck – Place Card snapshot (§6.10, BA §13) ───────────────────────

export interface DeckPlaceDto {
  /** 1…20 */
  rank: number;
  placeId: string;
  name: string;
  photoUrl: string;
  address: string;
  latitude: number;
  longitude: number;
  cuisineTags: Cuisine[];
  priceLevel: PriceLevel | null;
  /** 0.0–5.0 */
  rating: number | null;
  menuPreview: string;
  menuUrl: string | null;
  dietarySupportTags: Dietary[];
  allergenAccommodationTags: Allergy[];
  /** Estimated straight-line distance, 1 decimal */
  distanceKm: number;
  metadataSource: string;
}

export interface MasterDeckDto {
  roundNo: number;
  generatedAt: string;
  /** Smallest submitted radius (BR-10) */
  effectiveRadiusKm: RadiusKm;
  size: number;
  /** Ordered by rank; a snapshot that never changes after generation */
  places: DeckPlaceDto[];
}

/** Request body of POST deck/generate. */
export interface GenerateDeckBody {
  /** True after the Host confirmed that non-submitted participants leave the round */
  proceedWithSubmittedOnly?: boolean;
}

// ─── Recovery (§6.9) ─────────────────────────────────────────────────────────

export type WaitingReason = 'JOINED_DURING_ROUND' | 'NOT_SUBMITTED_WHEN_PROCEEDED';

/**
 * Round participation (Spec v1.1 §3.1, contract 3.4): ROSTER before the Included set is locked,
 * INCLUDED / EXCLUDED after it, WAITING for a late joiner.
 */
export type RoundParticipation = 'ROSTER' | 'INCLUDED' | 'EXCLUDED' | 'WAITING';

export interface ContextStateDto {
  /** Null = Lobby (no round, or the last one was cancelled) */
  round: RoundDto | null;
  me: {
    participantId: string;
    role: 'HOST' | 'GUEST';
    /** participation ∈ {ROSTER, INCLUDED} */
    inRound: boolean;
    /** Null when round = null */
    participation: RoundParticipation | null;
    /** Set when round ≠ null and inRound = false */
    waitingReason: WaitingReason | null;
  };
  /** Null when round = null */
  status: ContextStatusDto | null;
  /** Only when inRound and something was saved */
  myCriteria: MyCriteriaDto | null;
  /** Only when inRound and phase = DECK_READY */
  deck: MasterDeckDto | null;
  /** Additive Epic 4 state object (resultPresentation, votingProgress, hostActions, rematchRequest) */
  epic4?: Epic4StateDto | null;
}

// ─── Socket.IO (§8) ──────────────────────────────────────────────────────────

export type ContextEventType =
  | 'CRITERIA_SAVED'
  | 'CRITERIA_SUBMITTED'
  | 'PARTICIPANT_DISCONNECTED'
  | 'PARTICIPANT_RECONNECTED'
  | 'PARTICIPANT_LEFT'
  | 'HOST_CHANGED'
  | 'PENDING_EXCLUDED'
  | 'ROUND_REOPENED'
  | 'DECK_READY';

export interface ContextStatusChangedPayload {
  status: ContextStatusDto;
  lastEvent: {
    type: ContextEventType;
    participantId?: string;
    nickname?: string;
    /** Only for HOST_CHANGED */
    newHostParticipantId?: string;
  };
}

/** Server → client events added by EPIC 2; merged into the lobby ServerToClientEvents when built. */
export interface ContextServerToClientEvents {
  'context:started': (payload: { status: ContextStatusDto }) => void;
  'context:status-changed': (payload: ContextStatusChangedPayload) => void;
  'context:cancelled': (payload: { roundNo: number }) => void;
  /** Sent to `participant:<id>` only */
  'criteria:updated': (payload: { criteria: MyCriteriaDto }) => void;
  'deck:generating': (payload: { roundNo: number }) => void;
  /** Sent to `participant:<id>` of each current-round participant only */
  'deck:ready': (payload: { deck: MasterDeckDto }) => void;
  'deck:no-match': (payload: { status: ContextStatusDto }) => void;
  'deck:failed': (payload: {
    roundNo: number;
    error: { code: 'GENERATION_FAILED' | 'CATALOG_UNAVAILABLE'; message: string };
  }) => void;
}
