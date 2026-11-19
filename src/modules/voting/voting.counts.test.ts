import { describe, expect, it, vi } from 'vitest';

import { loadVotingCounts } from './voting.counts.js';

function fakeDb(ballots: Array<{ participantId: string | null }>, roster: string[]) {
  return {
    ballot: { findMany: vi.fn().mockResolvedValue(ballots) },
    roundParticipant: {
      findMany: vi.fn().mockResolvedValue(roster.map((participantId) => ({ participantId }))),
    },
  };
}

describe('loadVotingCounts', () => {
  it('counts accepted ballots and roster members without a ballot as pending', async () => {
    const db = fakeDb([{ participantId: 'a' }], ['a', 'b', 'c']);
    await expect(loadVotingCounts(db as never, 'r1')).resolves.toEqual({
      acceptedCount: 1,
      pendingCount: 2,
      includedCount: 3,
    });
  });

  it('a departed voter who already submitted still counts as accepted, not as a missing pending slot', async () => {
    // A submitted and left (ballot.participantId NULL, no roster row). B and C are still pending.
    const db = fakeDb([{ participantId: null }], ['b', 'c']);
    await expect(loadVotingCounts(db as never, 'r1')).resolves.toEqual({
      acceptedCount: 1,
      pendingCount: 2,
      includedCount: 3,
    });
  });

  it('reads only the excluded=false roster of the given round', async () => {
    const db = fakeDb([], ['a']);
    await loadVotingCounts(db as never, 'r9');
    expect(db.roundParticipant.findMany).toHaveBeenCalledWith({
      where: { roundId: 'r9', excluded: false },
      select: { participantId: true },
    });
  });
});
