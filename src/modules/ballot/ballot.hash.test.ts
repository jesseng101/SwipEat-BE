import { describe, expect, it } from 'vitest';

import { normalizeBallotHash } from './ballot.hash.js';

describe('normalizeBallotHash (BR-16, AC-08.8)', () => {
  const DECK_ID = 'deck-uuid-1234';

  it('produces a 64-character lowercase hex digest', () => {
    const hash = normalizeBallotHash({
      deckId: DECK_ID,
      deckVersion: 1,
      choices: [{ placeId: 'place-b', decision: 'LIKE' }],
    });

    expect(hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('is order-independent: different input array ordering yields identical hash', () => {
    const choicesOrder1 = [
      { placeId: 'place-z', decision: 'LIKE' as const },
      { placeId: 'place-a', decision: 'PASS' as const },
      { placeId: 'place-m', decision: 'LIKE' as const },
    ];

    const choicesOrder2 = [
      { placeId: 'place-a', decision: 'PASS' as const },
      { placeId: 'place-m', decision: 'LIKE' as const },
      { placeId: 'place-z', decision: 'LIKE' as const },
    ];

    const hash1 = normalizeBallotHash({ deckId: DECK_ID, choices: choicesOrder1 });
    const hash2 = normalizeBallotHash({ deckId: DECK_ID, choices: choicesOrder2 });

    expect(hash1).toBe(hash2);
  });

  it('differs when a choice decision is different', () => {
    const hashLike = normalizeBallotHash({
      deckId: DECK_ID,
      choices: [{ placeId: 'place-a', decision: 'LIKE' }],
    });

    const hashPass = normalizeBallotHash({
      deckId: DECK_ID,
      choices: [{ placeId: 'place-a', decision: 'PASS' }],
    });

    expect(hashLike).not.toBe(hashPass);
  });

  it('includes superLikePlaceId in the hash', () => {
    const hashNone = normalizeBallotHash({
      deckId: DECK_ID,
      superLikePlaceId: null,
      choices: [{ placeId: 'place-a', decision: 'LIKE' }],
    });

    const hashWithSuperLike = normalizeBallotHash({
      deckId: DECK_ID,
      superLikePlaceId: 'place-a',
      choices: [{ placeId: 'place-a', decision: 'LIKE' }],
    });

    expect(hashNone).not.toBe(hashWithSuperLike);
  });

  it('differs when deckVersion is different', () => {
    const hashV1 = normalizeBallotHash({
      deckId: DECK_ID,
      deckVersion: 1,
      choices: [{ placeId: 'place-a', decision: 'LIKE' }],
    });

    const hashV2 = normalizeBallotHash({
      deckId: DECK_ID,
      deckVersion: 2,
      choices: [{ placeId: 'place-a', decision: 'LIKE' }],
    });

    expect(hashV1).not.toBe(hashV2);
  });
});
