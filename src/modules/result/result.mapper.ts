// src/modules/result/result.mapper.ts
// Pure mapper for strict §9.1 peer result payload (E4-T07).
// Guarantees explicit allowlist mapping, rejection of inconsistent snapshots, and no raw ORM leaks.

import type { RoundResult, RoundPhase as PrismaRoundPhase } from '@prisma/client';
import { AppError } from '../../common/errors.js';
import type {
  ResolutionMethod,
  ResolutionTrigger,
  RoundCommittedResultDto,
  RoundPreResultDto,
  RoundResultDto,
} from './result.types.js';

export interface MapperRoundInput {
  id: string;
  phase: PrismaRoundPhase | string;
  result?: RoundResult | null;
  masterDeck?: {
    places: { placeId: string; rank: number }[];
  } | null;
  deck?: {
    places: { placeId: string; rank: number }[];
  } | null;
}

export interface MapperRoomInput {
  stateVersion: number;
}

/**
 * Validates the stored result snapshot consistency.
 * Reject inconsistent stored snapshots safely without guessing winners or scores.
 */
export function assertConsistentSnapshot(
  phase: string,
  result: RoundResult,
  deckRankMap?: Map<string, number>,
): void {
  if (result.includedVoterCount < 0 || result.acceptedVoterCount < 0) {
    throw new AppError('INTERNAL_ERROR', 500, 'Inconsistent stored snapshot: negative voter count');
  }

  if (result.acceptedVoterCount > result.includedVoterCount) {
    throw new AppError(
      'INTERNAL_ERROR',
      500,
      'Inconsistent stored snapshot: acceptedVoterCount cannot exceed includedVoterCount',
    );
  }

  if (phase === 'NO_POSITIVE') {
    if (result.winnerPlaceId !== null) {
      throw new AppError(
        'INTERNAL_ERROR',
        500,
        'Inconsistent stored snapshot: NO_POSITIVE phase must have null winnerPlaceId',
      );
    }
    if (result.method !== 'NONE') {
      throw new AppError(
        'INTERNAL_ERROR',
        500,
        'Inconsistent stored snapshot: NO_POSITIVE phase must have method NONE',
      );
    }
    if (Array.isArray(result.tiedTopPlaceIds) && result.tiedTopPlaceIds.length > 0) {
      throw new AppError(
        'INTERNAL_ERROR',
        500,
        'Inconsistent stored snapshot: NO_POSITIVE phase cannot have tiedTopPlaceIds',
      );
    }
  }

  if (result.method !== 'ROULETTE') {
    if (Array.isArray(result.tiedTopPlaceIds) && result.tiedTopPlaceIds.length > 0) {
      throw new AppError(
        'INTERNAL_ERROR',
        500,
        'Inconsistent stored snapshot: non-ROULETTE method cannot have tiedTopPlaceIds',
      );
    }
  }

  if (phase === 'RESOLVED') {
    if (!result.winnerPlaceId || typeof result.winnerPlaceId !== 'string') {
      throw new AppError(
        'INTERNAL_ERROR',
        500,
        'Inconsistent stored snapshot: RESOLVED phase missing winnerPlaceId',
      );
    }
    if (result.method === 'NONE') {
      throw new AppError(
        'INTERNAL_ERROR',
        500,
        'Inconsistent stored snapshot: RESOLVED phase cannot have method NONE',
      );
    }
    if (result.method === 'ROULETTE') {
      if (!Array.isArray(result.tiedTopPlaceIds) || result.tiedTopPlaceIds.length < 2) {
        throw new AppError(
          'INTERNAL_ERROR',
          500,
          'Inconsistent stored snapshot: ROULETTE method requires at least 2 tied places',
        );
      }
      const uniqueTies = new Set(result.tiedTopPlaceIds);
      if (uniqueTies.size !== result.tiedTopPlaceIds.length) {
        throw new AppError(
          'INTERNAL_ERROR',
          500,
          'Inconsistent stored snapshot: duplicate place IDs in tiedTopPlaceIds',
        );
      }
      if (!result.tiedTopPlaceIds.includes(result.winnerPlaceId)) {
        throw new AppError(
          'INTERNAL_ERROR',
          500,
          'Inconsistent stored snapshot: ROULETTE winner must be in tiedTopPlaceIds',
        );
      }
      if (deckRankMap) {
        for (const tieId of result.tiedTopPlaceIds) {
          if (!deckRankMap.has(tieId)) {
            throw new AppError(
              'INTERNAL_ERROR',
              500,
              'Inconsistent stored snapshot: ROULETTE tiedTopPlaceIds contains place not in locked deck',
            );
          }
        }
      }
    }
    if (deckRankMap && !deckRankMap.has(result.winnerPlaceId)) {
      throw new AppError(
        'INTERNAL_ERROR',
        500,
        'Inconsistent stored snapshot: winnerPlaceId not in locked deck',
      );
    }
  }
}

