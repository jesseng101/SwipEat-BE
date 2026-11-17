// src/modules/deck/deck.events.ts
// Socket.IO side of generation (contract 6.8 and 8.1). Emission never fails the request: the deck is
// already saved when `ready` runs, so a broken socket only costs a live update (the FE recovers
// with GET /context/state).

import { prisma } from '../../lib/prisma.js';
import { contextEvents } from '../context/context.events.js';
import { loadContextStatus } from '../context/context.service.js';
import { getIo } from '../lobby/lobby.gateway.js';
import type { DeckNotifier } from './deck.service.js';

export function createDeckNotifier(roomId: string): DeckNotifier {
  const room = () => `room:${roomId}`;

  async function status() {
    const [roomRow, round] = await Promise.all([
      prisma.room.findUniqueOrThrow({ where: { id: roomId } }),
      prisma.round.findFirstOrThrow({
        where: { roomId, phase: { not: 'CANCELLED' } },
        orderBy: { roundNo: 'desc' },
      }),
    ]);
    return loadContextStatus(roomRow, round);
  }

  /**
   * Emissions are fire-and-forget for the request, but they run strictly one after the other, in
   * the order the service calls them: `generating` (which reads the status first) must never be
   * overtaken by `ready`, or the FE would overwrite the final status with a stale GENERATING one.
   */
  let chain: Promise<void> = Promise.resolve();
  function safely(label: string, job: () => Promise<void> | void): void {
    chain = chain.then(job).catch((error: unknown) => {
      console.error(`[socket] ${label} failed for room ${roomId}:`, error);
    });
  }

  return {
    generating(roundNo, excludedParticipantIds) {
      safely('deck:generating', async () => {
        getIo().to(room()).emit('deck:generating', { roundNo });
        if (excludedParticipantIds.length > 0) {
          contextEvents.statusChanged(roomId, await status(), { type: 'PENDING_EXCLUDED' });
        }
      });
    },
    ready(deck, participantIds) {
      safely('deck:ready', async () => {
        for (const id of participantIds) {
          getIo().to(`participant:${id}`).emit('deck:ready', { deck });
        }
        contextEvents.statusChanged(roomId, await status(), { type: 'DECK_READY' });
      });
    },
    noMatch() {
      safely('deck:no-match', async () => {
        getIo()
          .to(room())
          .emit('deck:no-match', { status: await status() });
      });
    },
    failed(roundNo, code = 'GENERATION_FAILED') {
      safely('deck:failed', () => {
        getIo()
          .to(room())
          .emit('deck:failed', {
            roundNo,
            error: {
              code,
              message:
                code === 'CATALOG_UNAVAILABLE'
                  ? 'Place data is not available right now.'
                  : 'Could not generate the deck.',
            },
          });
      });
    },
  };
}
