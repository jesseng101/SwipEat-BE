// src/modules/rematch/rematch.events.ts
// Post-commit Socket.IO event emitters for Rematch (E4-T11).

import { getIo } from '../lobby/lobby.gateway.js';
import type { RematchEventPayload } from './rematch.types.js';

export const rematchEvents = {
  requested(roomId: string, payload: RematchEventPayload): void {
    try {
      getIo().to(`room:${roomId}`).emit('rematch:requested', payload);
    } catch (err) {
      console.error(`[socket] Failed to broadcast rematch:requested for room ${roomId}:`, err);
    }
  },

  declined(roomId: string, payload: RematchEventPayload): void {
    try {
      getIo().to(`room:${roomId}`).emit('rematch:declined', payload);
    } catch (err) {
      console.error(`[socket] Failed to broadcast rematch:declined for room ${roomId}:`, err);
    }
  },
};
