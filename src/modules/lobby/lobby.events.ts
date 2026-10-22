/**
 * Hook the room service calls after a membership change is committed.
 * H3 (realtime lobby): broadcasts `lobby:state` to `room:<roomId>`.
 */

import { getIo } from './lobby.gateway.js';
import { buildLobbyState } from './lobby.service.js';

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
  /** Only for HOST_CHANGED events (§7.5) */
  newHostParticipantId?: string;
}

export type ParticipantChangeHook = (roomId: string, event: LobbyEvent) => Promise<void>;

const participantChangeHooks: ParticipantChangeHook[] = [];

export function registerParticipantChangeHook(hook: ParticipantChangeHook): void {
  participantChangeHooks.push(hook);
}

export const lobbyEvents = {
  registerParticipantChangeHook,
  async stateChanged(roomId: string, event: LobbyEvent): Promise<void> {
    try {
      const io = getIo();
      const state = await buildLobbyState(
        roomId,
        event.type,
        event.participantId,
        event.nickname,
        event.newHostParticipantId,
      );
      io.to(`room:${roomId}`).emit('lobby:state', state);

      for (const hook of participantChangeHooks) {
        try {
          await hook(roomId, event);
        } catch (hookErr) {
          console.error(`[socket] Participant change hook error for room ${roomId}:`, hookErr);
        }
      }
    } catch (err) {
      console.error(`[socket] Failed to broadcast state for room ${roomId}:`, err);
    }
  },
};
