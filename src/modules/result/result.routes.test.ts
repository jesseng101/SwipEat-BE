// src/modules/result/result.routes.test.ts
// Route and HTTP integration tests for GET /api/v1/rooms/:roomCode/round/result (E4-T07).

import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../app.js';
import { hashToken } from '../../lib/crypto.js';
import { prisma } from '../../lib/prisma.js';

vi.mock('../../lib/prisma.js', () => ({
  prisma: {
    participant: {
      findUnique: vi.fn(),
      findMany: vi.fn(),
    },
    room: {
      findUnique: vi.fn(),
    },
    round: {
      findFirst: vi.fn(),
    },
    roundParticipant: {
      findMany: vi.fn(),
      count: vi.fn(),
    },
    criteriaRecord: {
      findMany: vi.fn(),
    },
    masterDeck: {
      findUnique: vi.fn(),
    },
    deckPlace: {
      findMany: vi.fn(),
    },
    roundResult: {
      findUnique: vi.fn(),
    },
    rematchRequest: {
      findFirst: vi.fn(),
    },
    ballot: {
      count: vi.fn(),
    },
    $transaction: vi.fn().mockImplementation(async (cb: (tx: unknown) => Promise<unknown>) => {
      return cb(prisma);
    }),
  },
}));

describe('Result Routes (GET /api/v1/rooms/:roomCode/round/result)', () => {
  const app = createApp();
  const roomCode = 'ROOM99';
  const validToken = 'valid-supertest-token-43-chars-base64url-001';
  const tokenHash = hashToken(validToken);

  const mockRoom = {
    id: 'room-uuid-1',
    roomCode,
    status: 'ACTIVE' as const,
    stateVersion: 108,
    expiresAt: new Date(Date.now() + 3600_000),
  };

  const mockParticipant = {
    id: 'part-uuid-1',
    roomId: mockRoom.id,
    role: 'HOST' as const,
    nickname: 'HostUser',
    sessionTokenHash: tokenHash,
    room: mockRoom,
  };

  const mockDeck = {
    id: 'deck-uuid-1',
    places: [
      { placeId: 'place-winner', rank: 1 },
      { placeId: 'place-runnerup', rank: 2 },
    ],
  };

  const mockResult = {
    id: 'result-uuid-1',
    roundId: 'round-uuid-1',
    deckId: 'deck-uuid-1',
    trigger: 'ALL_SUBMITTED' as const,
    method: 'DIRECT_SCORE' as const,
    cutoffAt: new Date('2026-11-17T12:00:00Z'),
    includedVoterCount: 3,
    acceptedVoterCount: 3,
    countedBallotIds: ['b1', 'b2', 'b3'],
    scores: { 'place-winner': 3 },
    tiedTopPlaceIds: [],
    drawIndex: null,
    winnerPlaceId: 'place-winner',
    createdAt: new Date('2026-11-17T12:00:01Z'),
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('responds 200 with exact 12 fields for committed result', async () => {
    vi.mocked(prisma.participant.findUnique).mockResolvedValueOnce(mockParticipant as never);
    vi.mocked(prisma.room.findUnique).mockResolvedValueOnce({ stateVersion: 108 } as never);
    vi.mocked(prisma.round.findFirst).mockResolvedValueOnce({
      id: 'round-uuid-1',
      roomId: mockRoom.id,
      roundNo: 1,
      phase: 'RESOLVED',
      result: mockResult,
      deck: mockDeck,
    } as never);

    const res = await request(app)
      .get(`/api/v1/rooms/${roomCode}/round/result`)
      .set('Authorization', `Bearer ${validToken}`);

    expect(res.status).toBe(200);
    expect(Object.keys(res.body)).toHaveLength(12);
    expect(res.body).toEqual({
      roundId: 'round-uuid-1',
      deckId: 'deck-uuid-1',
      roomStateVersion: 108,
      resultId: 'result-uuid-1',
      phase: 'RESOLVED',
      trigger: 'ALL_SUBMITTED',
      method: 'DIRECT_SCORE',
      includedVoterCount: 3,
      acceptedVoterCount: 3,
      winnerPlaceId: 'place-winner',
      winnerPlaceSnapshotRef: 'deck-uuid-1/place-winner',
      tiedTopPlaceIds: [],
    });
  });

  it('responds 200 with exact 3 fields before result (e.g. VOTING)', async () => {
    vi.mocked(prisma.participant.findUnique).mockResolvedValueOnce(mockParticipant as never);
    vi.mocked(prisma.room.findUnique).mockResolvedValueOnce({ stateVersion: 102 } as never);
    vi.mocked(prisma.round.findFirst).mockResolvedValueOnce({
      id: 'round-uuid-1',
      roomId: mockRoom.id,
      roundNo: 1,
      phase: 'VOTING',
      result: null,
    } as never);

    const res = await request(app)
      .get(`/api/v1/rooms/${roomCode}/round/result`)
      .set('Authorization', `Bearer ${validToken}`);

    expect(res.status).toBe(200);
    expect(Object.keys(res.body)).toHaveLength(3);
    expect(res.body).toEqual({
      roundId: 'round-uuid-1',
      phase: 'VOTING',
      roomStateVersion: 102,
    });
  });

  it('responds 401 when Authorization header is missing', async () => {
    const res = await request(app).get(`/api/v1/rooms/${roomCode}/round/result`);

    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('INVALID_SESSION');
  });

  it('responds 400 when room code has invalid format', async () => {
    const res = await request(app)
      .get('/api/v1/rooms/invalid-format-room/round/result')
      .set('Authorization', `Bearer ${validToken}`);

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_ROOM_CODE');
  });

  it('responds 409 CONTEXT_NOT_STARTED when room has no rounds', async () => {
    vi.mocked(prisma.participant.findUnique).mockResolvedValueOnce(mockParticipant as never);
    vi.mocked(prisma.room.findUnique).mockResolvedValueOnce({ stateVersion: 100 } as never);
    vi.mocked(prisma.round.findFirst).mockResolvedValueOnce(null);

    const res = await request(app)
      .get(`/api/v1/rooms/${roomCode}/round/result`)
      .set('Authorization', `Bearer ${validToken}`);

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('CONTEXT_NOT_STARTED');
  });

  describe('GET /context/state with Epic 4 additive object', () => {
    it.each(['HOST', 'GUEST'] as const)(
      'singles out the %s outside the roster for the Rematch exclusion count',
      async (role) => {
        const caller = { ...mockParticipant, role };
        vi.mocked(prisma.participant.findUnique).mockResolvedValueOnce(caller as never);
        vi.mocked(prisma.round.findFirst).mockResolvedValueOnce({
          id: 'round-uuid-1',
          roomId: mockRoom.id,
          roundNo: 1,
          phase: 'RESOLVED',
          startedAt: new Date('2026-11-17T11:00:00Z'),
          includedLockedAt: new Date('2026-11-17T11:30:00Z'),
          lastNoMatchFingerprint: null,
        } as never);

        vi.mocked(prisma.participant.findMany).mockResolvedValueOnce([caller as never]);
        vi.mocked(prisma.roundParticipant.findMany).mockResolvedValueOnce([]);
        vi.mocked(prisma.criteriaRecord.findMany).mockResolvedValueOnce([]);

        // Mock for loadEpic4Supplement
        vi.mocked(prisma.roundResult.findUnique).mockResolvedValue({
          ...mockResult,
        } as never);
        vi.mocked(prisma.deckPlace.findMany).mockResolvedValueOnce([
          {
            id: 'dp-1',
            deckId: 'deck-uuid-1',
            rank: 1,
            totalScore: 100,
            placeId: 'place-winner',
            name: 'Winner Place',
            photoUrl: 'http://img.test/w.jpg',
            address: '123 Win St',
            latitude: 10.7,
            longitude: 106.6,
            cuisineTags: ['VIETNAMESE'],
            priceLevel: 'BUDGET',
            rating: 4.9,
            menuPreview: 'Special pho',
            menuUrl: null,
            dietarySupportTags: [],
            allergenAccommodationTags: [],
            distanceKm: 1.0,
            metadataSource: 'TEAM_SEED',
          } as never,
        ]);
        vi.mocked(prisma.rematchRequest.findFirst).mockResolvedValueOnce(null);

        const res = await request(app)
          .get(`/api/v1/rooms/${roomCode}/context/state`)
          .set('Authorization', `Bearer ${validToken}`);

        expect(res.status).toBe(200);
        expect(res.body.me).toMatchObject({ role, inRound: false });
        expect(res.body.deck).toBeNull();
        expect(res.body.epic4.rematchExcludedPlaceCount).toBe(role === 'HOST' ? 1 : null);
        expect(res.body.epic4.resultPresentation).toEqual({
          winnerPlace: {
            rank: 1,
            placeId: 'place-winner',
            name: 'Winner Place',
            photoUrl: 'http://img.test/w.jpg',
            address: '123 Win St',
            latitude: 10.7,
            longitude: 106.6,
            cuisineTags: ['VIETNAMESE'],
            priceLevel: 'BUDGET',
            rating: 4.9,
            menuPreview: 'Special pho',
            menuUrl: null,
            dietarySupportTags: [],
            allergenAccommodationTags: [],
            distanceKm: 1.0,
            metadataSource: 'TEAM_SEED',
          },
          tiedPlaces: [],
        });
        // Scores must NEVER leak
        expect(res.body.epic4.resultPresentation.winnerPlace.totalScore).toBeUndefined();
      },
    );

    it('returns Lobby state (round: null, epic4: null) when latest round is CANCELLED even if older round was RESOLVED', async () => {
      // Participant auth
      vi.mocked(prisma.participant.findUnique).mockResolvedValueOnce(mockParticipant as never);

      // Latest round is CANCELLED (roundNo 2, while an older roundNo 1 was RESOLVED)
      vi.mocked(prisma.round.findFirst).mockResolvedValueOnce({
        id: 'round-uuid-2',
        roomId: mockRoom.id,
        roundNo: 2,
        phase: 'CANCELLED',
        startedAt: new Date(),
        excludedPlaceIds: [],
        lastNoMatchFingerprint: null,
        includedLockedAt: null,
        previousRoundId: 'round-uuid-1',
      } as never);

      const res = await request(app)
        .get(`/api/v1/rooms/${roomCode}/context/state`)
        .set('Authorization', `Bearer ${validToken}`);

      expect(res.status).toBe(200);
      // State is Lobby: round is null and epic4 is null (not resurrecting round 1!)
      expect(res.body.round).toBeNull();
      expect(res.body.epic4 ?? null).toBeNull();
    });

    it('evaluates latest NO_POSITIVE round itself (winnerPlace: null, tiedPlaces: [])', async () => {
      // Participant auth
      vi.mocked(prisma.participant.findUnique).mockResolvedValueOnce(mockParticipant as never);

      // Latest round is NO_POSITIVE
      vi.mocked(prisma.round.findFirst).mockResolvedValueOnce({
        id: 'round-uuid-no-pos',
        roomId: mockRoom.id,
        roundNo: 2,
        phase: 'NO_POSITIVE',
        startedAt: new Date(),
        excludedPlaceIds: [],
        lastNoMatchFingerprint: null,
        includedLockedAt: new Date(),
        previousRoundId: null,
      } as never);

      vi.mocked(prisma.participant.findMany).mockResolvedValueOnce([mockParticipant as never]);
      vi.mocked(prisma.roundParticipant.findMany).mockResolvedValueOnce([]);
      vi.mocked(prisma.criteriaRecord.findMany).mockResolvedValueOnce([]);

      vi.mocked(prisma.roundResult.findUnique).mockResolvedValue({
        id: 'res-no-pos',
        roundId: 'round-uuid-no-pos',
        deckId: 'deck-uuid-1',
        trigger: 'ALL_SUBMITTED',
        method: 'NONE',
        cutoffAt: new Date(),
        includedVoterCount: 3,
        acceptedVoterCount: 3,
        countedBallotIds: [],
        scores: {},
        tiedTopPlaceIds: [],
        drawIndex: null,
        winnerPlaceId: null,
        createdAt: new Date(),
      } as never);
      vi.mocked(prisma.deckPlace.findMany).mockResolvedValueOnce([]);
      vi.mocked(prisma.rematchRequest.findFirst).mockResolvedValueOnce(null);

      const res = await request(app)
        .get(`/api/v1/rooms/${roomCode}/context/state`)
        .set('Authorization', `Bearer ${validToken}`);

      expect(res.status).toBe(200);
      expect(res.body.round).not.toBeNull();
      expect(res.body.round.phase).toBe('NO_POSITIVE');
      expect(res.body.epic4).toBeDefined();
      expect(res.body.epic4.resultPresentation).toEqual({
        winnerPlace: null,
        tiedPlaces: [],
      });
    });
  });
});
