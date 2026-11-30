// src/modules/round/force-finish/force-finish.service.ts
// Epic 4 T10 (AB#130): Host Force Finish. Contract section 5.2.

import {
  confirmationRequired,
  insufficientAcceptedBallots,
  invalidPhase,
  invalidRoomCode,
  invalidSession,
  notAParticipant,
  notHost,
  roundAlreadyTerminal,
  validationError,
} from '../../../common/errors.js';
import { ROOM_CODE_PATTERN } from '../../../config/constants.js';
import { hashToken } from '../../../lib/crypto.js';
import { prisma } from '../../../lib/prisma.js';
import { defaultFinalizationDeps } from '../../consensus/finalization.deps.js';
import { finalizeRound, type FinalizationDeps } from '../../consensus/finalization.service.js';
import { emitRoundResolved } from '../../result/result.events.js';
import { toRoundResultDto } from '../../result/result.mapper.js';
import type { RoundCommittedResultDto } from '../../result/result.types.js';
import { lockRoomAndLatestRound } from '../../room/room-transaction.js';
import { assertRoomAvailable } from '../../room/room.availability.js';
import { loadVotingCounts } from '../../voting/voting.counts.js';

export interface ForceFinishDeps {
  prismaClient?: typeof prisma;
  now?: () => Date;
  finalization?: FinalizationDeps;
}

export async function forceFinishRound(
  roomCode: string,
  token: string | undefined,
  body: unknown,
  deps: ForceFinishDeps = {},
): Promise<{ httpStatus: 200 | 201; body: RoundCommittedResultDto }> {
  const db = deps.prismaClient ?? prisma;
  const now = deps.now ? deps.now() : new Date();

  const normalizedCode = roomCode.trim().toUpperCase();
  if (!ROOM_CODE_PATTERN.test(normalizedCode)) throw invalidRoomCode();

  if (!token || typeof token !== 'string') throw invalidSession();
  const participant = await db.participant.findUnique({
    where: { sessionTokenHash: hashToken(token) },
    include: { room: true },
  });
  if (!participant) throw invalidSession();
  if (participant.room.roomCode !== normalizedCode) throw notAParticipant();

  assertRoomAvailable(participant.room, now);

  const tx = await db.$transaction(async (t) => {
    // Lock order room -> latest round; the Host role is read again under the lock (D-09).
    const { room, round, caller } = await lockRoomAndLatestRound(
      t,
      participant.room.id,
      participant.id,
      now,
    );
    if (caller.role !== 'HOST') throw notHost();

    const snapshot = { roundId: round.id, phase: round.phase, roomStateVersion: room.stateVersion };

    // A result that already exists is returned as is (idempotent, BR-14).
    const existing = await t.roundResult.findUnique({ where: { roundId: round.id } });
    if (existing) {
      const view = await loadCommittedView(t, round.id);
      return { created: false, roomId: room.id, roomStateVersion: room.stateVersion, view };
    }

    if (
      round.phase === 'RESOLVED' ||
      round.phase === 'NO_POSITIVE' ||
      round.phase === 'CANCELLED'
    ) {
      throw roundAlreadyTerminal(snapshot);
    }
    if (round.phase !== 'VOTING') throw invalidPhase(snapshot);

    // confirm: missing -> 409, not a boolean or false -> 400 (same order as Abandon).
    if (typeof body !== 'object' || body === null || Array.isArray(body)) {
      throw validationError([{ field: 'confirm', rule: 'invalid_type' }]);
    }
    const candidate = body as { confirm?: unknown };
    if (!('confirm' in candidate) || candidate.confirm === undefined) throw confirmationRequired();
    if (typeof candidate.confirm !== 'boolean') {
      throw validationError([{ field: 'confirm', rule: 'invalid_type' }]);
    }
    if (candidate.confirm === false) {
      throw validationError([{ field: 'confirm', rule: 'must_be_true' }]);
    }

    const { acceptedCount } = await loadVotingCounts(t, round.id);
    if (acceptedCount < 2) {
      throw insufficientAcceptedBallots(snapshot, [
        { field: 'acceptedCount', rule: 'min' },
        { field: 'action', rule: 'OFFER_ABANDON' },
      ]);
    }

    const finalized = await finalizeRound(
      t,
      round.id,
      'HOST_FORCE_FINISH',
      deps.finalization ?? defaultFinalizationDeps,
    );
    const view = await loadCommittedView(t, round.id);
    return {
      created: finalized.created,
      roomId: room.id,
      roomStateVersion: finalized.roomStateVersion,
      view,
    };
  });

  if (tx.created) {
    emitRoundResolved(tx.roomId, {
      roundId: tx.view.roundId,
      roomStateVersion: tx.roomStateVersion,
      resultId: tx.view.resultId,
      phase: tx.view.phase,
    });
  }
  return { httpStatus: tx.created ? 201 : 200, body: tx.view };
}

async function loadCommittedView(
  t: Parameters<Parameters<typeof prisma.$transaction>[0]>[0],
  roundId: string,
): Promise<RoundCommittedResultDto> {
  const round = await t.round.findUniqueOrThrow({
    where: { id: roundId },
    include: { result: true, masterDeck: { include: { places: true } }, room: true },
  });
  return toRoundResultDto(
    { stateVersion: round.room.stateVersion },
    round,
  ) as RoundCommittedResultDto;
}
