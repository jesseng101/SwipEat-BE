// src/modules/context/context.service.test.ts
// Unit tests for EPIC 2 Context Collection service logic (contract §6).

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppError } from '../../common/errors.js';
import { prisma } from '../../lib/prisma.js';
import { contextEvents } from './context.events.js';
import {
  cancelContextCollection,
  getMyCriteria,
  saveDraftCriteria,
  startContextCollection,
  submitCriteria,
} from './context.service.js';

// ─── Mock dependencies ────────────────────────────────────────────────────────

vi.mock('../../lib/prisma.js', () => ({
  prisma: {
    $queryRaw: vi.fn().mockResolvedValue([]),
    participant: {
      findUnique: vi.fn(),
      findMany: vi.fn(),
    },
    room: {
      findUnique: vi.fn(),
    },
    round: {
      findFirst: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      aggregate: vi.fn(),
    },
    rematchRequest: { findFirst: vi.fn().mockResolvedValue(null) },
    roundResult: { findUnique: vi.fn().mockResolvedValue(null) },
    deckPlace: { findMany: vi.fn().mockResolvedValue([]) },
    roundParticipant: {
      findUnique: vi.fn(),
      findMany: vi.fn(),
      createMany: vi.fn(),
      deleteMany: vi.fn(),
    },
    criteriaRecord: {
      findUnique: vi.fn(),
      findMany: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      upsert: vi.fn(),
      deleteMany: vi.fn(),
    },
    masterDeck: {
      findUnique: vi.fn(),
    },
    $transaction: vi.fn().mockImplementation(async (arg: unknown) => {
      if (typeof arg === 'function') return (arg as (tx: typeof prisma) => unknown)(prisma);
      return Promise.all(arg as unknown[]);
    }),
  },
}));

vi.mock('./context.events.js', () => ({
  contextEvents: {
    started: vi.fn(),
    statusChanged: vi.fn(),
    cancelled: vi.fn(),
    criteriaUpdated: vi.fn(),
  },
}));

