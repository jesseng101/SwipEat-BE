import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';

import { normalizeBallotHash, normalizeSuperLikePlaceId } from './ballot.hash.js';

describe('normalizeSuperLikePlaceId', () => {
  it('returns null for null or undefined', () => {
    expect(normalizeSuperLikePlaceId(null)).toBeNull();
    expect(normalizeSuperLikePlaceId(undefined)).toBeNull();
  });

  it('returns null for empty string or whitespace-only strings', () => {
    expect(normalizeSuperLikePlaceId('')).toBeNull();
    expect(normalizeSuperLikePlaceId('   ')).toBeNull();
    expect(normalizeSuperLikePlaceId('\t\n')).toBeNull();
  });

  it('trims leading and trailing whitespace from placeId', () => {
    expect(normalizeSuperLikePlaceId('  place-123  ')).toBe('place-123');
    expect(normalizeSuperLikePlaceId('place-abc\n')).toBe('place-abc');
  });
});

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

    const hash1 = normalizeBallotHash({ deckId: DECK_ID, deckVersion: 1, choices: choicesOrder1 });
    const hash2 = normalizeBallotHash({ deckId: DECK_ID, deckVersion: 1, choices: choicesOrder2 });

    expect(hash1).toBe(hash2);
  });

  it('is locale-independent: uses strict code-point comparison (< / >) rather than locale-dependent sorting', () => {
    // Under some locales (e.g. standard case-insensitive or locale-specific collation),
    // mixed case or accented ids sort differently with localeCompare.
    // Binary code-point order ensures 'Place-A' (80) < 'place-a' (112) < 'place-b' (112, 98).
    const choicesMixed = [
      { placeId: 'place-b', decision: 'LIKE' as const },
      { placeId: 'Place-A', decision: 'PASS' as const },
      { placeId: 'place-a', decision: 'LIKE' as const },
    ];

    const hash = normalizeBallotHash({
      deckId: DECK_ID,
      deckVersion: 1,
      choices: choicesMixed,
    });

    const canonical = `${DECK_ID}|1|NONE|Place-A:PASS,place-a:LIKE,place-b:LIKE`;
    const expected = createHash('sha256').update(canonical, 'utf8').digest('hex');
    expect(hash).toBe(expected);
  });

  it('differs when a choice decision is different', () => {
    const hashLike = normalizeBallotHash({
      deckId: DECK_ID,
      deckVersion: 1,
      choices: [{ placeId: 'place-a', decision: 'LIKE' }],
    });

    const hashPass = normalizeBallotHash({
      deckId: DECK_ID,
      deckVersion: 1,
      choices: [{ placeId: 'place-a', decision: 'PASS' }],
    });

    expect(hashLike).not.toBe(hashPass);
  });

  it('includes superLikePlaceId in the hash', () => {
    const hashNone = normalizeBallotHash({
      deckId: DECK_ID,
      deckVersion: 1,
      superLikePlaceId: null,
      choices: [{ placeId: 'place-a', decision: 'LIKE' }],
    });

    const hashWithSuperLike = normalizeBallotHash({
      deckId: DECK_ID,
      deckVersion: 1,
      superLikePlaceId: 'place-a',
      choices: [{ placeId: 'place-a', decision: 'LIKE' }],
    });

    expect(hashNone).not.toBe(hashWithSuperLike);
  });

  it('normalizes superLikePlaceId whitespace consistently with NONE fallback', () => {
    const hashUntrimmed = normalizeBallotHash({
      deckId: DECK_ID,
      deckVersion: 1,
      superLikePlaceId: '  place-a  ',
      choices: [{ placeId: 'place-a', decision: 'LIKE' }],
    });

    const hashTrimmed = normalizeBallotHash({
      deckId: DECK_ID,
      deckVersion: 1,
      superLikePlaceId: 'place-a',
      choices: [{ placeId: 'place-a', decision: 'LIKE' }],
    });

    const hashWhitespaceOnly = normalizeBallotHash({
      deckId: DECK_ID,
      deckVersion: 1,
      superLikePlaceId: '    ',
      choices: [{ placeId: 'place-a', decision: 'LIKE' }],
    });

    const hashNull = normalizeBallotHash({
      deckId: DECK_ID,
      deckVersion: 1,
      superLikePlaceId: null,
      choices: [{ placeId: 'place-a', decision: 'LIKE' }],
    });

    expect(hashUntrimmed).toBe(hashTrimmed);
    expect(hashWhitespaceOnly).toBe(hashNull);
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
