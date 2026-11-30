// src/modules/result/result.supplement.ts
// Loader and pure mapper for Epic 4 supplementary data on GET /context/state (E4-T07).
// Provides resultPresentation, votingProgress, hostActions, and rematchRequest as an additive object.

import type {
  DeckPlace,
  Participant,
  Prisma,
  PrismaClient,
  RematchRequest,
  Room,
  Round,
  RoundResult,
} from '@prisma/client';
import { AppError } from '../../common/errors.js';
import { toDeckPlaceDto } from '../context/context.mapper.js';
import { toRematchRequestDto as toRematchDto } from '../rematch/rematch.mapper.js';
import { loadVotingCounts } from '../voting/voting.counts.js';
import { assertConsistentSnapshot } from './result.mapper.js';
import type {
  Epic4StateDto,
  HostActionsDto,
  RematchRequestDto,
  ResultPresentationDto,
  VotingProgressDto,
} from './result.types.js';

export function toResultPresentationDto(
  result: RoundResult | null | undefined,
  deckPlaces: readonly DeckPlace[],
  phase: string,
): ResultPresentationDto | null {
  if (!result || (phase !== 'RESOLVED' && phase !== 'NO_POSITIVE')) {
    return null;
  }

  const deckRankMap = new Map(deckPlaces.map((p) => [p.placeId, p.rank]));
  assertConsistentSnapshot(phase, result, deckRankMap);

  if (phase === 'NO_POSITIVE') {
    return {
      winnerPlace: null,
      tiedPlaces: [],
    };
  }

  // phase === 'RESOLVED'
  const winner = deckPlaces.find((p) => p.placeId === result.winnerPlaceId);
  if (!winner) {
    throw new AppError(
      'INTERNAL_ERROR',
      500,
      'Inconsistent stored snapshot: winnerPlaceId not in locked deck',
    );
  }
  const winnerPlace = toDeckPlaceDto(winner);

  let tiedPlaces: ReturnType<typeof toDeckPlaceDto>[] = [];
  if (result.method === 'ROULETTE' && Array.isArray(result.tiedTopPlaceIds)) {
    const tiedSet = new Set(result.tiedTopPlaceIds);
    tiedPlaces = deckPlaces
      .filter((p) => tiedSet.has(p.placeId))
      .sort((a, b) => a.rank - b.rank)
      .map(toDeckPlaceDto);
  }

  return {
    winnerPlace,
    tiedPlaces,
  };
}

export function toVotingProgressDto(input: {
  phase: string;
  includedCount: number;
  acceptedCount: number;
}): VotingProgressDto | null {
  if (input.phase !== 'VOTING') {
    return null;
  }

  const pendingCount = Math.max(0, input.includedCount - input.acceptedCount);
  return {
    includedCount: input.includedCount,
    acceptedCount: input.acceptedCount,
    pendingCount,
  };
}

export function toHostActionsDto(input: {
  callerRole: 'HOST' | 'GUEST';
  roomStatus: string;
  phase: string;
  acceptedCount: number;
  pendingCount: number;
}): HostActionsDto | null {
  if (input.callerRole !== 'HOST' || input.phase !== 'VOTING' || input.roomStatus !== 'ACTIVE') {
    return null;
  }

  return {
    canForceFinish: input.acceptedCount >= 2 && input.pendingCount >= 1,
    canAbandon: input.acceptedCount <= 1 && input.pendingCount >= 1,
  };
}

export function toRematchRequestDto(
  req: RematchRequest | null | undefined,
): RematchRequestDto | null {
  if (!req) {
    return null;
  }

  return toRematchDto(req);
}

/**
 * Loads the additive Epic 4 supplementary state for GET /context/state.
 * Isolated in this module to minimize changes to existing Epic 2 context logic.
 *
 * A corrupt stored result must not take the whole state endpoint down for every member of the
 * room: the result card is dropped (logged) and the rest of the state is still served. The strict
 * GET /round/result keeps the 500 for the same case.
 */
export async function loadEpic4Supplement(
  db: PrismaClient | Prisma.TransactionClient,
  room: Room,
  caller: Participant,
  round: Round | null,
): Promise<Epic4StateDto | null> {
  if (!round) {
    return null;
  }

  const isTerminalOutcome = round.phase === 'RESOLVED' || round.phase === 'NO_POSITIVE';
  // The request belongs to the finished round; a COLLECTING rematch keeps showing how it ended.
  const rematchTargetRoundId =
    round.phase === 'COLLECTING' && round.previousRoundId ? round.previousRoundId : round.id;

  const [roundResult, counts, rematchReq] = await Promise.all([
    isTerminalOutcome ? db.roundResult.findUnique({ where: { roundId: round.id } }) : null,
    round.phase === 'VOTING' ? loadVotingCounts(db, round.id) : null,
    db.rematchRequest.findFirst({
      where: { roundId: rematchTargetRoundId },
      orderBy: { createdAt: 'desc' },
    }),
  ]);

  let resultPresentation: ResultPresentationDto | null = null;
  let rematchExcludedPlaceCount: number | null = null;
  if (roundResult) {
    const deckPlaces = await db.deckPlace.findMany({
      where: { deckId: roundResult.deckId },
      orderBy: { rank: 'asc' },
    });
    try {
      resultPresentation = toResultPresentationDto(roundResult, deckPlaces, round.phase);
      if (caller.role === 'HOST' && room.status === 'ACTIVE' && deckPlaces.length > 0) {
        rematchExcludedPlaceCount = deckPlaces.length;
      }
    } catch (err) {
      console.error(`[result] Inconsistent stored result for round ${round.id}; omitting it:`, err);
    }
  }

  const acceptedCount = counts?.acceptedCount ?? 0;
  const pendingCount = counts?.pendingCount ?? 0;

  return {
    resultPresentation,
    votingProgress: toVotingProgressDto({
      phase: round.phase,
      includedCount: counts?.includedCount ?? 0,
      acceptedCount,
    }),
    hostActions: toHostActionsDto({
      callerRole: caller.role,
      roomStatus: room.status,
      phase: round.phase,
      acceptedCount,
      pendingCount,
    }),
    rematchRequest: toRematchRequestDto(rematchReq),
    rematchExcludedPlaceCount,
  };
}
