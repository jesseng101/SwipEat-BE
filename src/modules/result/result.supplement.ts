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

  return {
    requestId: req.id,
    roundId: req.roundId,
    status: req.status,
    requestedByParticipantId: req.requestedByParticipantId,
    createdAt: req.createdAt.toISOString(),
    decidedAt: req.decidedAt ? req.decidedAt.toISOString() : null,
  };
}

/**
 * Loads the additive Epic 4 supplementary state for GET /context/state.
 * Isolated in this module to minimize changes to existing Epic 2 context logic.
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
  const isVoting = round.phase === 'VOTING';

  const [roundResult, deckPlaces, votingCounts, rematchReq] = await Promise.all([
    isTerminalOutcome && db.roundResult
      ? db.roundResult.findUnique({ where: { roundId: round.id } })
      : Promise.resolve(null),
    isTerminalOutcome && db.roundResult && db.deckPlace
      ? db.roundResult.findUnique({ where: { roundId: round.id } }).then((res) =>
          res && db.deckPlace
            ? db.deckPlace.findMany({
                where: { deckId: res.deckId },
                orderBy: { rank: 'asc' },
              })
            : [],
        )
      : Promise.resolve([]),
    isVoting
      ? Promise.all([
          db.roundParticipant?.count
            ? db.roundParticipant.count({
                where: { roundId: round.id, excluded: false },
              })
            : Promise.resolve(0),
          db.ballot?.count
            ? db.ballot.count({
                where: { roundId: round.id },
              })
            : Promise.resolve(0),
        ])
      : Promise.resolve([0, 0] as [number, number]),
    db.rematchRequest?.findFirst
      ? db.rematchRequest.findFirst({
          where: { roundId: round.id },
          orderBy: { createdAt: 'desc' },
        })
      : Promise.resolve(null),
  ]);

  const [includedCount, acceptedCount] = votingCounts;
  const pendingCount = Math.max(0, includedCount - acceptedCount);

  const resultPresentation = toResultPresentationDto(roundResult, deckPlaces, round.phase);
  const votingProgress = toVotingProgressDto({
    phase: round.phase,
    includedCount,
    acceptedCount,
  });
  const hostActions = toHostActionsDto({
    callerRole: caller.role,
    roomStatus: room.status,
    phase: round.phase,
    acceptedCount,
    pendingCount,
  });
  const rematchRequest = toRematchRequestDto(rematchReq);

  return {
    resultPresentation,
    votingProgress,
    hostActions,
    rematchRequest,
  };
}
