// src/modules/lobby/lobby.types.ts
// Shared types for the lobby module — mirrors api-contract.md §4.
// RoomDto and ParticipantDto are re-exported from room.mapper.ts to avoid drift.
// LobbyEventType is re-exported from lobby.events.ts.
import type { Participant } from '@prisma/client';
import type { ContextServerToClientEvents } from '../context/context.types.js';
import type { RoundResolvedEventPayload } from '../result/result.types.js';
import type { ParticipantDto, RoomDto } from '../room/room.mapper.js';
import type { RematchEventPayload } from '../rematch/rematch.types.js';
import type { VoteStatusChangedPayload, VotingTerminatedPayload } from '../voting/voting.types.js';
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
    /** Only for HOST_CHANGED events (§7.5) */
    newHostParticipantId?: string;
  };
}

// ─── Socket.IO typed interfaces ───────────────────────────────────────────────

export interface ServerToClientEvents extends ContextServerToClientEvents {
  'lobby:state': (state: LobbyStateDto) => void;
  'session:ended': (payload: { reason: 'LEFT' }) => void;
  'room:closed': (payload: { roomCode: string }) => void;
  'room:expired': (payload: { roomCode: string }) => void;
  'vote:status-changed': (payload: VoteStatusChangedPayload) => void;
  'voting:terminated': (payload: VotingTerminatedPayload) => void;
  'rematch:requested': (payload: RematchEventPayload) => void;
  'rematch:declined': (payload: RematchEventPayload) => void;
  'round:resolved': (payload: RoundResolvedEventPayload) => void;
  'round:abandoned': (payload: { roundId: string; roomStateVersion: number }) => void;
}

export interface ClientToServerEvents {
  'lobby:sync': (
    payload: Record<string, never>,
    ack: (state: LobbyStateDto | { error: { code: string; message: string } }) => void,
  ) => void;
}

export interface SocketData {
  participantId: string;
  roomId: string;
  roomCode: string;
  connectionStatus: Participant['connectionStatus'];
  endedByServer?: boolean;
}
