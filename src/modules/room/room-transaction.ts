// src/modules/room/room-transaction.ts
// Reusable transactional availability and locking checks for Epic 4 commands (T09, BR-27, AC-05.6).

import type { Participant, Prisma, Room, Round } from '@prisma/client';

import { contextNotStarted, notHost } from '../../common/errors.js';
import { assertRoomAvailable } from './room.availability.js';

export interface RoomRoundLockResult {
  room: Room;
  round: Round;
  caller: Participant;
}

/**
 * Standard lock sequence and availability checks for Epic 4 commands:
 * 1. Takes row lock on Room (FOR UPDATE)
 * 2. Re-reads room and validates room is ACTIVE and not expired (assertRoomAvailable)
 * 3. Finds latest round in room (without filtering CANCELLED) and takes row lock (FOR UPDATE)
 * 4. Re-reads caller participant to check current room role (Host vs Guest)
 *
 * Ensures consistent lock ordering (Room -> Round) across all Epic 4 operations to prevent deadlocks.
 */
export async function lockRoomAndLatestRound(
  tx: Prisma.TransactionClient,
  roomId: string,
  callerParticipantId: string,
  now: Date = new Date(),
): Promise<RoomRoundLockResult> {
  await tx.$queryRaw`SELECT room_id FROM rooms WHERE room_id = ${roomId}::uuid FOR UPDATE`;
  const room = await tx.room.findUnique({ where: { id: roomId } });
  assertRoomAvailable(room, now);

  const latest = await tx.round.findFirst({
    where: { roomId },
    orderBy: { roundNo: 'desc' },
  });
  if (!latest) {
    throw contextNotStarted();
  }

  await tx.$queryRaw`SELECT round_id FROM rounds WHERE round_id = ${latest.id}::uuid FOR UPDATE`;
  const round = await tx.round.findUnique({ where: { id: latest.id } });
  if (!round) {
    throw contextNotStarted();
  }

  const caller = await tx.participant.findUnique({ where: { id: callerParticipantId } });
  if (!caller) {
    throw notHost();
  }

  return { room, round, caller };
}
