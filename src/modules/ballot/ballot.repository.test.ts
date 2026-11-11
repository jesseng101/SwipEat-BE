import type { PrismaClient } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';

import {
  countSubmittedByRound,
  createAcceptedBallot,
  findAcceptedBallot,
} from './ballot.repository.js';
import type { CreateBallotInput } from './ballot.types.js';

describe('ballot repository helpers (E3-T02)', () => {
  it('findAcceptedBallot queries by compound unique roundId_participantId with choices included', async () => {
    const mockBallot = {
      id: 'ballot-1',
      roundId: 'round-1',
      participantId: 'part-1',
      deckId: 'deck-1',
      deckVersion: 1,
      superLikePlaceId: 'place-1',
      normalizedHash: 'abc123hash',
      submissionIdentity: 'sub-identity-1',
      acceptedAt: new Date('2026-11-09T10:00:00Z'),
      choices: [
        { id: 'c-1', ballotId: 'ballot-1', placeId: 'place-1', decision: 'LIKE' },
        { id: 'c-2', ballotId: 'ballot-1', placeId: 'place-2', decision: 'PASS' },
      ],
    };

    const mockDb = {
      ballot: {
        findUnique: vi.fn().mockResolvedValue(mockBallot),
      },
    } as unknown as PrismaClient;

    const result = await findAcceptedBallot('round-1', 'part-1', mockDb);
    expect(result).toEqual(mockBallot);
    expect(mockDb.ballot.findUnique).toHaveBeenCalledWith({
      where: {
        roundId_participantId: {
          roundId: 'round-1',
          participantId: 'part-1',
        },
      },
      include: {
        choices: true,
      },
    });
  });

  it('findAcceptedBallot returns null when participant has no accepted ballot', async () => {
    const mockDb = {
      ballot: {
        findUnique: vi.fn().mockResolvedValue(null),
      },
    } as unknown as PrismaClient;

    const result = await findAcceptedBallot('round-1', 'unknown-part', mockDb);
    expect(result).toBeNull();
  });

  it('countSubmittedByRound counts ballots matching roundId', async () => {
    const mockDb = {
      ballot: {
        count: vi.fn().mockResolvedValue(3),
      },
    } as unknown as PrismaClient;

    const count = await countSubmittedByRound('round-1', mockDb);
    expect(count).toBe(3);
    expect(mockDb.ballot.count).toHaveBeenCalledWith({
      where: {
        roundId: 'round-1',
      },
    });
  });

  it('createAcceptedBallot creates ballot with nested choices, required deckVersion, and normalized superLikePlaceId', async () => {
    const input: CreateBallotInput = {
      roundId: 'round-1',
      participantId: 'part-1',
      deckId: 'deck-1',
      deckVersion: 2,
      superLikePlaceId: '  place-1  ', // should be normalized (trimmed)
      normalizedHash: 'sha256-normalized-key',
      choices: [
        { placeId: 'place-1', decision: 'LIKE' },
        { placeId: 'place-2', decision: 'PASS' },
      ],
    };

    const expectedCreated = {
      id: 'ballot-new',
      roundId: input.roundId,
      participantId: input.participantId,
      deckId: input.deckId,
      deckVersion: 2,
      superLikePlaceId: 'place-1',
      normalizedHash: input.normalizedHash,
      submissionIdentity: null,
      acceptedAt: new Date(),
      choices: [
        { id: 'c-1', ballotId: 'ballot-new', placeId: 'place-1', decision: 'LIKE' },
        { id: 'c-2', ballotId: 'ballot-new', placeId: 'place-2', decision: 'PASS' },
      ],
    };

    const mockDb = {
      ballot: {
        create: vi.fn().mockResolvedValue(expectedCreated),
      },
    } as unknown as PrismaClient;

    const result = await createAcceptedBallot(input, mockDb);
    expect(result).toEqual(expectedCreated);
    expect(mockDb.ballot.create).toHaveBeenCalledWith({
      data: {
        roundId: 'round-1',
        participantId: 'part-1',
        deckId: 'deck-1',
        deckVersion: 2,
        superLikePlaceId: 'place-1',
        normalizedHash: 'sha256-normalized-key',
        submissionIdentity: null,
        acceptedAt: undefined,
        choices: {
          create: [
            { deckId: 'deck-1', placeId: 'place-1', decision: 'LIKE' },
            { deckId: 'deck-1', placeId: 'place-2', decision: 'PASS' },
          ],
        },
      },
      include: {
        choices: true,
      },
    });
  });
});
