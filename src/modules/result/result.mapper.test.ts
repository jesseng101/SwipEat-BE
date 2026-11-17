// src/modules/result/result.mapper.test.ts
// Unit tests for strict §9.1 peer result mapper (E4-T07).

import { describe, expect, it } from 'vitest';
import { AppError } from '../../common/errors.js';
import { toRoundResultDto } from './result.mapper.js';
import {
  COMMITTED_RESULT_ALLOWED_KEYS,
  FORBIDDEN_RESULT_KEYS,
  PRE_RESULT_ALLOWED_KEYS,
  type RoundCommittedResultDto,
  type RoundPreResultDto,
} from './result.types.js';

describe('Result Mapper (E4-T07 - strict §9.1 peer payload)', () => {
  const dummyDeck = {
    places: [
      { placeId: 'place-c', rank: 3 },
      { placeId: 'place-a', rank: 1 },
      { placeId: 'place-b', rank: 2 },
    ],
  };

  const baseResult = {
    id: 'res-uuid-1',
    roundId: 'round-uuid-1',
    deckId: 'deck-uuid-1',
    trigger: 'ALL_SUBMITTED' as const,
    method: 'DIRECT_SCORE' as const,
    cutoffAt: new Date('2026-11-17T12:00:00.000Z'),
    includedVoterCount: 3,
    acceptedVoterCount: 3,
    countedBallotIds: ['b-1', 'b-2', 'b-3'],
    scores: { 'place-a': 3, 'place-b': 1 },
    tiedTopPlaceIds: [],
    drawIndex: null,
    winnerPlaceId: 'place-a',
    createdAt: new Date('2026-11-17T12:00:01.000Z'),
  };

  function recursivelyCollectKeys(obj: unknown, prefix = ''): string[] {
    if (obj === null || typeof obj !== 'object') return [];
    if (Array.isArray(obj)) {
      return obj.flatMap((item, idx) => recursivelyCollectKeys(item, `${prefix}[${idx}]`));
    }
    const keys: string[] = [];
    for (const [key, val] of Object.entries(obj as Record<string, unknown>)) {
      keys.push(key);
      keys.push(...recursivelyCollectKeys(val, `${prefix}${key}.`));
    }
    return Array.from(new Set(keys));
  }

  describe('Committed Results (exactly 12 spec fields)', () => {
    it('maps DIRECT_SCORE correctly with exactly 12 fields and tiedTopPlaceIds: []', () => {
      const room = { stateVersion: 105 };
      const round = {
        id: 'round-uuid-1',
        phase: 'RESOLVED' as const,
        result: baseResult,
        deck: dummyDeck,
      };

      const dto = toRoundResultDto(room, round) as RoundCommittedResultDto;

      expect(Object.keys(dto)).toHaveLength(12);
      expect(Object.keys(dto).sort()).toEqual([...COMMITTED_RESULT_ALLOWED_KEYS].sort());
      expect(dto).toEqual({
        roundId: 'round-uuid-1',
        deckId: 'deck-uuid-1',
        roomStateVersion: 105,
        resultId: 'res-uuid-1',
        phase: 'RESOLVED',
        trigger: 'ALL_SUBMITTED',
        method: 'DIRECT_SCORE',
        includedVoterCount: 3,
        acceptedVoterCount: 3,
        winnerPlaceId: 'place-a',
        winnerPlaceSnapshotRef: 'deck-uuid-1/place-a',
        tiedTopPlaceIds: [],
      });
    });

    it('maps HOST_FORCE_FINISH trigger correctly with counted voter counts', () => {
      const room = { stateVersion: 110 };
      const round = {
        id: 'round-uuid-1',
        phase: 'RESOLVED' as const,
        result: {
          ...baseResult,
          trigger: 'HOST_FORCE_FINISH' as const,
          includedVoterCount: 4,
          acceptedVoterCount: 2,
        },
        deck: dummyDeck,
      };

      const dto = toRoundResultDto(room, round) as RoundCommittedResultDto;

      expect(dto.trigger).toBe('HOST_FORCE_FINISH');
      expect(dto.includedVoterCount).toBe(4);
      expect(dto.acceptedVoterCount).toBe(2);
      expect(Object.keys(dto)).toHaveLength(12);
    });

    it('maps ROULETTE tiedTopPlaceIds ordered strictly by Master Deck rank', () => {
      const room = { stateVersion: 108 };
      const round = {
        id: 'round-uuid-1',
        phase: 'RESOLVED' as const,
        result: {
          ...baseResult,
          method: 'ROULETTE' as const,
          // DB has them in unordered fashion: c (rank 3), b (rank 2), a (rank 1)
          tiedTopPlaceIds: ['place-c', 'place-b', 'place-a'],
          winnerPlaceId: 'place-b',
        },
        deck: dummyDeck,
      };

      const dto = toRoundResultDto(room, round) as RoundCommittedResultDto;

      expect(dto.method).toBe('ROULETTE');
      expect(dto.winnerPlaceId).toBe('place-b');
      expect(dto.winnerPlaceSnapshotRef).toBe('deck-uuid-1/place-b');
      // Must be sorted by deck rank: place-a (1), place-b (2), place-c (3)
      expect(dto.tiedTopPlaceIds).toEqual(['place-a', 'place-b', 'place-c']);
      expect(Object.keys(dto)).toHaveLength(12);
    });

    it('maps NO_POSITIVE with null winnerPlaceId, null snapshot ref, tiedTopPlaceIds [], method NONE', () => {
      const room = { stateVersion: 112 };
      const round = {
        id: 'round-uuid-1',
        phase: 'NO_POSITIVE' as const,
        result: {
          ...baseResult,
          method: 'NONE' as const,
          winnerPlaceId: null,
          tiedTopPlaceIds: [],
        },
        deck: dummyDeck,
      };

      const dto = toRoundResultDto(room, round) as RoundCommittedResultDto;

      expect(dto.phase).toBe('NO_POSITIVE');
      expect(dto.method).toBe('NONE');
      expect(dto.winnerPlaceId).toBeNull();
      expect(dto.winnerPlaceSnapshotRef).toBeNull();
      expect(dto.tiedTopPlaceIds).toEqual([]);
      expect(Object.keys(dto)).toHaveLength(12);
      expect(Object.keys(dto).sort()).toEqual([...COMMITTED_RESULT_ALLOWED_KEYS].sort());
    });
  });

  describe('Pre-result states (exactly 3 spec fields: roundId, phase, roomStateVersion)', () => {
    it.each([
      'VOTING',
      'FINALIZING',
      'TIE_ROULETTE',
      'COLLECTING',
      'GENERATING',
      'NO_MATCH',
      'CANCELLED',
    ])('phase %s returns only { roundId, phase, roomStateVersion }', (phase) => {
      const room = { stateVersion: 100 };
      const round = {
        id: 'round-uuid-2',
        phase,
        result: null,
      };

      const dto = toRoundResultDto(room, round) as RoundPreResultDto;

      expect(Object.keys(dto)).toHaveLength(3);
      expect(Object.keys(dto).sort()).toEqual([...PRE_RESULT_ALLOWED_KEYS].sort());
      expect(dto).toEqual({
        roundId: 'round-uuid-2',
        phase,
        roomStateVersion: 100,
      });
    });
  });

  describe('Privacy & Whitelist validation (VE-28)', () => {
    it('recursively checks no forbidden keys or raw ORM fields leak even if present on DB record', () => {
      const room = { stateVersion: 108 };
      // Malicious / raw ORM record loaded from DB with hidden fields
      const maliciousResult = {
        ...baseResult,
        winningScore: 99,
        score: 99,
        scores: { 'place-a': 5 },
        totals: { 'place-a': 5 },
        voteCount: 10,
        drawIndex: 0,
        countedParticipantIds: ['p-1', 'p-2'],
        countedBallotIds: ['b-1', 'b-2'],
        pendingParticipantIds: ['p-3'],
        excludedParticipantIds: [],
        choices: [{ placeId: 'place-a', decision: 'LIKE' }],
        decision: 'LIKE',
        superLikePlaceId: 'place-a',
        resultVersion: 1,
        _internalPrismaClientTrace: 'secret',
      };

      const round = {
        id: 'round-uuid-1',
        phase: 'RESOLVED' as const,
        result: maliciousResult as unknown as typeof baseResult,
        deck: dummyDeck,
      };

      const dto = toRoundResultDto(room, round);
      const allKeys = recursivelyCollectKeys(dto);

      for (const forbidden of FORBIDDEN_RESULT_KEYS) {
        expect(allKeys).not.toContain(forbidden);
        expect((dto as unknown as Record<string, unknown>)[forbidden]).toBeUndefined();
      }
      expect(
        (dto as unknown as Record<string, unknown>)._internalPrismaClientTrace,
      ).toBeUndefined();
      expect(Object.keys(dto).sort()).toEqual([...COMMITTED_RESULT_ALLOWED_KEYS].sort());
    });
  });

  describe('Safe Inconsistent Snapshot Rejection', () => {
    it('throws 500 INTERNAL_ERROR when RESOLVED result has null winnerPlaceId', () => {
      const room = { stateVersion: 101 };
      const round = {
        id: 'round-1',
        phase: 'RESOLVED' as const,
        result: {
          ...baseResult,
          winnerPlaceId: null,
        },
        deck: dummyDeck,
      };

      expect(() => toRoundResultDto(room, round)).toThrowError(AppError);
      expect(() => toRoundResultDto(room, round)).toThrowError(/missing winnerPlaceId/);
    });

    it('throws 500 INTERNAL_ERROR when RESOLVED result has method NONE', () => {
      const room = { stateVersion: 101 };
      const round = {
        id: 'round-1',
        phase: 'RESOLVED' as const,
        result: {
          ...baseResult,
          method: 'NONE' as const,
        },
        deck: dummyDeck,
      };

      expect(() => toRoundResultDto(room, round)).toThrowError(/cannot have method NONE/);
    });

    it('throws 500 INTERNAL_ERROR when ROULETTE result has fewer than 2 tied places', () => {
      const room = { stateVersion: 101 };
      const round = {
        id: 'round-1',
        phase: 'RESOLVED' as const,
        result: {
          ...baseResult,
          method: 'ROULETTE' as const,
          tiedTopPlaceIds: ['place-a'],
        },
        deck: dummyDeck,
      };

      expect(() => toRoundResultDto(room, round)).toThrowError(/requires at least 2 tied places/);
    });

    it('throws 500 INTERNAL_ERROR when ROULETTE winner is not among tiedTopPlaceIds', () => {
      const room = { stateVersion: 101 };
      const round = {
        id: 'round-1',
        phase: 'RESOLVED' as const,
        result: {
          ...baseResult,
          method: 'ROULETTE' as const,
          tiedTopPlaceIds: ['place-b', 'place-c'],
          winnerPlaceId: 'place-a', // not in tied list
        },
        deck: dummyDeck,
      };

      expect(() => toRoundResultDto(room, round)).toThrowError(/winner must be in tiedTopPlaceIds/);
    });

    it('throws 500 INTERNAL_ERROR when winnerPlaceId is not in locked deck', () => {
      const room = { stateVersion: 101 };
      const round = {
        id: 'round-1',
        phase: 'RESOLVED' as const,
        result: {
          ...baseResult,
          winnerPlaceId: 'unknown-alien-place',
        },
        deck: dummyDeck,
      };

      expect(() => toRoundResultDto(room, round)).toThrowError(/winnerPlaceId not in locked deck/);
    });

    it('throws 500 INTERNAL_ERROR when NO_POSITIVE has a winnerPlaceId', () => {
      const room = { stateVersion: 101 };
      const round = {
        id: 'round-1',
        phase: 'NO_POSITIVE' as const,
        result: {
          ...baseResult,
          method: 'NONE' as const,
          winnerPlaceId: 'place-a', // invalid for NO_POSITIVE
        },
        deck: dummyDeck,
      };

      expect(() => toRoundResultDto(room, round)).toThrowError(/must have null winnerPlaceId/);
    });

    it('throws 500 INTERNAL_ERROR when negative voter counts are stored', () => {
      const room = { stateVersion: 101 };
      const round = {
        id: 'round-1',
        phase: 'RESOLVED' as const,
        result: {
          ...baseResult,
          acceptedVoterCount: -1,
        },
        deck: dummyDeck,
      };

      expect(() => toRoundResultDto(room, round)).toThrowError(/negative voter count/);
    });

    it('throws 500 INTERNAL_ERROR when acceptedVoterCount exceeds includedVoterCount', () => {
      const room = { stateVersion: 101 };
      const round = {
        id: 'round-1',
        phase: 'RESOLVED' as const,
        result: {
          ...baseResult,
          includedVoterCount: 3,
          acceptedVoterCount: 4, // exceeds included
        },
        deck: dummyDeck,
      };

      expect(() => toRoundResultDto(room, round)).toThrowError(
        /acceptedVoterCount cannot exceed includedVoterCount/,
      );
    });

    it('throws 500 INTERNAL_ERROR when non-ROULETTE method has tiedTopPlaceIds', () => {
      const room = { stateVersion: 101 };
      const round = {
        id: 'round-1',
        phase: 'RESOLVED' as const,
        result: {
          ...baseResult,
          method: 'DIRECT_SCORE' as const,
          tiedTopPlaceIds: ['place-a', 'place-b'], // forbidden for DIRECT_SCORE
        },
        deck: dummyDeck,
      };

      expect(() => toRoundResultDto(room, round)).toThrowError(
        /non-ROULETTE method cannot have tiedTopPlaceIds/,
      );
    });

    it('throws 500 INTERNAL_ERROR when ROULETTE tiedTopPlaceIds contains duplicate place IDs', () => {
      const room = { stateVersion: 101 };
      const round = {
        id: 'round-1',
        phase: 'RESOLVED' as const,
        result: {
          ...baseResult,
          method: 'ROULETTE' as const,
          tiedTopPlaceIds: ['place-a', 'place-a'],
          winnerPlaceId: 'place-a',
        },
        deck: dummyDeck,
      };

      expect(() => toRoundResultDto(room, round)).toThrowError(
        /duplicate place IDs in tiedTopPlaceIds/,
      );
    });

    it('throws 500 INTERNAL_ERROR when ROULETTE tiedTopPlaceIds contains place ID not in locked deck', () => {
      const room = { stateVersion: 101 };
      const round = {
        id: 'round-1',
        phase: 'RESOLVED' as const,
        result: {
          ...baseResult,
          method: 'ROULETTE' as const,
          tiedTopPlaceIds: ['place-a', 'alien-place-999'],
          winnerPlaceId: 'place-a',
        },
        deck: dummyDeck,
      };

      expect(() => toRoundResultDto(room, round)).toThrowError(
        /ROULETTE tiedTopPlaceIds contains place not in locked deck/,
      );
    });

    it('throws 500 INTERNAL_ERROR when NO_POSITIVE has non-empty tiedTopPlaceIds', () => {
      const room = { stateVersion: 101 };
      const round = {
        id: 'round-1',
        phase: 'NO_POSITIVE' as const,
        result: {
          ...baseResult,
          method: 'NONE' as const,
          winnerPlaceId: null,
          tiedTopPlaceIds: ['place-a'],
        },
        deck: dummyDeck,
      };

      expect(() => toRoundResultDto(room, round)).toThrowError(
        /NO_POSITIVE phase cannot have tiedTopPlaceIds/,
      );
    });
  });
});
