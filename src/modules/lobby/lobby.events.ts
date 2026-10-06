/**
 * Hook the room service calls after a membership change is committed.
 * Stub for now: H3 (realtime lobby) fills it in to broadcast `lobby:state`
 * to `room:<roomId>`. Keep the signature stable.
 */

export type LobbyEventType =
  | 'SNAPSHOT'
  | 'PARTICIPANT_JOINED'
  | 'PARTICIPANT_LEFT'
  | 'PARTICIPANT_TIMED_OUT'
  | 'PARTICIPANT_DISCONNECTED'
  | 'PARTICIPANT_RECONNECTED'
  | 'HOST_CHANGED';

export interface LobbyEvent {
  type: LobbyEventType;
  participantId?: string;
  nickname?: string;
}

import { getIo } from './lobby.gateway.js';
import { buildLobbyState } from './lobby.service.js';

export const lobbyEvents = {
  async stateChanged(roomId: string, event: LobbyEvent): Promise<void> {
    try {
      const io = getIo();
      const state = await buildLobbyState(roomId, event.type);
      io.to(`room:${roomId}`).emit('lobby:state', state);
    } catch (err) {
      console.error(`[socket] Failed to broadcast state for room ${roomId}:`, err);
    }
  },
};
