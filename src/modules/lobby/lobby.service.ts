// src/modules/lobby/lobby.service.ts
// H2: buildLobbyState — queries the DB and returns a consistent LobbyStateDto.
// Always called AFTER a DB mutation commits (api-contract §7.2 — full state, no deltas).
import { prisma } from '../../lib/prisma.js';
import { toParticipantDto, toRoomDto } from '../room/room.mapper.js';
import type { LobbyEventType, LobbyStateDto } from './lobby.types.js';

// ─── State builder (H2) ───────────────────────────────────────────────────────

/**
 * Builds a complete LobbyStateDto from the database.
 * Export for use by the gateway and REST lobby endpoint (H3).
 */
export async function buildLobbyState(
  roomId: string,
  eventType: LobbyEventType,
  changedParticipantId?: string,
  changedNickname?: string,
): Promise<LobbyStateDto> {
  const room = await prisma.room.findUniqueOrThrow({
    where: { id: roomId },
    include: { participants: true },
  });

  // HOST first, then by joinedAt ASC (api-contract §4)
  const sorted = [...room.participants].sort((a, b) => {
    if (a.role === 'HOST' && b.role !== 'HOST') return -1;
    if (b.role === 'HOST' && a.role !== 'HOST') return 1;
    return a.joinedAt.getTime() - b.joinedAt.getTime();
  });

  return {
    room: toRoomDto(room, room.participants.length),
    participants: sorted.map(toParticipantDto),
    lastEvent: {
      type: eventType,
      participantId: changedParticipantId,
      nickname: changedNickname,
    },
  };
}
