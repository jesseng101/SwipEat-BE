import { describe, expect, it } from 'vitest';

import { scoreConsensus, type ScorerBallot, type ScorerDecision } from './consensus.scorer.js';

const DECK = ['X', 'Y', 'Z'];

/** Build a complete ballot over `deck`: listed places are Liked, the rest Passed. */
function ballot(likes: string[], superLike: string | null = null, deck = DECK): ScorerBallot {
  return {
    choices: deck.map((placeId) => ({
      placeId,
      decision: (likes.includes(placeId) ? 'LIKE' : 'PASS') as ScorerDecision,
    })),
    superLikePlaceId: superLike,
  };
}

describe('scoreConsensus – spec v1.1 section 3 examples', () => {
  it('Direct score (3/3): X=3, Y=1, Z=0 -> DIRECT_SCORE X', () => {
    const r = scoreConsensus(DECK, [ballot(['X'], 'X'), ballot(['X']), ballot(['Y'])]);
    expect(r.scores).toEqual({ X: 3, Y: 1, Z: 0 });
    expect(r.outcome).toBe('DIRECT_SCORE');
    expect(r.tiedTop).toEqual(['X']);
    expect(r.topScore).toBe(3);
    expect(r.candidates).toEqual(['X', 'Y']);
  });

  it('Positive tie (3/3): X=1, Y=1, Z=0 -> ROULETTE over X,Y only', () => {
    const r = scoreConsensus(DECK, [ballot(['X']), ballot(['Y']), ballot([])]);
    expect(r.scores).toEqual({ X: 1, Y: 1, Z: 0 });
    expect(r.outcome).toBe('ROULETTE');
    expect(r.tiedTop).toEqual(['X', 'Y']);
  });

  it('All-Pass (3/3): all 0 -> NO_POSITIVE, no candidates', () => {
    const r = scoreConsensus(DECK, [ballot([]), ballot([]), ballot([])]);
    expect(r.scores).toEqual({ X: 0, Y: 0, Z: 0 });
    expect(r.outcome).toBe('NO_POSITIVE');
    expect(r.candidates).toEqual([]);
    expect(r.tiedTop).toEqual([]);
    expect(r.topScore).toBe(0);
  });

  it('Host Force Finish (2/3): X=2 -> DIRECT_SCORE X', () => {
    const r = scoreConsensus(DECK, [ballot(['X']), ballot(['X'])]);
    expect(r.scores).toEqual({ X: 2, Y: 0, Z: 0 });
    expect(r.outcome).toBe('DIRECT_SCORE');
    expect(r.tiedTop).toEqual(['X']);
  });

  it('Forced no-positive (2/3): all 0 -> NO_POSITIVE', () => {
    const r = scoreConsensus(DECK, [ballot([]), ballot([])]);
    expect(r.outcome).toBe('NO_POSITIVE');
    expect(r.scores).toEqual({ X: 0, Y: 0, Z: 0 });
  });

  it('Unsafe early finish (1/3): the scorer does not enforce the >= 2 rule, the caller refuses', () => {
    const r = scoreConsensus(DECK, [ballot(['X'])]);
    expect(r.outcome).toBe('DIRECT_SCORE');
    expect(r.scores.X).toBe(1);
  });
});

