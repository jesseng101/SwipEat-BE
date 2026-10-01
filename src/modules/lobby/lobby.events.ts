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

export const lobbyEvents = {
  async stateChanged(_roomId: string, _event: LobbyEvent): Promise<void> {
    // Filled in by H3.
  },
};
