// src/modules/voting/voting.counts.ts
// One definition of "accepted / pending / included" for a VOTING round, shared by Abandon Voting
// and the Host action flags in GET /context/state, so a button can never be enabled while the
// command it triggers refuses (BR-12, BR-32, BR-37).

import type { Prisma, PrismaClient } from '@prisma/client';

export interface VotingCounts {
  /** Every accepted ballot, also those whose voter has left (participantId NULL, BR-37). */
  acceptedCount: number;
  /** Current included roster members that have no accepted ballot yet. */
  pendingCount: number;
  /** acceptedCount + pendingCount. A departed non-submitter is no longer in the roster. */
  includedCount: number;
}

export async function loadVotingCounts(
  db: PrismaClient | Prisma.TransactionClient,
  roundId: string,
): Promise<VotingCounts> {
  const [ballots, roster] = await Promise.all([
    db.ballot.findMany({ where: { roundId }, select: { participantId: true } }),
    db.roundParticipant.findMany({
      where: { roundId, excluded: false },
      select: { participantId: true },
    }),
  ]);
  const submitted = new Set(
    ballots.map((b) => b.participantId).filter((id): id is string => id !== null),
  );
  const pendingCount = roster.filter((r) => !submitted.has(r.participantId)).length;
  return {
    acceptedCount: ballots.length,
    pendingCount,
    includedCount: ballots.length + pendingCount,
  };
}
