// src/modules/lobby/lobby.types.ts
// Shared types for the lobby module — mirrors api-contract.md §4.
// RoomDto and ParticipantDto are re-exported from room.mapper.ts to avoid drift.
// LobbyEventType is re-exported from lobby.events.ts.

import type { Participant } from '@prisma/client';

import type { ParticipantDto, RoomDto } from '../room/room.mapper.js';
import type { LobbyEventType } from './lobby.events.js';

export type { LobbyEventType } from './lobby.events.js';
export type { ParticipantDto, RoomDto } from '../room/room.mapper.js';

export interface LobbyStateDto {
  room: RoomDto;
  /** HOST first, then by joinedAt ASC (api-contract §4) */
  participants: ParticipantDto[];
  lastEvent: {
    type: LobbyEventType;
    participantId?: string;
    nickname?: string;
  };
}

// ─── Socket.IO typed interfaces ───────────────────────────────────────────────

export interface ServerToClientEvents {
  'lobby:state': (state: LobbyStateDto) => void;
  'room:expired': (payload: { roomCode: string }) => void;
}

export interface ClientToServerEvents {
  'lobby:sync': (payload: Record<string, never>, ack: (state: LobbyStateDto) => void) => void;
}

export interface SocketData {
  participantId: string;
  roomId: string;
  roomCode: string;
  connectionStatus: Participant['connectionStatus'];
}
