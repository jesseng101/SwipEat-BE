// src/modules/result/result.service.ts
// Service logic for GET /rooms/:roomCode/round/result (E4-T07).
// Snapshot consistency boundary for room version, latest round, and committed result.

import { Prisma } from '@prisma/client';
import {
  contextNotStarted,
  invalidRoomCode,
  invalidSession,
  notAParticipant,
} from '../../common/errors.js';
import { ROOM_CODE_PATTERN } from '../../config/constants.js';
import { hashToken } from '../../lib/crypto.js';
import { prisma } from '../../lib/prisma.js';
import { assertRoomAvailable } from '../room/room.availability.js';
import { toRoundResultDto } from './result.mapper.js';
import type { RoundResultDto } from './result.types.js';

/**
 * Loads the current round result snapshot for any authenticated room member.
 *
 * Snapshot Consistency Architecture:
 * - Executes within an interactive transaction with explicit RepeatableRead isolation
 *   (Prisma.TransactionIsolationLevel.RepeatableRead).
 * - All reads are scoped to `tx`: session/participant lookup, room availability & stateVersion,
 *   latest round, round result, and locked deck place ranks.
 * - This ensures repeatable read semantics without non-repeatable reads or skew between room stateVersion
 *   and round result data. Note: does not take write locks (FOR UPDATE); uses MVCC RepeatableRead snapshot.
 *
 * In-Transaction Guard Checks:
 * 1. INVALID_ROOM_CODE (400): Malformed room code pattern.
 * 2. INVALID_SESSION (401): Missing token or no matching participant session hash.
 * 3. NOT_A_PARTICIPANT (403): Token participant belongs to a different room.
 * 4. ROOM_CLOSED (410) / ROOM_EXPIRED (410): Re-evaluated within transaction at current time.
 * 5. CONTEXT_NOT_STARTED (409): Room has not started any round yet.
 *
 * Peer Equity:
 * - Readable equally by included voters, waiting participants, excluded participants,
 *   and current Host (even if outside roster).
 * - Reads LATEST round by roundNo DESC (not latest non-cancelled).
 * - Strict peer payload mapper (12 fields committed, 3 fields pre-result).
 */
export async function getLatestRoundResult(
  roomCode: string,
  token: string | undefined,
): Promise<RoundResultDto> {
  const normalizedCode = roomCode.trim().toUpperCase();
  if (!ROOM_CODE_PATTERN.test(normalizedCode)) {
    throw invalidRoomCode();
  }

  if (!token || typeof token !== 'string') {
    throw invalidSession();
  }

  const tokenHash = hashToken(token);

  return prisma.$transaction(
    async (tx) => {
      // 1. Authenticate participant and retrieve room inside transaction snapshot
      const participant = await tx.participant.findUnique({
        where: { sessionTokenHash: tokenHash },
        include: { room: true },
      });

      if (!participant) {
        throw invalidSession();
      }

      if (participant.room.roomCode !== normalizedCode) {
        throw notAParticipant();
      }

      // 2. Re-verify room availability inside the transaction consistency boundary
      assertRoomAvailable(participant.room, new Date());

      const roomId = participant.room.id;

      // 3. Re-read room stateVersion from tx
      const dbRoom = await tx.room.findUnique({
        where: { id: roomId },
        select: { stateVersion: true },
      });

      // 4. Read latest round (by roundNo DESC) with result and locked deck places
      const latestRound = await tx.round.findFirst({
        where: { roomId },
        orderBy: { roundNo: 'desc' },
        include: {
          result: true,
          masterDeck: {
            include: {
              places: {
                select: { placeId: true, rank: true },
                orderBy: { rank: 'asc' },
              },
            },
          },
        },
      });

      if (!latestRound) {
        throw contextNotStarted();
      }

      const stateVersion = dbRoom?.stateVersion ?? participant.room.stateVersion ?? 0;

      return toRoundResultDto({ stateVersion }, latestRound);
    },
    {
      isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
    },
  );
}
