// src/modules/lobby/lobby.service.ts
// H2: buildLobbyState — queries the DB and returns a consistent LobbyStateDto.
// Always called AFTER a DB mutation commits (api-contract §7.2 — full state, no deltas).
//
// TODO(rebase-after-PR6): After PR #6 is merged into dev, rebase this branch and:
//   1. Remove toRoomDto() and toParticipantDto() defined below.
//   2. Import them from the canonical location in PR #6 (e.g. src/modules/room/room.dto.ts).
//   3. Update buildLobbyState() to use those imports instead.

import { env } from '../../config/env.js';
import { prisma } from '../../lib/prisma.js';
import type { LobbyEventType, LobbyStateDto, ParticipantDto, RoomDto } from './lobby.types.js';

// ─── DTO mappers (reuse shapes agreed with FE in api-contract §4) ─────────────

export function toRoomDto(
  room: {
    roomCode: string;
    refLat: number;
    refLng: number;
    refLabel: string;
    status: string;
    maxParticipants: number;
    createdAt: Date;
    expiresAt: Date;
  },
  participantCount: number,
): RoomDto {
  return {
    roomCode: room.roomCode,
    shareUrl: `${env.FRONTEND_URL}/join/${room.roomCode}`,
    referencePoint: { lat: room.refLat, lng: room.refLng, label: room.refLabel },
    status: room.status as RoomDto['status'],
    maxParticipants: room.maxParticipants,
    participantCount,
    createdAt: room.createdAt.toISOString(),
    expiresAt: room.expiresAt.toISOString(),
  };
}

export function toParticipantDto(p: {
  id: string;
  nickname: string;
  role: string;
  connectionStatus: string;
  joinedAt: Date;
}): ParticipantDto {
  return {
    participantId: p.id,
    nickname: p.nickname,
    role: p.role as ParticipantDto['role'],
    connectionStatus: p.connectionStatus as ParticipantDto['connectionStatus'],
    joinedAt: p.joinedAt.toISOString(),
  };
}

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

// ─── Stub for H3: REST join → broadcast ──────────────────────────────────────
// lobbyEvents.stateChanged() will be implemented in H3 (next PR).
export const lobbyEvents = {
  stateChanged: (_roomId: string): void => {
    // TODO(H3): wire Socket.IO broadcast when REST join endpoint calls this.
  },
};
