import { prisma } from '../../lib/prisma.js';
import { getIo } from '../lobby/lobby.gateway.js';
import { loadVotingRosterSnapshot } from './voting.service.js';
import type { VoteStatusChangedPayload } from './voting.types.js';

/**
 * Emits vote:status-changed to eligible participants after an accept transaction commits (T06, BR-19, FR-33).
 * Broadcasts the authoritative roster status (PENDING/SUBMITTED) to eligible round participants only,
 * targeting `participant:<id>` to avoid leaking to late joiners / excluded members.
 * Uses a single io.to([...rooms]).emit call.
 * Uses consistent data snapshot (never timestamps at emit time).
 * Never includes choices, swipe progress, interim Super Like or totals (FR-14, NFR-02).
 */
export async function emitVoteStatusChanged(
  roomId: string,
  roundId: string,
  snapshot?: VoteStatusChangedPayload,
): Promise<VoteStatusChangedPayload> {
  const [members, payload] = await Promise.all([
    prisma.roundParticipant.findMany({
      where: { roundId, excluded: false },
      select: { participantId: true },
    }),
    snapshot ? Promise.resolve(snapshot) : loadVotingRosterSnapshot(roundId),
  ]);

  try {
    const io = getIo();
    const rooms = members.map((m) => `participant:${m.participantId}`);
    if (rooms.length > 0) {
      io.to(rooms).emit('vote:status-changed', payload);
    }
  } catch (err) {
    console.error(`[socket] Failed to emit vote:status-changed for room ${roomId}:`, err);
  }

  return payload;
}
