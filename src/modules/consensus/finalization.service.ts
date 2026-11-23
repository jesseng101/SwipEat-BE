// E4-T05: atomic cutoff. Runs inside the caller's transaction (Submit Ballot for ALL_SUBMITTED,
// Force Finish for HOST_FORCE_FINISH). Lock order is room, then round, the same as every other
// writer. Either the whole result is committed or nothing is (BR-20, VE-11).

import type { Prisma, ResolutionMethod, ResolutionTrigger, RoundResult } from '@prisma/client';

import {
  insufficientAcceptedBallots,
  invalidPhase,
  roundAlreadyTerminal,
} from '../../common/errors.js';
import { assertRoomAvailable } from '../room/room.availability.js';
import { bumpRoomStateVersion } from '../room/room-state-version.js';

export interface FrozenBallot {
  choices: { placeId: string; decision: 'LIKE' | 'PASS' }[];
  superLikePlaceId: string | null;
}

export interface ScoreOutcome {
  scores: Record<string, number>;
  /** Places with the top score, in deck order. */
  tiedTop: string[];
  outcome: 'DIRECT_SCORE' | 'ROULETTE' | 'NO_POSITIVE';
}

/** Supplied by E4-T03 (scorer) and E4-T04 (tie resolver); injected so this module stays testable. */
export interface FinalizationDeps {
  score(deckPlaceIds: readonly string[], ballots: readonly FrozenBallot[]): ScoreOutcome;
  draw(tiedTop: readonly string[]): { winnerPlaceId: string; drawIndex: number };
  now?: () => Date;
}

export interface FinalizationResult {
  /** False when the result already existed (idempotent replay). */
  created: boolean;
  result: RoundResult;
  roomStateVersion: number;
}

export async function finalizeRound(
  tx: Prisma.TransactionClient,
  roundId: string,
  trigger: ResolutionTrigger,
  deps: FinalizationDeps,
): Promise<FinalizationResult> {
  const probe = await tx.round.findUniqueOrThrow({ where: { id: roundId } });
  await tx.$queryRaw`SELECT room_id FROM rooms WHERE room_id = ${probe.roomId}::uuid FOR UPDATE`;
  await tx.$queryRaw`SELECT round_id FROM rounds WHERE round_id = ${roundId}::uuid FOR UPDATE`;

  const room = await tx.room.findUniqueOrThrow({ where: { id: probe.roomId } });
  const round = await tx.round.findUniqueOrThrow({ where: { id: roundId } });

  // A committed result always stands, even if the room expired afterwards (BR-27, VE-07).
  const existing = await tx.roundResult.findUnique({ where: { roundId } });
  if (existing) return { created: false, result: existing, roomStateVersion: room.stateVersion };

  if (round.phase !== 'VOTING') {
    const snapshot = {
      roundId: round.id,
      phase: round.phase,
      roomStateVersion: room.stateVersion,
    };
    throw ['RESOLVED', 'NO_POSITIVE', 'CANCELLED'].includes(round.phase)
      ? roundAlreadyTerminal(snapshot)
      : invalidPhase(snapshot);
  }
  const cutoffAt = (deps.now ?? (() => new Date()))();
  assertRoomAvailable(room, cutoffAt);

  const deck = await tx.masterDeck.findUniqueOrThrow({
    where: { roundId },
    include: { places: { orderBy: { rank: 'asc' }, select: { placeId: true } } },
  });
  const deckPlaceIds = deck.places.map((p) => p.placeId);

  // Freeze: every accepted ballot of the round and deck. A ballot of a voter who left stays
  // (BR-37, participantId is NULL); a ballot of a participant excluded from the round never
  // counts (AC-01.3).
  const ballots = await tx.ballot.findMany({
    where: {
      roundId,
      deckId: deck.id,
      OR: [
        { participantId: null },
        { participant: { roundParticipants: { none: { roundId, excluded: true } } } },
      ],
    },
    orderBy: [{ acceptedAt: 'asc' }, { id: 'asc' }],
    include: { choices: { select: { placeId: true, decision: true } } },
  });

  // No accepted ballot, no resolution (spec "Zero accepted ballots: not eligible for
  // finalization", AC-07.3). The callers check this first; this keeps the invariant here too.
  if (ballots.length === 0) {
    throw insufficientAcceptedBallots(
      { roundId: round.id, phase: round.phase, roomStateVersion: room.stateVersion },
      [{ field: 'ballots', rule: 'NO_ACCEPTED_BALLOT' }],
      'No accepted ballot exists, so this round cannot be finalized.',
    );
  }

  // Included roster: members still in the round plus counted ballots of voters who left.
  const stillIncluded = await tx.roundParticipant.count({ where: { roundId, excluded: false } });
  const leftWithBallot = ballots.filter((b) => b.participantId === null).length;
  const includedVoterCount = Math.max(stillIncluded + leftWithBallot, ballots.length);

  const scored = deps.score(deckPlaceIds, ballots);

  let method: ResolutionMethod;
  let winnerPlaceId: string | null = null;
  let drawIndex: number | null = null;
  let tiedTopPlaceIds: string[] = [];
  if (scored.outcome === 'DIRECT_SCORE') {
    method = 'DIRECT_SCORE';
    winnerPlaceId = scored.tiedTop[0] ?? null;
  } else if (scored.outcome === 'ROULETTE') {
    method = 'ROULETTE';
    tiedTopPlaceIds = [...scored.tiedTop];
    const drawn = deps.draw(tiedTopPlaceIds);
    winnerPlaceId = drawn.winnerPlaceId;
    drawIndex = drawn.drawIndex;
  } else {
    method = 'NONE';
  }

  const result = await tx.roundResult.create({
    data: {
      roundId,
      deckId: deck.id,
      trigger,
      method,
      cutoffAt,
      includedVoterCount,
      acceptedVoterCount: ballots.length,
      countedBallotIds: ballots.map((b) => b.id),
      scores: scored.scores,
      tiedTopPlaceIds,
      drawIndex,
      winnerPlaceId,
    },
  });
  await tx.round.update({
    where: { id: roundId },
    data: { phase: method === 'NONE' ? 'NO_POSITIVE' : 'RESOLVED' },
  });
  const roomStateVersion = await bumpRoomStateVersion(tx, room.id);
  return { created: true, result, roomStateVersion };
}
