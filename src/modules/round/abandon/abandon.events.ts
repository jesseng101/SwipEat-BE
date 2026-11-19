// src/modules/round/abandon/abandon.events.ts

import { getIo } from '../../lobby/lobby.gateway.js';

export function emitRoundAbandoned(
  roomId: string,
  roundId: string,
  roomStateVersion: number,
): void {
  try {
    getIo().to(`room:${roomId}`).emit('round:abandoned', { roundId, roomStateVersion });
  } catch (err) {
    console.error(`[socket] Failed to emit round:abandoned for room ${roomId}:`, err);
  }
}
