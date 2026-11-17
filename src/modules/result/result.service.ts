// src/modules/result/result.service.ts
// Service logic for GET /rooms/:roomCode/round/result (E4-T07).
// Atomic read snapshot for room version, latest round, and committed result.

import { contextNotStarted } from '../../common/errors.js';
import { prisma } from '../../lib/prisma.js';
import { authenticateParticipant } from '../context/context.service.js';
import { toRoundResultDto } from './result.mapper.js';
import type { RoundResultDto } from './result.types.js';

/**
 * Loads the current round result snapshot for any room participant.
 *
 * Guard checks (via authenticateParticipant):
 * 1. INVALID_ROOM_CODE
 * 2. INVALID_SESSION -> NOT_A_PARTICIPANT
 * 3. ROOM_CLOSED -> ROOM_EXPIRED
 *
 * Requirements:
 * - Readable by any current room member (included, waiting, excluded, outside-roster Host).
 * - Reads LATEST round by roundNo DESC (not latest non-cancelled).
 * - Atomic read snapshot of room stateVersion, round, and result.
 * - If no round exists in the room: throws 409 CONTEXT_NOT_STARTED.
 * - Strict peer payload mapper (12 fields committed, 3 fields pre-result).
 */
export async function getLatestRoundResult(
  roomCode: string,
  token: string | undefined,
): Promise<RoundResultDto> {
  const { room } = await authenticateParticipant(roomCode, token);

  return prisma.$transaction(async (tx) => {
    const dbRoom = await tx.room.findUnique({
      where: { id: room.id },
      select: { stateVersion: true },
    });

    const latestRound = await tx.round.findFirst({
      where: { roomId: room.id },
      orderBy: { roundNo: 'desc' },
      include: {
        result: true,
        deck: {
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

    const stateVersion = dbRoom?.stateVersion ?? room.stateVersion ?? 0;

    return toRoundResultDto({ stateVersion }, latestRound);
  });
}
