// src/modules/context/context.state.ts
// T09 – pure builders for ContextStatusDto and ContextStateDto (contract sections 3 and 6.9) and the
// room-termination guard. The route and the Prisma loader are added with the T02 tables.

import { roomClosed, roomExpired } from '../../common/errors.js';
import { MIN_ROUND_PARTICIPANTS, MIN_SUBMISSIONS_TO_GENERATE } from '../../config/constants.js';
import type {
  BlockingReason,
  ContextStateDto,
  ContextStatusDto,
  CriteriaStatus,
  Epic4StateDto,
  MasterDeckDto,
  MyCriteriaDto,
  RoundDto,
  RoundParticipantStatusDto,
  RoundParticipation,
  WaitingReason,
} from './context.types.js';

export interface StateParticipant {
  participantId: string;
  nickname: string;
  role: 'HOST' | 'GUEST';
  joinedAt: Date;
  connectionStatus: 'CONNECTED' | 'GRACE_PERIOD';
  inRound: boolean;
  waitingReason: WaitingReason | null;
  criteriaStatus: CriteriaStatus;
}

export interface StateRound extends RoundDto {
  /** True when the last submission set already produced a no match */
  noMatchUnchanged: boolean;
  /** True once a generate locked the Included set: no second Proceed (BR-08) */
  inclusionLocked: boolean;
  /** Submissions of Included Participants who left after the lock; they still count (BR-37) */
  departedSubmitted: number;
}

/**
 * BR-37: after the Included set is locked, a departed member's submission remains part of the
 * generation snapshot. Such a record has lost its participant (`participantId = null`). Before the
 * lock it does not count and the leave hook deletes it.
 */
export function departedSubmissions<T extends { participantId: string | null; status: string }>(
  records: readonly T[],
  inclusionLocked: boolean,
): T[] {
  if (!inclusionLocked) return [];
  return records.filter((r) => r.participantId === null && r.status === 'SUBMITTED');
}

/** Fingerprint key of a departed submission; matches `submissionFingerprint` in deck.service. */
export const departedKey = (recordId: string) => `departed:${recordId}`;

/**
 * Identity of what a Participant submitted: the criteria values, not the record version, so an
 * edit that is reverted before resubmitting is still "unchanged" (FR-40, AC-07.3, BD-24).
 * Multi-select values are sorted; the order in which they were ticked does not matter.
 */
export function criteriaContentKey(criteria: {
  radiusKm: number | null;
  budget: string | null;
  cuisines: readonly string[];
  dietary: readonly string[];
  allergies: readonly string[];
}): string {
  const list = (values: readonly string[]) => [...values].sort().join(',');
  return [
    criteria.radiusKm ?? '',
    criteria.budget ?? '',
    list(criteria.cuisines),
    list(criteria.dietary),
    list(criteria.allergies),
  ].join('/');
}

/** EPIC 1 `assertRoomAvailable` semantics: closed first, then expired (also by `expiresAt`). */
export function assertRoomAvailable(
  room: { status: 'ACTIVE' | 'CLOSED' | 'EXPIRED'; expiresAt: Date },
  now: Date,
): void {
  if (room.status === 'CLOSED') throw roomClosed();
  if (room.status === 'EXPIRED' || room.expiresAt.getTime() <= now.getTime()) throw roomExpired();
}

export function buildContextStatus(
  round: StateRound,
  participants: readonly StateParticipant[],
): ContextStatusDto {
  const inRound = participants
    .filter((p) => p.inRound)
    .sort((a, b) => {
      if (a.role !== b.role) return a.role === 'HOST' ? -1 : 1;
      return a.joinedAt.getTime() - b.joinedAt.getTime();
    });
  const rows: RoundParticipantStatusDto[] = inRound.map((p) => ({
    participantId: p.participantId,
    nickname: p.nickname,
    role: p.role,
    criteriaStatus: p.criteriaStatus,
    connectionStatus: p.connectionStatus,
  }));
  // Departed Included Participants are not room members any more, so they have no row, but their
  // submission is still part of the round (BR-37).
  const submittedCount =
    rows.filter((r) => r.criteriaStatus === 'SUBMITTED').length + round.departedSubmitted;
  const totalCount = rows.length + round.departedSubmitted;
  const pendingCount = totalCount - submittedCount;

  let blockingReason: BlockingReason | null = null;
  if (totalCount < MIN_ROUND_PARTICIPANTS) blockingReason = 'TOO_FEW_PARTICIPANTS';
  else if (submittedCount < MIN_SUBMISSIONS_TO_GENERATE) blockingReason = 'NOT_ENOUGH_SUBMISSIONS';
  // After the lock every Included Participant must resubmit; Proceed cannot exclude them.
  else if (round.inclusionLocked && pendingCount > 0) blockingReason = 'NOT_ENOUGH_SUBMISSIONS';
  else if (round.noMatchUnchanged) blockingReason = 'NO_MATCH_UNCHANGED';

  const collecting = round.phase === 'COLLECTING';
  return {
    round: {
      roundId: round.roundId,
      roundNo: round.roundNo,
      phase: round.phase,
      startedAt: round.startedAt,
      previousRoundId: round.previousRoundId ?? null,
      roomStateVersion: round.roomStateVersion,
    },
    participants: rows,
    totalCount,
    submittedCount,
    pendingCount,
    canGenerate: collecting && blockingReason === null,
    requiresConfirmation: collecting && blockingReason === null && pendingCount > 0,
    blockingReason,
  };
}

function participationOf(
  inRound: boolean,
  waitingReason: WaitingReason | null,
  inclusionLocked: boolean,
): RoundParticipation {
  if (inRound) return inclusionLocked ? 'INCLUDED' : 'ROSTER';
  return waitingReason === 'NOT_SUBMITTED_WHEN_PROCEEDED' ? 'EXCLUDED' : 'WAITING';
}

/** No round: Lobby. Otherwise the caller's view; deck only for an in-round caller at DECK_READY. */
export function buildContextState(input: {
  round: StateRound | null;
  me: StateParticipant;
  participants: readonly StateParticipant[];
  myCriteria: MyCriteriaDto | null;
  deck: MasterDeckDto | null;
  epic4?: Epic4StateDto | null;
}): ContextStateDto {
  const { round, me, participants } = input;
  const base = { participantId: me.participantId, role: me.role };
  if (!round) {
    return {
      round: null,
      me: { ...base, inRound: false, participation: null, waitingReason: null },
      status: null,
      myCriteria: null,
      deck: null,
      epic4: null,
    };
  }
  const waitingReason = me.inRound ? null : (me.waitingReason ?? 'JOINED_DURING_ROUND');
  return {
    round: {
      roundId: round.roundId,
      roundNo: round.roundNo,
      phase: round.phase,
      startedAt: round.startedAt,
      previousRoundId: round.previousRoundId ?? null,
      roomStateVersion: round.roomStateVersion,
    },
    me: {
      ...base,
      inRound: me.inRound,
      participation: participationOf(me.inRound, waitingReason, round.inclusionLocked),
      waitingReason,
    },
    status: buildContextStatus(round, participants),
    myCriteria: me.inRound ? input.myCriteria : null,
    deck:
      me.inRound &&
      ['DECK_READY', 'VOTING', 'FINALIZING', 'TIE_ROULETTE', 'RESOLVED', 'NO_POSITIVE'].includes(
        round.phase,
      )
        ? input.deck
        : null,
    epic4: input.epic4 ?? null,
  };
}
