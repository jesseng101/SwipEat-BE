import { afterEach, describe, expect, it, vi } from 'vitest';

import { loadEpic4Supplement } from './result.supplement.js';

describe('loadEpic4Supplement – corrupt stored result', () => {
  afterEach(() => vi.restoreAllMocks());

  it('omits the result card but still serves the rest instead of failing the whole state', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const db = {
      // RESOLVED but no winner: assertConsistentSnapshot rejects it.
      roundResult: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'res-1',
          roundId: 'r1',
          deckId: 'd1',
          method: 'DIRECT_SCORE',
          trigger: 'ALL_SUBMITTED',
          includedVoterCount: 3,
          acceptedVoterCount: 3,
          winnerPlaceId: null,
          tiedTopPlaceIds: [],
        }),
      },
      deckPlace: { findMany: vi.fn().mockResolvedValue([]) },
      rematchRequest: { findFirst: vi.fn().mockResolvedValue(null) },
    };

    const out = await loadEpic4Supplement(
      db as never,
      { status: 'ACTIVE' } as never,
      { role: 'GUEST' } as never,
      { id: 'r1', phase: 'RESOLVED' } as never,
    );

    expect(out).toEqual({
      resultPresentation: null,
      votingProgress: null,
      hostActions: null,
      rematchRequest: null,
      rematchExcludedPlaceCount: null,
    });
  });
});
