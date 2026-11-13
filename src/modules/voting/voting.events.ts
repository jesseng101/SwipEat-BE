import { prisma } from '../../lib/prisma.js';
import { getIo } from '../lobby/lobby.gateway.js';
import type { LobbyEvent } from '../lobby/lobby.events.js';
import { ALLOWED_VOTING_PHASES, loadVotingRosterSnapshot } from './voting.service.js';
import type {
  VoteStatusChangedPayload,
  VotingTerminatedPayload,
  VotingTerminationReason,
} from './voting.types.js';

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

/**
 * Emits voting:terminated (contract 5.2, BR-18, FR-34) to `participant:<id>` of each given
 * participant. Never sent to the room channel, never carries ballot data, and never deletes or
 * alters accepted ballots. A failed emit is logged and never fails the caller.
 */
export function emitVotingTerminated(
  roundId: string,
  participantIds: readonly string[],
  reason: VotingTerminationReason,
): void {
  if (participantIds.length === 0) return;
  const payload: VotingTerminatedPayload = { roundId, reason };
  try {
    getIo()
      .to(participantIds.map((id) => `participant:${id}`))
      .emit('voting:terminated', payload);
  } catch (err) {
    console.error(`[socket] Failed to emit voting:terminated for round ${roundId}:`, err);
  }
}

/**
 * Round-wide variant for ROUND_CANCELLED / ROUND_ADVANCED: every non-excluded member.
 * No caller yet: a DECK_READY round cannot be cancelled (criteria are locked) and the Epic 4
 * phases are not agreed, so the transition that finishes the round calls this.
 */
export async function emitVotingTerminatedToRound(
  roundId: string,
  reason: Exclude<VotingTerminationReason, 'ELIGIBILITY_LOST'>,
): Promise<void> {
  const members = await prisma.roundParticipant.findMany({
    where: { roundId, excluded: false },
    select: { participantId: true },
  });
  emitVotingTerminated(
    roundId,
    members.map((m) => m.participantId),
    reason,
  );
}

/**
 * Participant-change hook (registered in server.ts). When someone leaves or times out while the
 * round is in a voting phase, that participant's other tabs get ELIGIBILITY_LOST (VE-02, VE-22).
 * Runs after the participant row (and its round row) is already gone, so it only trusts the event.
 */
export async function notifyVotingEligibilityLost(
  roomId: string,
  event: LobbyEvent,
): Promise<void> {
  if (event.type !== 'PARTICIPANT_LEFT' && event.type !== 'PARTICIPANT_TIMED_OUT') return;
  if (!event.participantId) return;
  const round = await prisma.round.findFirst({
    where: { roomId, phase: { not: 'CANCELLED' } },
    orderBy: { roundNo: 'desc' },
    select: { id: true, phase: true },
  });
  if (!round || !ALLOWED_VOTING_PHASES.includes(round.phase)) return;
  emitVotingTerminated(round.id, [event.participantId], 'ELIGIBILITY_LOST');
}
