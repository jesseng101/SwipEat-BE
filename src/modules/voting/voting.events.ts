import { prisma } from '../../lib/prisma.js';
import { getIo } from '../lobby/lobby.gateway.js';
import { loadVotingRoster } from './voting.service.js';
import type { VoteStatusChangedPayload } from './voting.types.js';

/**
 * Emits vote:status-changed to eligible participants after an accept transaction commits (T06, BR-19, FR-33).
 * Broadcasts the authoritative roster status (PENDING/SUBMITTED) to eligible round participants only,
 * targeting `participant:<id>` to avoid leaking to late joiners / excluded members.
 * Never includes choices, swipe progress, interim Super Like or totals (FR-14, NFR-02).
 */
export async function emitVoteStatusChanged(
  roomId: string,
  roundId: string,
): Promise<VoteStatusChangedPayload> {
  const [members, roster] = await Promise.all([
    prisma.roundParticipant.findMany({
      where: { roundId, excluded: false },
      select: { participantId: true },
    }),
    loadVotingRoster(roundId),
  ]);

  const payload: VoteStatusChangedPayload = {
    roster,
    updatedAt: new Date().toISOString(),
  };

  try {
    const io = getIo();
    for (const m of members) {
      io.to(`participant:${m.participantId}`).emit('vote:status-changed', payload);
    }
  } catch (err) {
    console.error(`[socket] Failed to emit vote:status-changed for room ${roomId}:`, err);
  }

  return payload;
}
