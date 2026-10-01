// src/modules/lobby/lobby.types.ts
// Shared types for the lobby module — mirrors api-contract.md §4.

export type LobbyEventType =
  | 'SNAPSHOT'
  | 'PARTICIPANT_JOINED'
  | 'PARTICIPANT_LEFT'
  | 'PARTICIPANT_TIMED_OUT'
  | 'PARTICIPANT_DISCONNECTED'
  | 'PARTICIPANT_RECONNECTED'
  | 'HOST_CHANGED';

export interface ReferencePoint {
  lat: number;
  lng: number;
  label: string;
}

export interface RoomDto {
  roomCode: string;
  /** Share URL per api-contract §9: /join/<code> */
  shareUrl: string;
  referencePoint: ReferencePoint;
  status: 'ACTIVE' | 'EXPIRED' | 'CLOSED';
  maxParticipants: number;
  /** Counts ALL participants including GRACE_PERIOD (they still hold a slot, BR-07) */
  participantCount: number;
  createdAt: string;
  expiresAt: string;
}

export interface ParticipantDto {
  participantId: string;
  nickname: string;
  role: 'HOST' | 'GUEST';
  connectionStatus: 'CONNECTED' | 'GRACE_PERIOD';
  joinedAt: string;
}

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
  connectionStatus: string;
}
