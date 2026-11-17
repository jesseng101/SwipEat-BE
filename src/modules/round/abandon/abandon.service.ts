// src/modules/round/abandon/abandon.service.ts
// Epic 4 T25 (AB#129): Abandon Voting API

import {
  abandonNotAllowed,
  confirmationRequired,
  contextNotStarted,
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
import { bumpRoomStateVersion } from '../../room/room-state-version.js';
import { assertRoomAvailable } from '../../room/room.availability.js';
import { emitRoundAbandoned } from './abandon.events.js';
import type { AbandonRoundResultDto } from './abandon.types.js';

export interface AbandonDeps {
  prismaClient?: typeof prisma;
  now?: () => Date;
}

export async function abandonRound(
  roomCode: string,
  token: string | undefined,
  body: unknown,
  deps: AbandonDeps = {},
): Promise<{ httpStatus: number; body: AbandonRoundResultDto }> {
  const db = deps.prismaClient ?? prisma;
  const now = deps.now ? deps.now() : new Date();

  // 1. INVALID_ROOM_CODE
  const normalizedCode = roomCode.trim().toUpperCase();
  if (!ROOM_CODE_PATTERN.test(normalizedCode)) {
    throw invalidRoomCode();
  }

  // 2. INVALID_SESSION -> NOT_A_PARTICIPANT
  if (!token || typeof token !== 'string') {
    throw invalidSession();
  }
  const tokenHash = hashToken(token);
  const participant = await db.participant.findUnique({
    where: { sessionTokenHash: tokenHash },
    include: { room: true },
  });
  if (!participant) {
    throw invalidSession();
  }
  if (participant.room.roomCode !== normalizedCode) {
    throw notAParticipant();
  }

  // Pre-check room availability before entering transaction
  assertRoomAvailable(participant.room, now);

  // Execute in interactive transaction with row locks
  const txResult = await db.$transaction(async (tx) => {
    // Lock room
    await tx.$queryRaw`SELECT room_id FROM rooms WHERE room_id = ${participant.room.id}::uuid FOR UPDATE`;
    const dbRoom = await tx.room.findUnique({ where: { id: participant.room.id } });
    assertRoomAvailable(dbRoom, now);

    // Lock caller participant & verify current Host under lock (even if outside roster)
    const dbCaller = await tx.participant.findUnique({ where: { id: participant.id } });
    if (!dbCaller || dbCaller.role !== 'HOST') {
      throw notHost();
    }

    // Find latest round (without filtering CANCELLED)
    const latestRound = await tx.round.findFirst({
      where: { roomId: participant.room.id },
      orderBy: { roundNo: 'desc' },
    });
    if (!latestRound) {
      throw contextNotStarted();
    }

    // Lock latest round
    await tx.$queryRaw`SELECT round_id FROM rounds WHERE round_id = ${latestRound.id}::uuid FOR UPDATE`;
    const round = await tx.round.findUnique({ where: { id: latestRound.id } });
    if (!round) {
      throw contextNotStarted();
    }

    // Step 6: Idempotent replay of same latest CANCELLED returns 200 with same state and no extra emit/version
    if (round.phase === 'CANCELLED') {
      return {
        replayed: true,
        body: {
          roundId: round.id,
          phase: 'CANCELLED' as const,
          roomStateVersion: dbRoom.stateVersion,
        },
      };
    }

    // Step 7: Phase checks
    if (round.phase === 'RESOLVED' || round.phase === 'NO_POSITIVE') {
      throw roundAlreadyTerminal({
        roundId: round.id,
        phase: round.phase,
        roomStateVersion: dbRoom.stateVersion,
      });
    }

    if (round.phase !== 'VOTING') {
      throw invalidPhase({
        roundId: round.id,
        phase: round.phase,
        roomStateVersion: dbRoom.stateVersion,
      });
    }

    // Confirm validation: documented guard priority
    // Missing confirm -> CONFIRMATION_REQUIRED (409)
    // False or non-boolean confirm -> VALIDATION_ERROR (400)
    if (typeof body !== 'object' || body === null || Array.isArray(body)) {
      throw validationError([{ field: 'confirm', rule: 'invalid_type' }]);
    }
    const candidate = body as { confirm?: unknown };
    if (!('confirm' in candidate) || candidate.confirm === undefined) {
      throw confirmationRequired();
    }
    if (typeof candidate.confirm !== 'boolean') {
      throw validationError([{ field: 'confirm', rule: 'invalid_type' }]);
    }
    if (candidate.confirm === false) {
      throw validationError([{ field: 'confirm', rule: 'must_be_true' }]);
    }

    // Step 8: Roster and ballot checks
    // Count accepted ballots (including departed voters with participantId === null)
    const acceptedBallots = await tx.ballot.findMany({
      where: { roundId: round.id },
      select: { id: true, participantId: true },
    });
    const acceptedCount = acceptedBallots.length;

    // Count pending participants
    const includedParticipants = await tx.roundParticipant.findMany({
      where: { roundId: round.id, excluded: false },
    });
    const submittedIds = new Set(acceptedBallots.map((b) => b.participantId).filter(Boolean));
    const pendingParticipants = includedParticipants.filter(
      (p) => !submittedIds.has(p.participantId),
    );
    const pendingCount = pendingParticipants.length;

    if (acceptedCount >= 2) {
      throw abandonNotAllowed(
        {
          roundId: round.id,
          phase: round.phase,
          roomStateVersion: dbRoom.stateVersion,
        },
        acceptedCount,
      );
    }

    if (pendingCount < 1) {
      throw abandonNotAllowed(
        {
          roundId: round.id,
          phase: round.phase,
          roomStateVersion: dbRoom.stateVersion,
        },
        acceptedCount,
        'Abandon is not allowed when there are no pending participants.',
      );
    }

    // Mutate round to CANCELLED, no RoundResult, preserve ballot audit
    await tx.round.update({
      where: { id: round.id },
      data: { phase: 'CANCELLED' },
    });

    // Bump roomStateVersion once via shared helper
    const newVersion = await bumpRoomStateVersion(tx, participant.room.id);

    return {
      replayed: false,
      body: {
        roundId: round.id,
        phase: 'CANCELLED' as const,
        roomStateVersion: newVersion,
      },
    };
  });

  // After commit emit round:abandoned {roundId,roomStateVersion} to all room sockets (only on fresh mutation, not replay)
  if (!txResult.replayed) {
    emitRoundAbandoned(participant.room.id, txResult.body.roundId, txResult.body.roomStateVersion);
  }

  return {
    httpStatus: 200,
    body: txResult.body,
  };
}