describe('Context Service', () => {
  const dummyRoom = {
    id: 'room-1',
    roomCode: 'ABC123',
    status: 'ACTIVE' as const,
    expiresAt: new Date(Date.now() + 86400000),
    refLat: 10.7725,
    refLng: 106.658,
    refLabel: 'HCMUT',
    maxParticipants: 10,
    createdAt: new Date(),
    closedAt: null,
    stateVersion: 0,
  };

  const hostParticipant = {
    id: 'p-host',
    roomId: 'room-1',
    nickname: 'HostUser',
    normalizedNickname: 'hostuser',
    role: 'HOST' as const,
    connectionStatus: 'CONNECTED' as const,
    sessionTokenHash: 'hash-host',
    joinedAt: new Date('2026-10-20T08:00:00.000Z'),
    lastSeenAt: new Date(),
    disconnectedAt: null,
  };

  const guestParticipant = {
    id: 'p-guest',
    roomId: 'room-1',
    nickname: 'GuestUser',
    normalizedNickname: 'guestuser',
    role: 'GUEST' as const,
    connectionStatus: 'CONNECTED' as const,
    sessionTokenHash: 'hash-guest',
    joinedAt: new Date('2026-10-20T08:01:00.000Z'),
    lastSeenAt: new Date(),
    disconnectedAt: null,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(prisma.room.findUnique).mockResolvedValue(dummyRoom as never);
  });

  describe('startContextCollection (T04)', () => {
    it('rejects if caller is not the Host (403 NOT_HOST)', async () => {
      vi.mocked(prisma.participant.findUnique).mockResolvedValueOnce(guestParticipant);
      await expect(startContextCollection(dummyRoom, guestParticipant)).rejects.toThrowError(
        AppError,
      );

      try {
        vi.mocked(prisma.participant.findUnique).mockResolvedValueOnce(guestParticipant);
        await startContextCollection(dummyRoom, guestParticipant);
      } catch (err) {
        expect((err as AppError).code).toBe('NOT_HOST');
      }
    });

    it('rejects if an active round is already DECK_READY (409 DECK_ALREADY_FINALIZED)', async () => {
      vi.mocked(prisma.participant.findUnique).mockResolvedValueOnce(hostParticipant);
      vi.mocked(prisma.round.findFirst).mockResolvedValueOnce({
        id: 'round-1',
        roomId: 'room-1',
        roundNo: 1,
        phase: 'DECK_READY',
        startedAt: new Date(),
        excludedPlaceIds: [],
        lastNoMatchFingerprint: null,
        includedLockedAt: null,
        previousRoundId: null,
      });

      await expect(startContextCollection(dummyRoom, hostParticipant)).rejects.toThrowError(
        AppError,
      );
    });

    it('returns existing round idempotently if round is already COLLECTING (200, created: false)', async () => {
      const activeRound = {
        id: 'round-1',
        roomId: 'room-1',
        roundNo: 1,
        phase: 'COLLECTING' as const,
        startedAt: new Date(),
        excludedPlaceIds: [],
        lastNoMatchFingerprint: null,
        includedLockedAt: null,
        previousRoundId: null,
      };

      vi.mocked(prisma.participant.findUnique).mockResolvedValueOnce(hostParticipant);
      vi.mocked(prisma.round.findFirst).mockResolvedValue(activeRound);
      vi.mocked(prisma.participant.findMany).mockResolvedValue([hostParticipant, guestParticipant]);
      vi.mocked(prisma.roundParticipant.findMany).mockResolvedValue([
        {
          id: 'rp-1',
          roundId: 'round-1',
          participantId: 'p-host',
          excluded: false,
          joinedRoundAt: new Date(),
        },
        {
          id: 'rp-2',
          roundId: 'round-1',
          participantId: 'p-guest',
          excluded: false,
          joinedRoundAt: new Date(),
        },
      ]);
      vi.mocked(prisma.criteriaRecord.findMany).mockResolvedValue([]);

      const result = await startContextCollection(dummyRoom, hostParticipant);

      expect(result.created).toBe(false);
      expect(result.state.round?.roundNo).toBe(1);
      expect(contextEvents.started).not.toHaveBeenCalled();
    });

    it('rejects if fewer than 3 participants in room (409 NOT_ENOUGH_PARTICIPANTS)', async () => {
      vi.mocked(prisma.participant.findUnique).mockResolvedValueOnce(hostParticipant);
      vi.mocked(prisma.round.findFirst).mockResolvedValueOnce(null);
      vi.mocked(prisma.participant.findMany).mockResolvedValueOnce([
        hostParticipant,
        guestParticipant,
      ]); // only 2

      await expect(startContextCollection(dummyRoom, hostParticipant)).rejects.toThrowError(
        AppError,
      );

      try {
        vi.mocked(prisma.participant.findUnique).mockResolvedValueOnce(hostParticipant);
        vi.mocked(prisma.round.findFirst).mockResolvedValueOnce(null);
        vi.mocked(prisma.participant.findMany).mockResolvedValueOnce([
          hostParticipant,
          guestParticipant,
        ]);
        await startContextCollection(dummyRoom, hostParticipant);
      } catch (err) {
        expect((err as AppError).code).toBe('NOT_ENOUGH_PARTICIPANTS');
      }
    });

    it('creates new round and round participants when >= 3 participants (201, created: true)', async () => {
      const guest2 = { ...guestParticipant, id: 'p-guest-2', nickname: 'Guest2' };
      const allMembers = [hostParticipant, guestParticipant, guest2];

      vi.mocked(prisma.participant.findUnique).mockResolvedValueOnce(hostParticipant);
      vi.mocked(prisma.round.findFirst).mockResolvedValueOnce(null);
      vi.mocked(prisma.participant.findMany).mockResolvedValue(allMembers);
      vi.mocked(prisma.round.aggregate).mockResolvedValueOnce({ _max: { roundNo: null } } as never);

      const createdRound = {
        id: 'round-1',
        roomId: 'room-1',
        roundNo: 1,
        phase: 'COLLECTING' as const,
        startedAt: new Date(),
        excludedPlaceIds: [],
        lastNoMatchFingerprint: null,
        includedLockedAt: null,
        previousRoundId: null,
      };
      vi.mocked(prisma.round.create).mockResolvedValueOnce(createdRound);
      vi.mocked(prisma.roundParticipant.createMany).mockResolvedValueOnce({ count: 3 });
      vi.mocked(prisma.roundParticipant.findMany).mockResolvedValue([
        {
          id: 'rp-1',
          roundId: 'round-1',
          participantId: 'p-host',
          excluded: false,
          joinedRoundAt: new Date(),
        },
        {
          id: 'rp-2',
          roundId: 'round-1',
          participantId: 'p-guest',
          excluded: false,
          joinedRoundAt: new Date(),
        },
        {
          id: 'rp-3',
          roundId: 'round-1',
          participantId: 'p-guest-2',
          excluded: false,
          joinedRoundAt: new Date(),
        },
      ]);
      vi.mocked(prisma.criteriaRecord.findMany).mockResolvedValue([]);

      const result = await startContextCollection(dummyRoom, hostParticipant);

      expect(result.created).toBe(true);
      expect(result.state.round?.roundNo).toBe(1);
      expect(result.state.round?.phase).toBe('COLLECTING');
      expect(contextEvents.started).toHaveBeenCalledWith('room-1', expect.any(Object));
    });
  });

  describe('cancelContextCollection (T06)', () => {
    it('checks CONTEXT_NOT_STARTED (step 4) before NOT_HOST (step 5)', async () => {
      vi.mocked(prisma.round.findFirst).mockResolvedValueOnce(null);

      // Caller is a guest, but because no round is active, CONTEXT_NOT_STARTED is thrown!
      try {
        await cancelContextCollection(dummyRoom, guestParticipant);
        expect.unreachable();
      } catch (err) {
        expect((err as AppError).code).toBe('CONTEXT_NOT_STARTED');
      }
    });

    it('rejects if caller is not Host when round is active (403 NOT_HOST)', async () => {
      vi.mocked(prisma.round.findFirst).mockResolvedValueOnce({
        id: 'round-1',
        roomId: 'room-1',
        roundNo: 1,
        phase: 'COLLECTING',
        startedAt: new Date(),
        excludedPlaceIds: [],
        lastNoMatchFingerprint: null,
        includedLockedAt: null,
        previousRoundId: null,
      });
      vi.mocked(prisma.participant.findUnique).mockResolvedValueOnce(guestParticipant);

      try {
        await cancelContextCollection(dummyRoom, guestParticipant);
        expect.unreachable();
      } catch (err) {
        expect((err as AppError).code).toBe('NOT_HOST');
      }
    });

    it('rejects if round is in locked phase (409 CRITERIA_LOCKED)', async () => {
      vi.mocked(prisma.round.findFirst).mockResolvedValueOnce({
        id: 'round-1',
        roomId: 'room-1',
        roundNo: 1,
        phase: 'GENERATING',
        startedAt: new Date(),
        excludedPlaceIds: [],
        lastNoMatchFingerprint: null,
        includedLockedAt: null,
        previousRoundId: null,
      });
      vi.mocked(prisma.participant.findUnique).mockResolvedValueOnce(hostParticipant);

      await expect(cancelContextCollection(dummyRoom, hostParticipant)).rejects.toThrowError(
        AppError,
      );
    });

    it('cancels round, deletes criteria and emits context:cancelled', async () => {
      vi.mocked(prisma.round.findFirst).mockResolvedValueOnce({
        id: 'round-1',
        roomId: 'room-1',
        roundNo: 1,
        phase: 'COLLECTING',
        startedAt: new Date(),
        excludedPlaceIds: [],
        lastNoMatchFingerprint: null,
        includedLockedAt: null,
        previousRoundId: null,
      });
      vi.mocked(prisma.participant.findUnique).mockResolvedValueOnce(hostParticipant);
      vi.mocked(prisma.round.update).mockResolvedValueOnce({} as never);
      vi.mocked(prisma.criteriaRecord.deleteMany).mockResolvedValueOnce({ count: 2 });

      await cancelContextCollection(dummyRoom, hostParticipant);

      expect(prisma.round.update).toHaveBeenCalledWith({
        where: { id: 'round-1' },
        data: { phase: 'CANCELLED' },
      });
      expect(prisma.criteriaRecord.deleteMany).toHaveBeenCalledWith({
        where: { roundId: 'round-1' },
      });
      expect(contextEvents.cancelled).toHaveBeenCalledWith('room-1', 1, 'round-1', 0);
    });
  });

  describe('getMyCriteria (T05)', () => {
    it('rejects if participant is not in current round (403 NOT_IN_CURRENT_ROUND)', async () => {
      vi.mocked(prisma.round.findFirst).mockResolvedValueOnce({
        id: 'round-1',
        roomId: 'room-1',
        roundNo: 1,
        phase: 'COLLECTING',
        startedAt: new Date(),
        excludedPlaceIds: [],
        lastNoMatchFingerprint: null,
        includedLockedAt: null,
        previousRoundId: null,
      });
      vi.mocked(prisma.roundParticipant.findUnique).mockResolvedValueOnce(null); // late joiner

      await expect(getMyCriteria(dummyRoom, guestParticipant)).rejects.toThrowError(AppError);
    });

    it('returns null if no criteria record saved yet', async () => {
      vi.mocked(prisma.round.findFirst).mockResolvedValueOnce({
        id: 'round-1',
        roomId: 'room-1',
        roundNo: 1,
        phase: 'COLLECTING',
        startedAt: new Date(),
        excludedPlaceIds: [],
        lastNoMatchFingerprint: null,
        includedLockedAt: null,
        previousRoundId: null,
      });
      vi.mocked(prisma.roundParticipant.findUnique).mockResolvedValueOnce({
        id: 'rp-1',
        roundId: 'round-1',
        participantId: 'p-guest',
        excluded: false,
        joinedRoundAt: new Date(),
      });
      vi.mocked(prisma.criteriaRecord.findUnique).mockResolvedValueOnce(null);

      const result = await getMyCriteria(dummyRoom, guestParticipant);
      expect(result.criteria).toBeNull();
    });

    it('returns MyCriteriaDto if criteria record exists', async () => {
      vi.mocked(prisma.round.findFirst).mockResolvedValueOnce({
        id: 'round-1',
        roomId: 'room-1',
        roundNo: 1,
        phase: 'COLLECTING',
        startedAt: new Date(),
        excludedPlaceIds: [],
        lastNoMatchFingerprint: null,
        includedLockedAt: null,
        previousRoundId: null,
      });
      vi.mocked(prisma.roundParticipant.findUnique).mockResolvedValueOnce({
        id: 'rp-1',
        roundId: 'round-1',
        participantId: 'p-guest',
        excluded: false,
        joinedRoundAt: new Date(),
      });
      vi.mocked(prisma.criteriaRecord.findUnique).mockResolvedValueOnce({
        id: 'c-1',
        roundId: 'round-1',
        participantId: 'p-guest',
        radiusKm: 5,
        budget: 'MODERATE',
        cuisines: ['VIETNAMESE'],
        dietary: [],
        allergies: [],
        status: 'SUBMITTED',
        version: 2,
        submittedAt: new Date('2026-10-20T08:10:00.000Z'),
        createdAt: new Date(),
        updatedAt: new Date('2026-10-20T08:10:00.000Z'),
      });

      const result = await getMyCriteria(dummyRoom, guestParticipant);
      expect(result.criteria?.status).toBe('SUBMITTED');
      expect(result.criteria?.radiusKm).toBe(5);
      expect(result.criteria?.version).toBe(2);
    });
  });

  describe('saveDraftCriteria and submitCriteria (T05)', () => {
    it('checks membership before body validation (late joiner gets NOT_IN_CURRENT_ROUND)', async () => {
      vi.mocked(prisma.round.findFirst).mockResolvedValue({
        id: 'round-1',
        roomId: 'room-1',
        roundNo: 1,
        phase: 'COLLECTING',
        startedAt: new Date(),
        excludedPlaceIds: [],
        lastNoMatchFingerprint: null,
        includedLockedAt: null,
        previousRoundId: null,
      });
      vi.mocked(prisma.roundParticipant.findUnique).mockResolvedValue(null); // not in round

      // Bad body with invalid fields
      try {
        await saveDraftCriteria(dummyRoom, guestParticipant, { invalidField: true });
        expect.unreachable();
      } catch (err) {
        expect((err as AppError).code).toBe('NOT_IN_CURRENT_ROUND');
      }
    });

    it('checks phase lock before body validation (locked round gets CRITERIA_LOCKED)', async () => {
      vi.mocked(prisma.round.findFirst).mockResolvedValue({
        id: 'round-1',
        roomId: 'room-1',
        roundNo: 1,
        phase: 'GENERATING',
        startedAt: new Date(),
        excludedPlaceIds: [],
        lastNoMatchFingerprint: null,
        includedLockedAt: null,
        previousRoundId: null,
      });
      vi.mocked(prisma.roundParticipant.findUnique).mockResolvedValue({
        id: 'rp-1',
        roundId: 'round-1',
        participantId: 'p-guest',
        excluded: false,
        joinedRoundAt: new Date(),
      });

      // Bad body with invalid fields
      try {
        await saveDraftCriteria(dummyRoom, guestParticipant, { invalidField: true });
        expect.unreachable();
      } catch (err) {
        expect((err as AppError).code).toBe('CRITERIA_LOCKED');
      }
    });

    it('rejects if room expired while form was open (410 ROOM_EXPIRED) (AC-07.1)', async () => {
      vi.mocked(prisma.room.findUnique).mockResolvedValueOnce({
        ...dummyRoom,
        expiresAt: new Date(Date.now() - 1000),
      } as never);

      try {
        await saveDraftCriteria(dummyRoom, guestParticipant, { radiusKm: 5 });
        expect.unreachable();
      } catch (err) {
        expect((err as AppError).code).toBe('ROOM_EXPIRED');
      }
    });

    it('saves draft and increments version', async () => {
      vi.mocked(prisma.round.findFirst).mockResolvedValue({
        id: 'round-1',
        roomId: 'room-1',
        roundNo: 1,
        phase: 'COLLECTING',
        startedAt: new Date(),
        excludedPlaceIds: [],
        lastNoMatchFingerprint: null,
        includedLockedAt: null,
        previousRoundId: null,
      });
      vi.mocked(prisma.roundParticipant.findUnique).mockResolvedValue({
        id: 'rp-1',
        roundId: 'round-1',
        participantId: 'p-guest',
        excluded: false,
        joinedRoundAt: new Date(),
      });
      vi.mocked(prisma.criteriaRecord.findUnique).mockResolvedValueOnce({
        id: 'c-1',
        roundId: 'round-1',
        participantId: 'p-guest',
        radiusKm: 3,
        budget: null,
        cuisines: [],
        dietary: [],
        allergies: [],
        status: 'DRAFT',
        version: 1,
        submittedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      vi.mocked(prisma.criteriaRecord.update).mockResolvedValueOnce({
        id: 'c-1',
        roundId: 'round-1',
        participantId: 'p-guest',
        radiusKm: 5,
        budget: null,
        cuisines: ['KOREAN'],
        dietary: [],
        allergies: [],
        status: 'DRAFT',
        version: 2,
        submittedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      vi.mocked(prisma.participant.findMany).mockResolvedValue([hostParticipant, guestParticipant]);
      vi.mocked(prisma.roundParticipant.findMany).mockResolvedValue([
        {
          id: 'rp-1',
          roundId: 'round-1',
          participantId: 'p-guest',
          excluded: false,
          joinedRoundAt: new Date(),
        },
      ]);
      vi.mocked(prisma.criteriaRecord.findMany).mockResolvedValue([]);

      const result = await saveDraftCriteria(dummyRoom, guestParticipant, {
        radiusKm: 5,
        budget: null,
        cuisines: ['KOREAN'],
        dietary: [],
        allergies: [],
      });

      expect(result.criteria.version).toBe(2);
      expect(result.criteria.status).toBe('DRAFT');
      expect(contextEvents.criteriaUpdated).toHaveBeenCalledWith('p-guest', expect.any(Object));
    });

    it('skips DB write and version bump when identical values are resubmitted in SUBMITTED state', async () => {
      vi.mocked(prisma.round.findFirst).mockResolvedValue({
        id: 'round-1',
        roomId: 'room-1',
        roundNo: 1,
        phase: 'NO_MATCH',
        startedAt: new Date(),
        excludedPlaceIds: [],
        lastNoMatchFingerprint: 'p-guest:1',
        includedLockedAt: new Date(),
        previousRoundId: null,
      });
      vi.mocked(prisma.roundParticipant.findUnique).mockResolvedValue({
        id: 'rp-1',
        roundId: 'round-1',
        participantId: 'p-guest',
        excluded: false,
        joinedRoundAt: new Date(),
      });
      const submittedRecord = {
        id: 'c-1',
        roundId: 'round-1',
        participantId: 'p-guest',
        radiusKm: 3,
        budget: 'MODERATE',
        cuisines: ['NO_PREFERENCE'],
        dietary: ['VEGETARIAN'],
        allergies: [],
        status: 'SUBMITTED' as const,
        version: 1,
        submittedAt: new Date(),
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      vi.mocked(prisma.criteriaRecord.findUnique).mockResolvedValueOnce(submittedRecord);

      const result = await submitCriteria(dummyRoom, guestParticipant, {
        radiusKm: 3,
        budget: 'MODERATE',
        cuisines: ['NO_PREFERENCE'],
        dietary: ['VEGETARIAN'],
        allergies: [],
      });

      expect(prisma.criteriaRecord.create).not.toHaveBeenCalled();
      expect(prisma.criteriaRecord.update).not.toHaveBeenCalled();
      expect(contextEvents.criteriaUpdated).not.toHaveBeenCalled();
      expect(contextEvents.statusChanged).not.toHaveBeenCalled();
      expect(result.criteria.version).toBe(1);
    });

    it('submits valid criteria and marks status SUBMITTED', async () => {
      vi.mocked(prisma.round.findFirst).mockResolvedValue({
        id: 'round-1',
        roomId: 'room-1',
        roundNo: 1,
        phase: 'COLLECTING',
        startedAt: new Date(),
        excludedPlaceIds: [],
        lastNoMatchFingerprint: null,
        includedLockedAt: null,
        previousRoundId: null,
      });
      vi.mocked(prisma.roundParticipant.findUnique).mockResolvedValue({
        id: 'rp-1',
        roundId: 'round-1',
        participantId: 'p-guest',
        excluded: false,
        joinedRoundAt: new Date(),
      });
      vi.mocked(prisma.criteriaRecord.findUnique).mockResolvedValueOnce(null);

      vi.mocked(prisma.criteriaRecord.create).mockResolvedValueOnce({
        id: 'c-1',
        roundId: 'round-1',
        participantId: 'p-guest',
        radiusKm: 3,
        budget: 'MODERATE',
        cuisines: ['NO_PREFERENCE'],
        dietary: ['VEGETARIAN'],
        allergies: [],
        status: 'SUBMITTED',
        version: 1,
        submittedAt: new Date(),
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      vi.mocked(prisma.participant.findMany).mockResolvedValue([hostParticipant, guestParticipant]);
      vi.mocked(prisma.roundParticipant.findMany).mockResolvedValue([
        {
          id: 'rp-1',
          roundId: 'round-1',
          participantId: 'p-guest',
          excluded: false,
          joinedRoundAt: new Date(),
        },
      ]);
      vi.mocked(prisma.criteriaRecord.findMany).mockResolvedValue([]);

      const result = await submitCriteria(dummyRoom, guestParticipant, {
        radiusKm: 3,
        budget: 'MODERATE',
        cuisines: ['NO_PREFERENCE'],
        dietary: ['VEGETARIAN'],
        allergies: [],
      });

      expect(result.criteria.status).toBe('SUBMITTED');
      expect(result.criteria.version).toBe(1);
      expect(contextEvents.criteriaUpdated).toHaveBeenCalledWith('p-guest', expect.any(Object));
      expect(contextEvents.statusChanged).toHaveBeenCalled();
    });
  });
});