/**
 * Maps a round and room state to the strict §9.1 peer result payload.
 * Returns exactly 12 fields when a terminal result is committed,
 * or exactly 3 fields { roundId, phase, roomStateVersion } before result.
 */
export function toRoundResultDto(room: MapperRoomInput, round: MapperRoundInput): RoundResultDto {
  const result = round.result;

  // Check if a committed terminal result exists
  const hasCommittedResult =
    Boolean(result) && (round.phase === 'RESOLVED' || round.phase === 'NO_POSITIVE');

  if (!hasCommittedResult || !result) {
    // Exactly 3 fields before result (Spec §9.1, task B.1)
    const preResult: RoundPreResultDto = {
      roundId: round.id,
      phase: round.phase as RoundPreResultDto['phase'],
      roomStateVersion: room.stateVersion,
    };
    return preResult;
  }

  // Build deck rank lookup if deck places provided (masterDeck or deck)
  const deck = round.masterDeck ?? round.deck;
  let deckRankMap: Map<string, number> | undefined;
  if (deck?.places) {
    deckRankMap = new Map(deck.places.map((p) => [p.placeId, p.rank]));
  }

  // Validate consistency of stored snapshot
  assertConsistentSnapshot(round.phase, result, deckRankMap);

  // Derive tiedTopPlaceIds: only for ROULETTE, ordered by immutable deck rank; otherwise []
  let tiedTopPlaceIds: string[] = [];
  if (result.method === 'ROULETTE' && Array.isArray(result.tiedTopPlaceIds)) {
    if (deckRankMap) {
      tiedTopPlaceIds = [...result.tiedTopPlaceIds].sort((a, b) => {
        const rankA = deckRankMap?.get(a) ?? Number.MAX_SAFE_INTEGER;
        const rankB = deckRankMap?.get(b) ?? Number.MAX_SAFE_INTEGER;
        return rankA - rankB;
      });
    } else {
      tiedTopPlaceIds = [...result.tiedTopPlaceIds];
    }
  }

  // Derive winnerPlaceId and winnerPlaceSnapshotRef
  const winnerPlaceId = round.phase === 'RESOLVED' ? result.winnerPlaceId : null;
  const winnerPlaceSnapshotRef =
    winnerPlaceId !== null ? `${result.deckId}/${winnerPlaceId}` : null;

  // Exactly 12 fields constructed via explicit property assignments (never spreading raw ORM)
  const committed: RoundCommittedResultDto = {
    roundId: round.id,
    deckId: result.deckId,
    roomStateVersion: room.stateVersion,
    resultId: result.id,
    phase: round.phase as RoundCommittedResultDto['phase'],
    trigger: result.trigger as ResolutionTrigger,
    method: result.method as ResolutionMethod,
    includedVoterCount: result.includedVoterCount,
    acceptedVoterCount: result.acceptedVoterCount,
    winnerPlaceId,
    winnerPlaceSnapshotRef,
    tiedTopPlaceIds,
  };

  return committed;
}
