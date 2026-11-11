import type { DeckPlace, MasterDeck, Round } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AppError } from '../../common/errors.js';
import { hashToken } from '../../lib/crypto.js';
import { prisma } from '../../lib/prisma.js';
import { getIo } from '../lobby/lobby.gateway.js';
import { emitVoteStatusChanged } from './voting.events.js';
import {
  ALLOWED_VOTING_PHASES,
  assertDeckIntegrity,
  authenticateVotingParticipant,
  loadVotingEntry,
  loadVotingRoster,
  loadVotingRosterSnapshot,
  reconcileVoteStatus,
} from './voting.service.js';

vi.mock('../lobby/lobby.gateway.js', () => ({
  getIo: vi.fn(),
}));

const mockTx = {
  get round() {
    return prisma.round;
  },
  get roundParticipant() {
    return prisma.roundParticipant;
  },
  get ballot() {
    return prisma.ballot;
  },
};

vi.mock('../../lib/prisma.js', () => ({
  prisma: {
    $transaction: vi.fn(async (cb: (tx: unknown) => Promise<unknown>, _options?: unknown) =>
      cb(mockTx),
    ),
    participant: {
      findUnique: vi.fn(),
    },
    round: {
      findFirst: vi.fn(),
      findUnique: vi.fn(),
    },
    roundParticipant: {
      findUnique: vi.fn(),
      findMany: vi.fn(),
    },
    masterDeck: {
      findUnique: vi.fn(),
    },
    ballot: {
      findMany: vi.fn(),
    },
  },
}));

const FUTURE_DATE = new Date(Date.now() + 24 * 60 * 60 * 1000);
const VALID_TOKEN = 'test-token-voting-12345';
const VALID_HASH = hashToken(VALID_TOKEN);

const MOCK_ROOM = {
  id: 'room-uuid-1',
  roomCode: 'VOTE01',
  status: 'ACTIVE' as const,
  expiresAt: FUTURE_DATE,
  refLat: 10.7725,
  refLng: 106.658,
  refLabel: 'HCMUT',
  maxParticipants: 10,
  createdAt: new Date(),
  closedAt: null,
};

const MOCK_PARTICIPANT = {
  id: 'part-uuid-1',
  roomId: 'room-uuid-1',
  nickname: 'Voter1',
  normalizedNickname: 'voter1',
  role: 'HOST' as const,
  connectionStatus: 'CONNECTED' as const,
  sessionTokenHash: VALID_HASH,
  joinedAt: new Date(),
  lastSeenAt: new Date(),
  disconnectedAt: null,
  room: MOCK_ROOM,
};

const MOCK_ROUND: Round = {
  id: 'round-uuid-1',
  roomId: 'room-uuid-1',
  roundNo: 1,
  phase: 'DECK_READY',
  startedAt: new Date(),
  excludedPlaceIds: [],
  lastNoMatchFingerprint: null,
  includedLockedAt: new Date(),
};

