// src/modules/result/result.events.ts
// E4-T08: Socket broadcast adapter for round:resolved.
// Delivers lightweight nudge to entire room after result commit; result data excluded (BR-29, Spec §9.1).

import { getIo } from '../lobby/lobby.gateway.js';
import type { RoundResolvedEventPayload } from './result.types.js';

/**
 * Emits `round:resolved` to the entire room after a round outcome is committed.
 *
 * Rules:
 * - Emitted AFTER the transaction successfully commits; NEVER during the transaction.
 * - Broadcasts to `room:${roomId}` so all current room members (included, waiting, excluded, host)
 *   receive the nudge.
 * - Result payload is strictly excluded: carries only { roundId, roomStateVersion, resultId, phase }.
 * - Clients refetch GET /rooms/:roomCode/round/result upon receiving this event.
 * - Stale events are dropped by clients using roomStateVersion.
 * - Failed emit is caught and logged; it never throws or disrupts caller execution.
 *
 * @param roomId Database UUID of the room
 * @param payload Authoritative snapshot of the newly committed result
 * @returns The exact committed snapshot passed in, preventing mutable re-reads
 */
export function emitRoundResolved(
  roomId: string,
  payload: RoundResolvedEventPayload,
): RoundResolvedEventPayload {
  try {
    const io = getIo();
    io.to(`room:${roomId}`).emit('round:resolved', payload);
  } catch (err) {
    console.error(`[socket] Failed to broadcast round:resolved for room ${roomId}:`, err);
  }

  return payload;
}

/**
 * ============================================================================
 * INTEGRATION CONTRACT FOR T05 FINALIZER (Owned by Scoring / Finalizer Group)
 * ============================================================================
 *
 * 1. Transactional Mutation & Version Bump:
 *    Within the finalization transaction:
 *    - Acquire locks: Room FOR UPDATE, then Round FOR UPDATE.
 *    - Compute consensus scores, roulette draw, or NO_POSITIVE.
 *    - Persist `RoundResult` record and update `Round.phase` to RESOLVED or NO_POSITIVE.
 *    - Call the shared room state version helper (owned by Group A in
 *      `src/modules/room/room-state-version.ts`):
 *        `const newVersion = await bumpRoomStateVersion(tx, roomId);`
 *    - Construct the immutable committed snapshot:
 *        `const payload: RoundResolvedEventPayload = {
 *           roundId: round.id,
 *           roomStateVersion: newVersion,
 *           resultId: result.id,
 *           phase: round.phase,
 *         };`
 *
 * 2. Post-Commit Event Emission:
 *    - Only after `prisma.$transaction` completes and commits successfully:
 *        `emitRoundResolved(roomId, payload);`
 *    - If the transaction rolls back or fails, NEVER call `emitRoundResolved`.
 *    - Do NOT re-read mutable state from the database after commit; always pass
 *      the frozen snapshot produced during the transaction.
 *
 * 3. Blocker Status:
 *    - The production call-site for `emitRoundResolved` is BLOCKED until task E4-T05
 *      (finalizer / scoring) is implemented and available.
 *    - Do NOT invent a fake endpoint or mock production call-site.
 * ============================================================================
 */
export interface T05FinalizerIntegrationContract {
  bumpHelperPath: 'src/modules/room/room-state-version.ts';
  eventAdapter: typeof emitRoundResolved;
  eventPayload: RoundResolvedEventPayload;
}
