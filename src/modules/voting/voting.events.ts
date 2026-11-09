import { getIo } from '../lobby/lobby.gateway.js';
import { loadVotingRoster } from './voting.service.js';
import type { VoteStatusChangedPayload } from './voting.types.js';

/**
 * Emits vote:status-changed to the room channel after an accept transaction commits (T06).
 * Broadcasts the authoritative roster status (PENDING/SUBMITTED) to all room participants.
 * Never includes choices, swipe progress, interim Super Like or totals.
 */
export async function emitVoteStatusChanged(
  roomId: string,
  roundId: string,
): Promise<VoteStatusChangedPayload> {
  const roster = await loadVotingRoster(roundId);
  const payload: VoteStatusChangedPayload = { roster };
  try {
    const io = getIo();
    io.to(`room:${roomId}`).emit('vote:status-changed', payload);
  } catch (err) {
    console.error(`[socket] Failed to emit vote:status-changed for room ${roomId}:`, err);
  }
  return payload;
}