describe('Voting Service (E3-T04 & E3-T06)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('authenticateVotingParticipant (T04 eligibility guard)', () => {
    it('throws INVALID_ROOM_CODE on invalid room code format', async () => {
      await expect(authenticateVotingParticipant('BAD!', VALID_TOKEN)).rejects.toMatchObject({
        code: 'INVALID_ROOM_CODE',
        httpStatus: 400,
      });
    });

    it('throws INVALID_SESSION when token is missing', async () => {
      await expect(authenticateVotingParticipant('VOTE01', undefined)).rejects.toMatchObject({
        code: 'INVALID_SESSION',
        httpStatus: 401,
      });
    });

    it('throws INVALID_SESSION when participant is not found by token hash', async () => {
      vi.mocked(prisma.participant.findUnique).mockResolvedValue(null);

      await expect(authenticateVotingParticipant('VOTE01', VALID_TOKEN)).rejects.toMatchObject({
        code: 'INVALID_SESSION',
        httpStatus: 401,
      });
    });

    it('throws NOT_A_PARTICIPANT when participant belongs to another room', async () => {
      vi.mocked(prisma.participant.findUnique).mockResolvedValue({
        ...MOCK_PARTICIPANT,
        room: { ...MOCK_ROOM, roomCode: 'OTHER1' },
      } as never);

      await expect(authenticateVotingParticipant('VOTE01', VALID_TOKEN)).rejects.toMatchObject({
        code: 'NOT_A_PARTICIPANT',
        httpStatus: 403,
      });
    });

    it('throws ROOM_CLOSED when room status is CLOSED', async () => {
      vi.mocked(prisma.participant.findUnique).mockResolvedValue({
        ...MOCK_PARTICIPANT,
        room: { ...MOCK_ROOM, status: 'CLOSED' },
      } as never);

      await expect(authenticateVotingParticipant('VOTE01', VALID_TOKEN)).rejects.toMatchObject({
        code: 'ROOM_CLOSED',
        httpStatus: 410,
      });
    });

    it('throws ROOM_EXPIRED when room expiresAt has passed', async () => {
      vi.mocked(prisma.participant.findUnique).mockResolvedValue({
        ...MOCK_PARTICIPANT,
        room: { ...MOCK_ROOM, expiresAt: new Date(Date.now() - 1000) },
      } as never);

      await expect(authenticateVotingParticipant('VOTE01', VALID_TOKEN)).rejects.toMatchObject({
        code: 'ROOM_EXPIRED',
        httpStatus: 410,
      });
    });

    it('throws CONTEXT_NOT_STARTED when no active round exists', async () => {
      vi.mocked(prisma.participant.findUnique).mockResolvedValue(MOCK_PARTICIPANT as never);
      vi.mocked(prisma.round.findFirst).mockResolvedValue(null);

      await expect(authenticateVotingParticipant('VOTE01', VALID_TOKEN)).rejects.toMatchObject({
        code: 'CONTEXT_NOT_STARTED',
        httpStatus: 409,
      });
    });

    it('throws ROUND_NOT_READY when active round is not DECK_READY', async () => {
      vi.mocked(prisma.participant.findUnique).mockResolvedValue(MOCK_PARTICIPANT as never);
      vi.mocked(prisma.round.findFirst).mockResolvedValue({
        ...MOCK_ROUND,
        phase: 'COLLECTING',
      } as never);

      await expect(authenticateVotingParticipant('VOTE01', VALID_TOKEN)).rejects.toMatchObject({
        code: 'ROUND_NOT_READY',
        httpStatus: 409,
      });
    });

    it('throws 403 NOT_ROUND_PARTICIPANT for late joiner (not in round_participants)', async () => {
      vi.mocked(prisma.participant.findUnique).mockResolvedValue(MOCK_PARTICIPANT as never);
      vi.mocked(prisma.round.findFirst).mockResolvedValue(MOCK_ROUND as never);
      vi.mocked(prisma.roundParticipant.findUnique).mockResolvedValue(null);

      await expect(authenticateVotingParticipant('VOTE01', VALID_TOKEN)).rejects.toMatchObject({
        code: 'NOT_ROUND_PARTICIPANT',
        httpStatus: 403,
      });
    });

    it('throws 403 NOT_ROUND_PARTICIPANT for excluded member', async () => {
      vi.mocked(prisma.participant.findUnique).mockResolvedValue(MOCK_PARTICIPANT as never);
      vi.mocked(prisma.round.findFirst).mockResolvedValue(MOCK_ROUND as never);
      vi.mocked(prisma.roundParticipant.findUnique).mockResolvedValue({
        id: 'rp-uuid-1',
        roundId: MOCK_ROUND.id,
        participantId: MOCK_PARTICIPANT.id,
        excluded: true,
        joinedRoundAt: new Date(),
      } as never);

      await expect(authenticateVotingParticipant('VOTE01', VALID_TOKEN)).rejects.toMatchObject({
        code: 'NOT_ROUND_PARTICIPANT',
        httpStatus: 403,
      });
    });

    it('succeeds and returns VotingContext for eligible current-round participant', async () => {
      vi.mocked(prisma.participant.findUnique).mockResolvedValue(MOCK_PARTICIPANT as never);
      vi.mocked(prisma.round.findFirst).mockResolvedValue(MOCK_ROUND as never);
      const member = {
        id: 'rp-uuid-1',
        roundId: MOCK_ROUND.id,
        participantId: MOCK_PARTICIPANT.id,
        excluded: false,
        joinedRoundAt: new Date(),
      };
      vi.mocked(prisma.roundParticipant.findUnique).mockResolvedValue(member as never);

      const ctx = await authenticateVotingParticipant('VOTE01', VALID_TOKEN);
      expect(ctx.room.id).toBe(MOCK_ROOM.id);
      expect(ctx.participant.id).toBe(MOCK_PARTICIPANT.id);
      expect(ctx.round.id).toBe(MOCK_ROUND.id);
      expect(ctx.roundParticipant.id).toBe(member.id);
    });
  });

  describe('assertDeckIntegrity (FR-31)', () => {
    const makeDeck = (
      placeCount: number,
      duplicate = false,
    ): MasterDeck & { places: DeckPlace[] } => {
      const places: DeckPlace[] = Array.from({ length: placeCount }, (_, i) => {
        const placeId = duplicate && i === 1 ? 'place-1' : `place-${i + 1}`;
        return {
          id: `dp-${i + 1}`,
          deckId: 'deck-uuid-1',
          rank: i + 1,
          totalScore: 100 - i,
          placeId,
          name: `Place ${i + 1}`,
          photoUrl: '/photo.jpg',
          address: 'Address',
          latitude: 10.7,
          longitude: 106.6,
          cuisineTags: ['VIETNAMESE'],
          priceLevel: 'BUDGET',
          rating: 4.5,
          menuPreview: 'Menu',
          menuUrl: null,
          dietarySupportTags: [],
          allergenAccommodationTags: [],
          distanceKm: 1.0,
          metadataSource: 'TEAM_SEED',
        };
      });

      return {
        id: 'deck-uuid-1',
        roundId: MOCK_ROUND.id,
        effectiveRadiusKm: 5,
        size: placeCount,
        version: 1,
        generatedAt: new Date(),
        places,
      };
    };

    it('throws DECK_INVALID when deck is null', () => {
      expect(() => assertDeckIntegrity(null, MOCK_ROUND)).toThrowError(AppError);
      expect(() => assertDeckIntegrity(null, MOCK_ROUND)).toThrowError(
        expect.objectContaining({ code: 'DECK_INVALID' }),
      );
    });

    it('throws DECK_INVALID when deck places are empty (0 places)', () => {
      const emptyDeck = makeDeck(0);
      expect(() => assertDeckIntegrity(emptyDeck, MOCK_ROUND)).toThrowError(
        expect.objectContaining({ code: 'DECK_INVALID' }),
      );
    });

    it('throws DECK_INVALID when deck places exceed 20 (> 20 places)', () => {
      const hugeDeck = makeDeck(21);
      expect(() => assertDeckIntegrity(hugeDeck, MOCK_ROUND)).toThrowError(
        expect.objectContaining({ code: 'DECK_INVALID' }),
      );
    });

    it('throws DECK_INVALID when deck contains duplicate place IDs', () => {
      const dupDeck = makeDeck(5, true);
      expect(() => assertDeckIntegrity(dupDeck, MOCK_ROUND)).toThrowError(
        expect.objectContaining({ code: 'DECK_INVALID' }),
      );
    });

    it('throws DECK_INVALID when deck.size does not match places.length', () => {
      const mismatchedDeck = {
        ...makeDeck(5),
        size: 10,
      };
      expect(() => assertDeckIntegrity(mismatchedDeck, MOCK_ROUND)).toThrowError(
        expect.objectContaining({ code: 'DECK_INVALID' }),
      );
    });

    it('throws DECK_INVALID when deck is not in ALLOWED_VOTING_PHASES', () => {
      const validDeck = makeDeck(12);
      expect(() =>
        assertDeckIntegrity(validDeck, { ...MOCK_ROUND, phase: 'COLLECTING' }),
      ).toThrowError(expect.objectContaining({ code: 'DECK_INVALID' }));
    });

    it('passes assertion when deck is valid and round phase is in ALLOWED_VOTING_PHASES', () => {
      const validDeck = makeDeck(12);
      for (const phase of ALLOWED_VOTING_PHASES) {
        expect(() => assertDeckIntegrity(validDeck, { ...MOCK_ROUND, phase })).not.toThrow();
      }
    });
  });

  describe('loadVotingRosterSnapshot & loadVotingEntry (T04 / T06)', () => {
    it('returns deterministic initial roster with updatedAt = round.startedAt when 0 ballots submitted', async () => {
      const startedAt = new Date('2026-11-10T10:00:00.000Z');
      vi.mocked(prisma.round.findUnique).mockResolvedValue({
        id: 'round-uuid-1',
        startedAt,
      } as never);

      const members = [
        {
          participantId: 'p1',
          participant: {
            id: 'p1',
            nickname: 'HostUser',
            role: 'HOST',
            joinedAt: new Date('2026-11-10T09:00:00Z'),
          },
        },
        {
          participantId: 'p2',
          participant: {
            id: 'p2',
            nickname: 'Guest1',
            role: 'GUEST',
            joinedAt: new Date('2026-11-10T09:05:00Z'),
          },
        },
      ];
      vi.mocked(prisma.roundParticipant.findMany).mockResolvedValue(members as never);
      vi.mocked(prisma.ballot.findMany).mockResolvedValue([]);

      const snapshot = await loadVotingRosterSnapshot('round-uuid-1');

      expect(snapshot.roundId).toBe('round-uuid-1');
      expect(snapshot.updatedAt).toBe(startedAt.toISOString());
      expect(snapshot.roster).toHaveLength(2);
      expect(snapshot.roster[0]!.status).toBe('PENDING');
      expect(snapshot.roster[1]!.status).toBe('PENDING');
    });

    it('derives updatedAt from max(ballots.acceptedAt) and updates status to SUBMITTED', async () => {
      const startedAt = new Date('2026-11-10T10:00:00.000Z');
      const ballotTime1 = new Date('2026-11-10T10:02:00.000Z');
      const ballotTime2 = new Date('2026-11-10T10:05:00.000Z');

      vi.mocked(prisma.round.findUnique).mockResolvedValue({
        id: 'round-uuid-1',
        startedAt,
      } as never);

      const members = [
        {
          participantId: 'p1',
          participant: {
            id: 'p1',
            nickname: 'HostUser',
            role: 'HOST',
            joinedAt: new Date('2026-11-10T09:00:00Z'),
          },
        },
        {
          participantId: 'p2',
          participant: {
            id: 'p2',
            nickname: 'Guest1',
            role: 'GUEST',
            joinedAt: new Date('2026-11-10T09:05:00Z'),
          },
        },
      ];
      vi.mocked(prisma.roundParticipant.findMany).mockResolvedValue(members as never);
      vi.mocked(prisma.ballot.findMany).mockResolvedValue([
        { participantId: 'p1', acceptedAt: ballotTime1 },
        { participantId: 'p2', acceptedAt: ballotTime2 },
      ] as never);

      const snapshot = await loadVotingRosterSnapshot('round-uuid-1');

      expect(snapshot.roundId).toBe('round-uuid-1');
      // Must be max(ballotTime1, ballotTime2) = ballotTime2
      expect(snapshot.updatedAt).toBe(ballotTime2.toISOString());
      expect(snapshot.roster[0]!.status).toBe('SUBMITTED');
      expect(snapshot.roster[1]!.status).toBe('SUBMITTED');
    });

    it('snapshot concurrency regression: older snapshot has older updatedAt, preventing stale overwrites', async () => {
      const startedAt = new Date('2026-11-10T10:00:00.000Z');
      const t1 = new Date('2026-11-10T10:01:00.000Z');
      const t2 = new Date('2026-11-10T10:03:00.000Z');

      vi.mocked(prisma.round.findUnique).mockResolvedValue({
        id: 'round-uuid-1',
        startedAt,
      } as never);

      const members = [
        {
          participantId: 'p1',
          participant: { id: 'p1', nickname: 'Host', role: 'HOST', joinedAt: new Date() },
        },
        {
          participantId: 'p2',
          participant: { id: 'p2', nickname: 'Guest', role: 'GUEST', joinedAt: new Date() },
        },
      ];
      vi.mocked(prisma.roundParticipant.findMany).mockResolvedValue(members as never);

      // Snapshot 1 (only p1 submitted at t1)
      vi.mocked(prisma.ballot.findMany).mockResolvedValueOnce([
        { participantId: 'p1', acceptedAt: t1 },
      ] as never);
      const snapshot1 = await loadVotingRosterSnapshot('round-uuid-1');

      // Snapshot 2 (both p1 and p2 submitted at t2)
      vi.mocked(prisma.ballot.findMany).mockResolvedValueOnce([
        { participantId: 'p1', acceptedAt: t1 },
        { participantId: 'p2', acceptedAt: t2 },
      ] as never);
      const snapshot2 = await loadVotingRosterSnapshot('round-uuid-1');

      expect(new Date(snapshot1.updatedAt).getTime()).toBeLessThan(
        new Date(snapshot2.updatedAt).getTime(),
      );
      // Client comparing snapshot1 against snapshot2 will discard snapshot1 as older
      expect(snapshot1.roster.filter((r) => r.status === 'SUBMITTED')).toHaveLength(1);
      expect(snapshot2.roster.filter((r) => r.status === 'SUBMITTED')).toHaveLength(2);
    });

    it('executes snapshot reads within an interactive transaction with explicit RepeatableRead isolation', async () => {
      const startedAt = new Date('2026-11-10T10:00:00.000Z');
      vi.mocked(prisma.round.findUnique).mockResolvedValue({
        id: 'round-uuid-1',
        startedAt,
      } as never);
      vi.mocked(prisma.roundParticipant.findMany).mockResolvedValue([]);
      vi.mocked(prisma.ballot.findMany).mockResolvedValue([]);

      await loadVotingRosterSnapshot('round-uuid-1');

      expect(prisma.$transaction).toHaveBeenCalledWith(
        expect.any(Function),
        expect.objectContaining({
          isolationLevel: 'RepeatableRead',
        }),
      );
    });

    it('isolation regression: concurrent writes outside transaction do not affect snapshot-scoped reads', async () => {
      const startedAt = new Date('2026-11-10T10:00:00.000Z');
      const ballotTime = new Date('2026-11-10T10:02:00.000Z');

      // Inside tx: stable snapshot of 2 participants, 1 ballot
      const snapshotMembers = [
        {
          participantId: 'p1',
          participant: { id: 'p1', nickname: 'Host', role: 'HOST', joinedAt: new Date() },
        },
        {
          participantId: 'p2',
          participant: { id: 'p2', nickname: 'Guest1', role: 'GUEST', joinedAt: new Date() },
        },
      ];
      const snapshotBallots = [{ participantId: 'p1', acceptedAt: ballotTime }];

      // Dedicated tx mock simulating snapshot isolation
      const isolatedTx = {
        round: { findUnique: vi.fn().mockResolvedValue({ id: 'round-uuid-1', startedAt }) },
        roundParticipant: { findMany: vi.fn().mockResolvedValue(snapshotMembers) },
        ballot: { findMany: vi.fn().mockResolvedValue(snapshotBallots) },
      };

      vi.mocked(prisma.$transaction).mockImplementationOnce(async (cb: unknown) => {
        if (typeof cb === 'function') {
          return (cb as (tx: unknown) => unknown)(isolatedTx);
        }
        return undefined;
      });

      const snapshot = await loadVotingRosterSnapshot('round-uuid-1');

      expect(snapshot.roundId).toBe('round-uuid-1');
      expect(snapshot.updatedAt).toBe(ballotTime.toISOString());
      expect(snapshot.roster).toHaveLength(2);
      expect(snapshot.roster.find((p) => p.participantId === 'p1')?.status).toBe('SUBMITTED');
      expect(snapshot.roster.find((p) => p.participantId === 'p2')?.status).toBe('PENDING');

      // Verify all queries executed on isolatedTx, not bare prisma
      expect(isolatedTx.round.findUnique).toHaveBeenCalledTimes(1);
      expect(isolatedTx.roundParticipant.findMany).toHaveBeenCalledTimes(1);
      expect(isolatedTx.ballot.findMany).toHaveBeenCalledTimes(1);
    });

    it('loadVotingRoster returns participant status without leaking choices, progress or secrets', async () => {
      const startedAt = new Date('2026-11-10T10:00:00.000Z');
      vi.mocked(prisma.round.findUnique).mockResolvedValue({
        id: 'round-uuid-1',
        startedAt,
      } as never);

      const members = [
        {
          participantId: 'p1',
          participant: {
            id: 'p1',
            nickname: 'HostUser',
            role: 'HOST',
            joinedAt: new Date('2026-11-09T08:00:00Z'),
          },
        },
        {
          participantId: 'p2',
          participant: {
            id: 'p2',
            nickname: 'Guest1',
            role: 'GUEST',
            joinedAt: new Date('2026-11-09T08:05:00Z'),
          },
        },
      ];

      vi.mocked(prisma.roundParticipant.findMany).mockResolvedValue(members as never);
      vi.mocked(prisma.ballot.findMany).mockResolvedValue([
        { participantId: 'p1', acceptedAt: new Date() },
      ] as never);

      const roster = await loadVotingRoster('round-uuid-1');

      expect(roster).toHaveLength(2);
      expect(roster[0]).toEqual({
        participantId: 'p1',
        displayName: 'HostUser',
        isHost: true,
        status: 'SUBMITTED',
      });
      expect(roster[1]).toEqual({
        participantId: 'p2',
        displayName: 'Guest1',
        isHost: false,
        status: 'PENDING',
      });

      // Strict privacy check: no leaked fields
      for (const entry of roster) {
        expect(entry).not.toHaveProperty('choices');
        expect(entry).not.toHaveProperty('progress');
        expect(entry).not.toHaveProperty('superLike');
        expect(entry).not.toHaveProperty('totals');
        expect(entry).not.toHaveProperty('score');
      }
    });

    it('loadVotingEntry returns roundId, me, places and roster without duplicate aliases or leaked fields', async () => {
      const places: DeckPlace[] = [
        {
          id: 'dp-1',
          deckId: 'deck-uuid-1',
          rank: 1,
          totalScore: 99,
          placeId: 'place-1',
          name: 'Phở Hòa',
          photoUrl: '/pho.jpg',
          address: '260C Pasteur, Q3',
          latitude: 10.78,
          longitude: 106.69,
          cuisineTags: ['VIETNAMESE'],
          priceLevel: 'BUDGET',
          rating: 4.6,
          menuPreview: 'Phở tái, nạm, gầu',
          menuUrl: null,
          dietarySupportTags: [],
          allergenAccommodationTags: [],
          distanceKm: 1.2,
          metadataSource: 'TEAM_SEED',
        },
      ];

      vi.mocked(prisma.masterDeck.findUnique).mockResolvedValue({
        id: 'deck-uuid-1',
        roundId: MOCK_ROUND.id,
        effectiveRadiusKm: 5,
        size: 1,
        version: 2,
        generatedAt: new Date(),
        places,
      } as never);

      vi.mocked(prisma.round.findUnique).mockResolvedValue({
        id: MOCK_ROUND.id,
        startedAt: new Date(),
      } as never);

      vi.mocked(prisma.roundParticipant.findMany).mockResolvedValue([
        {
          participantId: 'p1',
          participant: {
            id: 'p1',
            nickname: 'HostUser',
            role: 'HOST',
            joinedAt: new Date(),
          },
        },
      ] as never);
      vi.mocked(prisma.ballot.findMany).mockResolvedValue([]);

      const entry = await loadVotingEntry(MOCK_ROUND, 'p1');

      expect(entry.roundId).toBe(MOCK_ROUND.id);
      expect(entry.deckId).toBe('deck-uuid-1');
      expect(entry.deckVersion).toBe(2);
      expect(entry.me).toEqual({ participantId: 'p1' });
      expect(entry.myStatus).toBe('PENDING');
      expect(entry).not.toHaveProperty('status'); // redundant alias removed

      expect(entry.places).toHaveLength(1);
      const place = entry.places[0]!;
      expect(place.photoUrl).toBe('/pho.jpg');
      expect(place.distanceKm).toBe(1.2);
      expect(place).not.toHaveProperty('image'); // redundant alias removed
      expect(place).not.toHaveProperty('estimatedDistance'); // redundant alias removed
    });
  });

  describe('emitVoteStatusChanged (T06)', () => {
    it('broadcasts vote:status-changed targeting eligible participants with single io.to([...rooms]).emit', async () => {
      const mockEmit = vi.fn();
      const mockTo = vi.fn().mockReturnValue({ emit: mockEmit });
      vi.mocked(getIo).mockReturnValue({ to: mockTo } as never);

      const startedAt = new Date('2026-11-10T10:00:00.000Z');
      const ballotTime = new Date('2026-11-10T10:02:00.000Z');
      vi.mocked(prisma.round.findUnique).mockResolvedValue({
        id: 'round-uuid-1',
        startedAt,
      } as never);

      const members = [
        {
          participantId: 'p1',
          participant: { id: 'p1', nickname: 'Host', role: 'HOST', joinedAt: new Date() },
        },
        {
          participantId: 'p2',
          participant: { id: 'p2', nickname: 'Guest', role: 'GUEST', joinedAt: new Date() },
        },
      ];
      // roundParticipant.findMany called by both emitVoteStatusChanged and loadVotingRosterSnapshot
      vi.mocked(prisma.roundParticipant.findMany).mockResolvedValue(members as never);
      vi.mocked(prisma.ballot.findMany).mockResolvedValue([
        { participantId: 'p1', acceptedAt: ballotTime },
      ] as never);

      const payload = await emitVoteStatusChanged('room-uuid-1', 'round-uuid-1');

      // Uses single io.to([...rooms]) call
      expect(mockTo).toHaveBeenCalledTimes(1);
      expect(mockTo).toHaveBeenCalledWith(['participant:p1', 'participant:p2']);
      expect(mockEmit).toHaveBeenCalledTimes(1);
      expect(mockEmit).toHaveBeenCalledWith('vote:status-changed', payload);

      // Payload contains roundId, data-derived updatedAt, and roster
      expect(payload.roundId).toBe('round-uuid-1');
      expect(payload.updatedAt).toBe(ballotTime.toISOString());
      expect(payload.roster).toHaveLength(2);
      expect(payload.roster[0]!.status).toBe('SUBMITTED');
      expect(payload.roster[1]!.status).toBe('PENDING');

      // Privacy: no choices leaked
      expect(payload).not.toHaveProperty('choices');
      expect(payload).not.toHaveProperty('superLike');
    });

    it('accepts preloaded snapshot directly to avoid redundant DB queries', async () => {
      const mockEmit = vi.fn();
      const mockTo = vi.fn().mockReturnValue({ emit: mockEmit });
      vi.mocked(getIo).mockReturnValue({ to: mockTo } as never);

      vi.mocked(prisma.roundParticipant.findMany).mockResolvedValue([
        { participantId: 'p1' },
      ] as never);

      const preloaded = {
        roundId: 'round-uuid-1',
        roster: [
          { participantId: 'p1', displayName: 'Host', isHost: true, status: 'SUBMITTED' as const },
        ],
        updatedAt: '2026-11-10T10:02:00.000Z',
      };

      const result = await emitVoteStatusChanged('room-uuid-1', 'round-uuid-1', preloaded);

      expect(result).toBe(preloaded);
      expect(mockTo).toHaveBeenCalledWith(['participant:p1']);
      expect(mockEmit).toHaveBeenCalledWith('vote:status-changed', preloaded);
    });

    it('catches and logs errors without throwing when getIo throws', async () => {
      vi.mocked(getIo).mockImplementation(() => {
        throw new Error('Socket.IO not initialized');
      });

      vi.mocked(prisma.round.findUnique).mockResolvedValue({
        id: 'round-uuid-1',
        startedAt: new Date(),
      } as never);
      vi.mocked(prisma.roundParticipant.findMany).mockResolvedValue([]);
      vi.mocked(prisma.ballot.findMany).mockResolvedValue([]);

      await expect(emitVoteStatusChanged('room-uuid-1', 'round-uuid-1')).resolves.toBeDefined();
    });
  });

  describe('reconcileVoteStatus (safe client reconciliation protocol)', () => {
    const t0 = '2026-11-10T10:00:00.000Z';
    const t1 = '2026-11-10T10:01:00.000Z';
    const t2 = '2026-11-10T10:02:00.000Z';

    const baseState = {
      roundId: 'round-uuid-1',
      roster: [
        { participantId: 'p1', displayName: 'Host', isHost: true, status: 'PENDING' as const },
        { participantId: 'p2', displayName: 'Guest', isHost: false, status: 'PENDING' as const },
      ],
      updatedAt: t0,
    };

    it('returns incoming payload when current local state is null', () => {
      const incoming = {
        roundId: 'round-uuid-1',
        roster: [
          { participantId: 'p1', displayName: 'Host', isHost: true, status: 'PENDING' as const },
        ],
        updatedAt: t0,
      };
      expect(reconcileVoteStatus(null, incoming)).toEqual(incoming);
    });

    it('ignores incoming payload when roundId does not match current round', () => {
      const incoming = {
        roundId: 'different-round-uuid',
        roster: [
          { participantId: 'p1', displayName: 'Host', isHost: true, status: 'SUBMITTED' as const },
        ],
        updatedAt: t2,
      };
      expect(reconcileVoteStatus(baseState, incoming)).toEqual(baseState);
    });

    it('discards strictly stale payload when incoming.updatedAt < current.updatedAt', () => {
      const current = {
        roundId: 'round-uuid-1',
        roster: [
          { participantId: 'p1', displayName: 'Host', isHost: true, status: 'SUBMITTED' as const },
          {
            participantId: 'p2',
            displayName: 'Guest',
            isHost: false,
            status: 'SUBMITTED' as const,
          },
        ],
        updatedAt: t2,
      };

      const stale = {
        roundId: 'round-uuid-1',
        roster: [
          { participantId: 'p1', displayName: 'Host', isHost: true, status: 'PENDING' as const },
          { participantId: 'p2', displayName: 'Guest', isHost: false, status: 'PENDING' as const },
        ],
        updatedAt: t1,
      };

      const reconciled = reconcileVoteStatus(current, stale);
      expect(reconciled).toEqual(current);
    });

    it('equal timestamps race: normal arrival order merges monotonic SUBMITTED status', () => {
      // Voter 1 submits at t1
      const event1 = {
        roundId: 'round-uuid-1',
        roster: [
          { participantId: 'p1', displayName: 'Host', isHost: true, status: 'SUBMITTED' as const },
          { participantId: 'p2', displayName: 'Guest', isHost: false, status: 'PENDING' as const },
        ],
        updatedAt: t1,
      };

      // Voter 2 submits at identical millisecond t1
      const event2 = {
        roundId: 'round-uuid-1',
        roster: [
          { participantId: 'p1', displayName: 'Host', isHost: true, status: 'SUBMITTED' as const },
          {
            participantId: 'p2',
            displayName: 'Guest',
            isHost: false,
            status: 'SUBMITTED' as const,
          },
        ],
        updatedAt: t1,
      };

      const step1 = reconcileVoteStatus(baseState, event1);
      expect(step1.roster.find((p) => p.participantId === 'p1')?.status).toBe('SUBMITTED');
      expect(step1.roster.find((p) => p.participantId === 'p2')?.status).toBe('PENDING');

      const step2 = reconcileVoteStatus(step1, event2);
      expect(step2.roster.find((p) => p.participantId === 'p1')?.status).toBe('SUBMITTED');
      expect(step2.roster.find((p) => p.participantId === 'p2')?.status).toBe('SUBMITTED');
    });

    it('equal timestamps race: reverse arrival order preserves SUBMITTED (stale event cannot revert to PENDING)', () => {
      // Event 2 (both submitted at t1) arrives first
      const event2 = {
        roundId: 'round-uuid-1',
        roster: [
          { participantId: 'p1', displayName: 'Host', isHost: true, status: 'SUBMITTED' as const },
          {
            participantId: 'p2',
            displayName: 'Guest',
            isHost: false,
            status: 'SUBMITTED' as const,
          },
        ],
        updatedAt: t1,
      };

      // Delayed Event 1 (V2 still PENDING, same updatedAt t1) arrives second
      const delayedEvent1 = {
        roundId: 'round-uuid-1',
        roster: [
          { participantId: 'p1', displayName: 'Host', isHost: true, status: 'SUBMITTED' as const },
          { participantId: 'p2', displayName: 'Guest', isHost: false, status: 'PENDING' as const },
        ],
        updatedAt: t1,
      };

      const step1 = reconcileVoteStatus(baseState, event2);
      expect(step1.roster.find((p) => p.participantId === 'p2')?.status).toBe('SUBMITTED');

      // Crucial test: delayed event with V2: PENDING and equal timestamp must NOT revert V2
      const step2 = reconcileVoteStatus(step1, delayedEvent1);
      expect(step2.roster.find((p) => p.participantId === 'p1')?.status).toBe('SUBMITTED');
      expect(step2.roster.find((p) => p.participantId === 'p2')?.status).toBe('SUBMITTED');
    });

    it('reverse commit ordering race: earlier acceptedAt committing later does not cause stale overwrite', () => {
      // Scenario:
      // T1 starts with acceptedAt = 10:00:01 (t1), commits slow
      // T2 starts with acceptedAt = 10:00:02 (t2), commits fast
      // When T2 commits first: max(acceptedAt) = t2, V1 is PENDING, V2 is SUBMITTED
      const eventFromT2 = {
        roundId: 'round-uuid-1',
        roster: [
          { participantId: 'p1', displayName: 'Host', isHost: true, status: 'PENDING' as const },
          {
            participantId: 'p2',
            displayName: 'Guest',
            isHost: false,
            status: 'SUBMITTED' as const,
          },
        ],
        updatedAt: t2,
      };

      // When T1 commits later: max(acceptedAt) is max(t1, t2) = t2. Both V1 and V2 are SUBMITTED.
      const eventFromT1 = {
        roundId: 'round-uuid-1',
        roster: [
          { participantId: 'p1', displayName: 'Host', isHost: true, status: 'SUBMITTED' as const },
          {
            participantId: 'p2',
            displayName: 'Guest',
            isHost: false,
            status: 'SUBMITTED' as const,
          },
        ],
        updatedAt: t2,
      };

      // Case A: Normal event arrival (T2 event arrives, then T1 event arrives)
      const stateA1 = reconcileVoteStatus(baseState, eventFromT2);
      expect(stateA1.roster.find((p) => p.participantId === 'p1')?.status).toBe('PENDING');
      expect(stateA1.roster.find((p) => p.participantId === 'p2')?.status).toBe('SUBMITTED');

      const stateA2 = reconcileVoteStatus(stateA1, eventFromT1);
      expect(stateA2.roster.find((p) => p.participantId === 'p1')?.status).toBe('SUBMITTED');
      expect(stateA2.roster.find((p) => p.participantId === 'p2')?.status).toBe('SUBMITTED');

      // Case B: Reverse event arrival (T1 event arrives first, then delayed T2 event arrives)
      const stateB1 = reconcileVoteStatus(baseState, eventFromT1);
      expect(stateB1.roster.find((p) => p.participantId === 'p1')?.status).toBe('SUBMITTED');
      expect(stateB1.roster.find((p) => p.participantId === 'p2')?.status).toBe('SUBMITTED');

      const stateB2 = reconcileVoteStatus(stateB1, eventFromT2);
      // Delayed T2 event has V1: PENDING and equal updatedAt (t2), but V1 is already SUBMITTED
      expect(stateB2.roster.find((p) => p.participantId === 'p1')?.status).toBe('SUBMITTED');
      expect(stateB2.roster.find((p) => p.participantId === 'p2')?.status).toBe('SUBMITTED');
    });
  });
});
