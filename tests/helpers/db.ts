import type { ConnectionStatus, Room, RoomStatus } from '@prisma/client';

import { generateParticipantToken, generateRoomCode, hashToken } from '../../src/lib/crypto.js';
import { prisma } from '../../src/lib/prisma.js';
import { toNormalizedKey } from '../../src/modules/room/room.validation.js';

/**
 * Test data helpers. Each test creates its own rooms (never a shared fixture),
 * so test files can run in parallel against the same database.
 */

const HOUR = 60 * 60 * 1000;

export const validReferencePoint = {
  lat: 10.7725,
  lng: 106.658,
  label: 'HCMUT – 268 Lý Thường Kiệt',
};

/** Room code not used by any room yet. */
export async function unusedRoomCode(): Promise<string> {
  for (;;) {
    const code = generateRoomCode();
    if (!(await prisma.room.findUnique({ where: { roomCode: code } }))) return code;
  }
}

/** Inserts a room directly, in any state the API itself cannot produce. */
export async function insertRoom(
  options: { status?: RoomStatus; expiresAt?: Date; roomCode?: string } = {},
): Promise<Room> {
  return prisma.room.create({
    data: {
      roomCode: options.roomCode ?? (await unusedRoomCode()),
      refLat: validReferencePoint.lat,
      refLng: validReferencePoint.lng,
      refLabel: validReferencePoint.label,
      status: options.status ?? 'ACTIVE',
      expiresAt: options.expiresAt ?? new Date(Date.now() + 24 * HOUR),
    },
  });
}

export async function insertParticipant(
  roomId: string,
  nickname: string,
  options: { role?: 'HOST' | 'GUEST'; connectionStatus?: ConnectionStatus } = {},
) {
  return prisma.participant.create({
    data: {
      roomId,
      nickname,
      normalizedNickname: toNormalizedKey(nickname),
      role: options.role ?? 'GUEST',
      connectionStatus: options.connectionStatus ?? 'CONNECTED',
      sessionTokenHash: hashToken(generateParticipantToken()),
    },
  });
}

/** Removes the given rooms; participants go with them (ON DELETE CASCADE). */
export async function deleteRooms(roomCodes: Iterable<string>): Promise<void> {
  await prisma.room.deleteMany({ where: { roomCode: { in: [...roomCodes] } } });
}
