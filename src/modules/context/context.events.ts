// src/modules/context/context.events.ts
// Broadcasts Socket.IO events for EPIC 2 (docs/api-contract-epic2.md §8).

import { getIo } from '../lobby/lobby.gateway.js';
import type { ContextEventType, ContextStatusDto, MyCriteriaDto } from './context.types.js';

export interface ContextEventData {
  type: ContextEventType;
  participantId?: string;
  nickname?: string;
  newHostParticipantId?: string;
}

export const contextEvents = {
  started(roomId: string, status: ContextStatusDto): void {
    try {
      getIo().to(`room:${roomId}`).emit('context:started', { status });
    } catch (err) {
      console.error(`[socket] Failed to broadcast context:started for room ${roomId}:`, err);
    }
  },

  statusChanged(roomId: string, status: ContextStatusDto, lastEvent: ContextEventData): void {
    try {
      getIo().to(`room:${roomId}`).emit('context:status-changed', {
        status,
        lastEvent,
      });
    } catch (err) {
      console.error(`[socket] Failed to broadcast context:status-changed for room ${roomId}:`, err);
    }
  },

  cancelled(
    roomId: string,
    roundNo: number,
    roundId?: string,
    roomStateVersion?: number,
  ): void {
    try {
      getIo()
        .to(`room:${roomId}`)
        .emit('context:cancelled', {
          roundNo,
          ...(roundId !== undefined && { roundId }),
          ...(roomStateVersion !== undefined && { roomStateVersion }),
        });
    } catch (err) {
      console.error(`[socket] Failed to broadcast context:cancelled for room ${roomId}:`, err);
    }
  },

  criteriaUpdated(participantId: string, criteria: MyCriteriaDto): void {
    try {
      getIo().to(`participant:${participantId}`).emit('criteria:updated', { criteria });
    } catch (err) {
      console.error(
        `[socket] Failed to send criteria:updated to participant ${participantId}:`,
        err,
      );
    }
  },
};
