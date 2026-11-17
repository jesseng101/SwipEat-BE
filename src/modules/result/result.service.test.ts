// src/modules/result/result.service.test.ts
// Unit tests for GET /rooms/:roomCode/round/result service logic (E4-T07).

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { hashToken } from '../../lib/crypto.js';
import { prisma } from '../../lib/prisma.js';
import { getLatestRoundResult } from './result.service.js';

vi.mock('../../lib/prisma.js', () => ({
  prisma: {
    participant: {
      findUnique: vi.fn(),
    },
    room: {
      findUnique: vi.fn(),
    },
    round: {
      findFirst: vi.fn(),
    },
    $transaction: vi.fn().mockImplementation(async (cb: (tx: unknown) => Promise<unknown>) => {
      return cb(prisma);
    }),
  },
}));

describe('Result Service (E4-T07 - getLatestRoundResult)', () => {
  const roomCode = 'TEST99';
  const validToken = 'valid-test-token-43-chars-long-base64url-abc';
  const tokenHash = hashToken(validToken);

  const mockRoom = {
    id: 'room-uuid-1',
    roomCode,
    status: 'ACTIVE' as const,
    stateVersion: 105,
    expiresAt: new Date(Date.now() + 3600_000),
  };

  const mockParticipant = {
    id: 'participant-uuid-1',
    roomId: mockRoom.id,
    role: 'GUEST' as const,
    nickname: 'TestGuest',
    sessionTokenHash: tokenHash,
    room: mockRoom,
  };

  const mockDeck = {
    id: 'deck-uuid-1',
    places: [
      { placeId: 'place-1', rank: 1 },
      { placeId: 'place-2', rank: 2 },
    ],
  };

  const mockResult = {
    id: 'result-uuid-1',
    roundId: 'round-uuid-1',
    deckId: 'deck-uuid-1',
    trigger: 'ALL_SUBMITTED' as const,
    method: 'DIRECT_SCORE' as const,
    cutoffAt: new Date(),
    includedVoterCount: 3,
    acceptedVoterCount: 3,
    countedBallotIds: ['b1', 'b2', 'b3'],
    scores: { 'place-1': 3 },
    tiedTopPlaceIds: [],
    drawIndex: null,
    winnerPlaceId: 'place-1',
    createdAt: new Date(),
  };

  const mockRound = {
    id: 'round-uuid-1',
    roomId: mockRoom.id,
    roundNo: 2,
    phase: 'RESOLVED' as const,
    result: mockResult,
    masterDeck: mockDeck,
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('Authorization & Guard checks', () => {
    it('throws 400 INVALID_ROOM_CODE on malformed room code', async () => {
      await expect(getLatestRoundResult('bad code', validToken)).rejects.toMatchObject({
        code: 'INVALID_ROOM_CODE',
        httpStatus: 400,
      });
    });

    it('throws 401 INVALID_SESSION when token is missing or not a string', async () => {
      await expect(getLatestRoundResult(roomCode, undefined)).rejects.toMatchObject({
        code: 'INVALID_SESSION',
        httpStatus: 401,
      });
      await expect(getLatestRoundResult(roomCode, '')).rejects.toMatchObject({
        code: 'INVALID_SESSION',
        httpStatus: 401,
      });
    });

    it('throws 401 INVALID_SESSION when token hash not found in DB', async () => {
      vi.mocked(prisma.participant.findUnique).mockResolvedValueOnce(null);

      await expect(getLatestRoundResult(roomCode, validToken)).rejects.toMatchObject({
        code: 'INVALID_SESSION',
        httpStatus: 401,
      });
    });

    it('throws 403 NOT_A_PARTICIPANT when participant belongs to another room', async () => {
      vi.mocked(prisma.participant.findUnique).mockResolvedValueOnce({
        ...mockParticipant,
        room: { ...mockRoom, roomCode: 'OTHER1' },
      } as never);

      await expect(getLatestRoundResult(roomCode, validToken)).rejects.toMatchObject({
        code: 'NOT_A_PARTICIPANT',
        httpStatus: 403,
      });
    });

    it('throws 410 ROOM_CLOSED when room status is CLOSED', async () => {
      vi.mocked(prisma.participant.findUnique).mockResolvedValueOnce({
        ...mockParticipant,
        room: { ...mockRoom, status: 'CLOSED' },
      } as never);

      await expect(getLatestRoundResult(roomCode, validToken)).rejects.toMatchObject({
        code: 'ROOM_CLOSED',
        httpStatus: 410,
      });
    });

    it('throws 410 ROOM_EXPIRED when room expiresAt has passed', async () => {
      vi.mocked(prisma.participant.findUnique).mockResolvedValueOnce({
        ...mockParticipant,
        room: { ...mockRoom, expiresAt: new Date(Date.now() - 10_000) },
      } as never);

      await expect(getLatestRoundResult(roomCode, validToken)).rejects.toMatchObject({
        code: 'ROOM_EXPIRED',
        httpStatus: 410,
      });
    });
  });

  describe('Round retrieval and atomicity', () => {
    it('executes in an interactive transaction with RepeatableRead isolation', async () => {
      vi.mocked(prisma.participant.findUnique).mockResolvedValueOnce(mockParticipant as never);
      vi.mocked(prisma.room.findUnique).mockResolvedValueOnce({ stateVersion: 105 } as never);
      vi.mocked(prisma.round.findFirst).mockResolvedValueOnce(mockRound as never);

      await getLatestRoundResult(roomCode, validToken);

      expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), {
        isolationLevel: 'RepeatableRead',
      });
    });

    it('throws 409 CONTEXT_NOT_STARTED when no round exists in the room', async () => {
      vi.mocked(prisma.participant.findUnique).mockResolvedValueOnce(mockParticipant as never);
      vi.mocked(prisma.room.findUnique).mockResolvedValueOnce({ stateVersion: 100 } as never);
      vi.mocked(prisma.round.findFirst).mockResolvedValueOnce(null);

      await expect(getLatestRoundResult(roomCode, validToken)).rejects.toMatchObject({
        code: 'CONTEXT_NOT_STARTED',
        httpStatus: 409,
      });
    });

    it('reads the LATEST round by roundNo DESC (not filtered by cancelled)', async () => {
      vi.mocked(prisma.participant.findUnique).mockResolvedValueOnce(mockParticipant as never);
      vi.mocked(prisma.room.findUnique).mockResolvedValueOnce({ stateVersion: 105 } as never);
      vi.mocked(prisma.round.findFirst).mockResolvedValueOnce(mockRound as never);

      const result = await getLatestRoundResult(roomCode, validToken);

      expect(prisma.round.findFirst).toHaveBeenCalledWith({
        where: { roomId: mockRoom.id },
        orderBy: { roundNo: 'desc' },
        include: {
          result: true,
          masterDeck: {
            include: {
              places: {
                select: { placeId: true, rank: true },
                orderBy: { rank: 'asc' },
              },
            },
          },
        },
      });

      expect(result).toMatchObject({
        roundId: 'round-uuid-1',
        phase: 'RESOLVED',
        winnerPlaceId: 'place-1',
        roomStateVersion: 105,
      });
    });
  });

  describe('Peer access equity: included, waiting, excluded, outside-roster Host get identical payload', () => {
    it.each([
      { role: 'HOST', label: 'outside-roster Host' },
      { role: 'GUEST', label: 'included Guest' },
      { role: 'GUEST', label: 'waiting member' },
      { role: 'GUEST', label: 'excluded member' },
    ])('$label receives identical 12-field peer result payload', async ({ role }) => {
      vi.mocked(prisma.participant.findUnique).mockResolvedValueOnce({
        ...mockParticipant,
        role: role as 'HOST' | 'GUEST',
      } as never);
      vi.mocked(prisma.room.findUnique).mockResolvedValueOnce({ stateVersion: 105 } as never);
      vi.mocked(prisma.round.findFirst).mockResolvedValueOnce(mockRound as never);

      const result = await getLatestRoundResult(roomCode, validToken);

      expect(result).toEqual({
        roundId: 'round-uuid-1',
        deckId: 'deck-uuid-1',
        roomStateVersion: 105,
        resultId: 'result-uuid-1',
        phase: 'RESOLVED',
        trigger: 'ALL_SUBMITTED',
        method: 'DIRECT_SCORE',
        includedVoterCount: 3,
        acceptedVoterCount: 3,
        winnerPlaceId: 'place-1',
        winnerPlaceSnapshotRef: 'deck-uuid-1/place-1',
        tiedTopPlaceIds: [],
      });
    });
  });
});
