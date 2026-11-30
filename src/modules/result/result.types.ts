// src/modules/result/result.types.ts
// Shared EPIC 4 types for Strict Result API (E4-T07) and Event Adapter (E4-T08).
// Aligns with Requirement Specification v1.1 §9.1 and explicit user decisions.

import type { DeckPlaceDto, RoundPhase } from '../context/context.types.js';

export type ResolutionTrigger = 'ALL_SUBMITTED' | 'HOST_FORCE_FINISH';
export type ResolutionMethod = 'DIRECT_SCORE' | 'ROULETTE' | 'NONE';
export type RematchStatus = 'PENDING' | 'DECLINED' | 'ACCEPTED';

/**
 * Pre-result shape returned when the round has not yet committed a terminal result
 * (e.g. while in VOTING, FINALIZING, TIE_ROULETTE, COLLECTING, CANCELLED).
 * Exactly 3 fields. No fabricated winner or null-filled result fields.
 */
export interface RoundPreResultDto {
  roundId: string;
  phase: RoundPhase;
  roomStateVersion: number;
}

/**
 * Strict committed peer-facing result payload (Spec §9.1).
 * Exactly 12 fields when committed.
 * Never includes scores, drawIndex, countedBallotIds, or individual choices.
 */
export interface RoundCommittedResultDto {
  roundId: string;
  deckId: string;
  roomStateVersion: number;
  resultId: string;
  phase: RoundPhase;
  trigger: ResolutionTrigger;
  method: ResolutionMethod;
  includedVoterCount: number;
  acceptedVoterCount: number;
  winnerPlaceId: string | null;
  winnerPlaceSnapshotRef: string | null;
  tiedTopPlaceIds: string[];
}

export type RoundResultDto = RoundPreResultDto | RoundCommittedResultDto;

// ─── Supplementary context/state types (User explicit override of PR #47) ───

export interface ResultPresentationDto {
  winnerPlace: DeckPlaceDto | null;
  tiedPlaces: DeckPlaceDto[];
}

export interface VotingProgressDto {
  includedCount: number;
  acceptedCount: number;
  pendingCount: number;
}

export interface HostActionsDto {
  canForceFinish: boolean;
  canAbandon: boolean;
}

export interface RematchRequestDto {
  requestId: string;
  roundId: string;
  status: RematchStatus;
  requestedByParticipantId: string | null;
  createdAt: string;
  decidedAt: string | null;
}

/**
 * Additive Epic 4 state container embedded in existing GET /rooms/:roomCode/context/state.
 */
export interface Epic4StateDto {
  resultPresentation: ResultPresentationDto | null;
  votingProgress: VotingProgressDto | null;
  hostActions: HostActionsDto | null;
  rematchRequest: RematchRequestDto | null;
  rematchExcludedPlaceCount: number | null;
}

// ─── Realtime Event (E4-T08) ────────────────────────────────────────────────

export interface RoundResolvedEventPayload {
  roundId: string;
  roomStateVersion: number;
  resultId: string;
  phase: RoundPhase;
}

// ─── Key Whitelists and Blacklists (for runtime validation and tests) ────────

export const COMMITTED_RESULT_ALLOWED_KEYS = [
  'roundId',
  'deckId',
  'roomStateVersion',
  'resultId',
  'phase',
  'trigger',
  'method',
  'includedVoterCount',
  'acceptedVoterCount',
  'winnerPlaceId',
  'winnerPlaceSnapshotRef',
  'tiedTopPlaceIds',
] as const;

export const PRE_RESULT_ALLOWED_KEYS = ['roundId', 'phase', 'roomStateVersion'] as const;

export const FORBIDDEN_RESULT_KEYS = [
  'winningScore',
  'scores',
  'score',
  'totals',
  'voteCount',
  'drawIndex',
  'countedParticipantIds',
  'countedBallotIds',
  'pendingParticipantIds',
  'excludedParticipantIds',
  'choices',
  'decision',
  'superLikePlaceId',
  'resultVersion',
] as const;