describe('scoreConsensus – acceptance criteria', () => {
  it('AC-02.1: two Likes plus one Super Like on X scores exactly 3', () => {
    const r = scoreConsensus(DECK, [ballot(['X'], 'X'), ballot(['X'])]);
    expect(r.scores.X).toBe(3);
  });

  it('AC-02.2: a place with 0 Likes scores 0 and cannot win', () => {
    const r = scoreConsensus(DECK, [ballot(['X']), ballot(['X'])]);
    expect(r.scores.Z).toBe(0);
    expect(r.candidates).not.toContain('Z');
    expect(r.tiedTop).not.toContain('Z');
  });

  it('AC-02.3: without a Super Like every Like still counts one point', () => {
    const r = scoreConsensus(DECK, [ballot(['X', 'Y'], null), ballot(['Y'], null)]);
    expect(r.scores).toEqual({ X: 1, Y: 2, Z: 0 });
  });

  it('AC-02.4: X=4, Y=3, Z=0 -> X directly, no roulette', () => {
    const r = scoreConsensus(DECK, [
      ballot(['X', 'Y']),
      ballot(['X', 'Y']),
      ballot(['X', 'Y']),
      ballot(['X']),
    ]);
    expect(r.scores).toEqual({ X: 4, Y: 3, Z: 0 });
    expect(r.outcome).toBe('DIRECT_SCORE');
    expect(r.tiedTop).toEqual(['X']);
  });

  it('AC-03.1: X=4, Y=4, Z=3 -> only X and Y are tied, in deck order', () => {
    const r = scoreConsensus(DECK, [
      ballot(['X', 'Y', 'Z']),
      ballot(['X', 'Y', 'Z']),
      ballot(['X', 'Y', 'Z']),
      ballot(['X', 'Y']),
    ]);
    expect(r.scores).toEqual({ X: 4, Y: 4, Z: 3 });
    expect(r.outcome).toBe('ROULETTE');
    expect(r.tiedTop).toEqual(['X', 'Y']);
    expect(r.candidates).toEqual(['X', 'Y', 'Z']);
  });
});

describe('scoreConsensus – edge cases', () => {
  it('orders tiedTop by deck order, not by ballot order', () => {
    const deck = ['C', 'A', 'B'];
    const r = scoreConsensus(deck, [
      ballot(['B', 'A'], null, deck),
      ballot(['A', 'B'], null, deck),
    ]);
    expect(r.tiedTop).toEqual(['A', 'B']);
  });

  it('ignores a Super Like on a Passed place', () => {
    const r = scoreConsensus(DECK, [ballot(['X'], 'Y')]);
    expect(r.scores).toEqual({ X: 1, Y: 0, Z: 0 });
  });

  it('ignores a Super Like on a place that is missing from the ballot choices', () => {
    const b: ScorerBallot = {
      choices: [{ placeId: 'X', decision: 'LIKE' }],
      superLikePlaceId: 'Z',
    };
    expect(scoreConsensus(DECK, [b]).scores).toEqual({ X: 1, Y: 0, Z: 0 });
  });

  it('a Super Like breaks what would otherwise be a tie', () => {
    const r = scoreConsensus(DECK, [ballot(['X'], 'X'), ballot(['Y'])]);
    expect(r.scores).toEqual({ X: 2, Y: 1, Z: 0 });
    expect(r.outcome).toBe('DIRECT_SCORE');
  });

  it('ignores places outside the locked deck', () => {
    const b: ScorerBallot = {
      choices: [
        { placeId: 'X', decision: 'LIKE' },
        { placeId: 'GHOST', decision: 'LIKE' },
      ],
      superLikePlaceId: 'GHOST',
    };
    const r = scoreConsensus(DECK, [b]);
    expect(r.scores).toEqual({ X: 1, Y: 0, Z: 0 });
    expect('GHOST' in r.scores).toBe(false);
  });

  it('counts a place once per ballot even if the choice is duplicated', () => {
    const b: ScorerBallot = {
      choices: [
        { placeId: 'X', decision: 'LIKE' },
        { placeId: 'X', decision: 'LIKE' },
      ],
      superLikePlaceId: null,
    };
    expect(scoreConsensus(DECK, [b]).scores.X).toBe(1);
  });

  it('returns NO_POSITIVE for zero ballots (the caller must refuse this case)', () => {
    const r = scoreConsensus(DECK, []);
    expect(r.outcome).toBe('NO_POSITIVE');
    expect(r.scores).toEqual({ X: 0, Y: 0, Z: 0 });
  });

  it('does not mutate its inputs', () => {
    const deck = Object.freeze([...DECK]);
    const ballots = Object.freeze([ballot(['X'], 'X')]);
    expect(() => scoreConsensus(deck, ballots)).not.toThrow();
  });
});
