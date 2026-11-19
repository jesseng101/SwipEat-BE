// src/modules/context/context.lifecycle.test.ts
// E4-T09: Round lifecycle guards, latest round selection, and start after CANCELLED vs REMATCH_REQUIRED

import { describe, expect, it, vi, beforeEach } from 'vitest';

import { prisma } from '../../lib/prisma.js';
import {
  findActiveRound,
  findLatestRound,
  loadContextState,
  startContextCollection,
  cancelContextCollection,
} from './context.service.js';

describe('Context Lifecycle (E4-T09)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    // loadContextState also reads the Epic 4 supplement.
    vi.spyOn(prisma.rematchRequest, 'findFirst').mockResolvedValue(null);
    vi.spyOn(prisma.roundResult, 'findUnique').mockResolvedValue(null);
  });

  describe('findLatestRound vs findActiveRound', () => {
    it('latest round is not found by filtering out CANCELLED (does not resurrect older round)', async () => {
      // Round 2 was CANCELLED
      const round2 = { id: 'r-2', roundNo: 2, phase: 'CANCELLED', roomId: 'room-1' };

      vi.spyOn(prisma.round, 'findFirst').mockResolvedValue(round2 as never);

      const latest = await findLatestRound('room-1');
      expect(latest?.id).toBe('r-2');
      expect(latest?.phase).toBe('CANCELLED');

      const active = await findActiveRound('room-1');
      // When latest is CANCELLED, active is null (not resurrecting round 1!)
      expect(active).toBeNull();
    });

    it('context state is Lobby for latest CANCELLED; resolved/no-positive stays visible', async () => {
      const room = {
        id: 'room-1',
        roomCode: 'ABC123',
        status: 'ACTIVE',
        expiresAt: new Date(Date.now() + 60000),
        stateVersion: 5,
      };
      const caller = {
        id: 'user-1',
        roomId: 'room-1',
        nickname: 'Alice',
        role: 'HOST',
        joinedAt: new Date(),
        connectionStatus: 'CONNECTED',
      };

      // 1. Latest is CANCELLED -> Lobby
      const cancelledRound = {
        id: 'r-cancel',
        roundNo: 2,
        phase: 'CANCELLED',
        startedAt: new Date(),
        previousRoundId: 'r-prev',
        includedLockedAt: null,
      };

      const lobbyState = await loadContextState(
        room as never,
        caller as never,
        cancelledRound as never,
      );
      expect(lobbyState.round).toBeNull();
      expect(lobbyState.status).toBeNull();

      // 2. Latest is RESOLVED -> round stays visible
      const resolvedRound = {
        id: 'r-resolved',
        roundNo: 2,
        phase: 'RESOLVED',
        startedAt: new Date(),
        previousRoundId: null,
        includedLockedAt: new Date(),
      };

      vi.spyOn(prisma.participant, 'findMany').mockResolvedValue([caller as never]);
      vi.spyOn(prisma.roundParticipant, 'findMany').mockResolvedValue([
        { roundId: 'r-resolved', participantId: 'user-1', excluded: false } as never,
      ]);
      vi.spyOn(prisma.criteriaRecord, 'findMany').mockResolvedValue([]);
      vi.spyOn(prisma.masterDeck, 'findUnique').mockResolvedValue(null);

      const resolvedState = await loadContextState(
        room as never,
        caller as never,
        resolvedRound as never,
      );
      expect(resolvedState.round).not.toBeNull();
      expect(resolvedState.round?.phase).toBe('RESOLVED');
      expect(resolvedState.round?.roundId).toBe('r-resolved');
      expect(resolvedState.round?.roomStateVersion).toBe(5);
    });
  });

  describe('startContextCollection lifecycle guards', () => {
    it('normal Start after CANCELLED uses empty exclusions and creates new round', async () => {
      const room = {
        id: 'room-1',
        roomCode: 'ABC123',
        status: 'ACTIVE',
        expiresAt: new Date(Date.now() + 60000),
        stateVersion: 10,
      };
      const host = { id: 'host-1', role: 'HOST', roomId: 'room-1' };
      const cancelledRound = {
        id: 'r-cancel',
        roundNo: 1,
        phase: 'CANCELLED',
        roomId: 'room-1',
      };

      const participants = [
        {
          id: 'host-1',
          roomId: 'room-1',
          nickname: 'H',
          role: 'HOST',
          joinedAt: new Date(),
          connectionStatus: 'CONNECTED',
        },
        {
          id: 'g1',
          roomId: 'room-1',
          nickname: 'G1',
          role: 'GUEST',
          joinedAt: new Date(),
          connectionStatus: 'CONNECTED',
        },
        {
          id: 'g2',
          roomId: 'room-1',
          nickname: 'G2',
          role: 'GUEST',
          joinedAt: new Date(),
          connectionStatus: 'CONNECTED',
        },
      ];

      const createRoundSpy = vi
        .fn()
        .mockImplementation((args: { data: { excludedPlaceIds: string[] } }) => ({
          id: 'r-2',
          roundNo: 2,
          phase: 'COLLECTING',
          excludedPlaceIds: args.data.excludedPlaceIds,
          startedAt: new Date(),
          previousRoundId: null,
          includedLockedAt: null,
        }));

      vi.spyOn(prisma, '$transaction').mockImplementation(async (cb) => {
        const tx = {
          $queryRaw: vi.fn().mockResolvedValue([]),
          room: { findUnique: vi.fn().mockResolvedValue(room) },
          participant: {
            findUnique: vi.fn().mockResolvedValue(host),
            findMany: vi.fn().mockResolvedValue(participants),
          },
          round: {
            findFirst: vi.fn().mockResolvedValue(cancelledRound),
            create: createRoundSpy,
          },
          roundParticipant: {
            createMany: vi.fn().mockResolvedValue({ count: 3 }),
            findMany: vi.fn().mockResolvedValue([]),
          },
          criteriaRecord: {
            findMany: vi.fn().mockResolvedValue([]),
          },
          masterDeck: {
            findUnique: vi.fn().mockResolvedValue(null),
          },
        };
        return (cb as (tx: unknown) => Promise<unknown>)(tx);
      });

      vi.spyOn(prisma.participant, 'findMany').mockResolvedValue(participants as never);
      vi.spyOn(prisma.roundParticipant, 'findMany').mockResolvedValue([]);
      vi.spyOn(prisma.criteriaRecord, 'findMany').mockResolvedValue([]);
      vi.spyOn(prisma.masterDeck, 'findUnique').mockResolvedValue(null);

      const res = await startContextCollection(room as never, host as never);
      expect(res.created).toBe(true);
      expect(createRoundSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            roundNo: 2,
            phase: 'COLLECTING',
            excludedPlaceIds: [], // empty exclusions!
          }),
        }),
      );
    });

    it('plain Start after RESOLVED or NO_POSITIVE rejects with 409 REMATCH_REQUIRED', async () => {
      for (const terminalPhase of ['RESOLVED', 'NO_POSITIVE']) {
        const room = {
          id: 'room-1',
          roomCode: 'ABC123',
          status: 'ACTIVE',
          expiresAt: new Date(Date.now() + 60000),
        };
        const host = { id: 'host-1', role: 'HOST', roomId: 'room-1' };
        const finishedRound = {
          id: 'r-finished',
          roundNo: 1,
          phase: terminalPhase,
          roomId: 'room-1',
        };

        vi.spyOn(prisma, '$transaction').mockImplementation(async (cb) => {
          const tx = {
            $queryRaw: vi.fn().mockResolvedValue([]),
            room: { findUnique: vi.fn().mockResolvedValue(room) },
            participant: { findUnique: vi.fn().mockResolvedValue(host) },
            round: { findFirst: vi.fn().mockResolvedValue(finishedRound) },
          };
          return (cb as (tx: unknown) => Promise<unknown>)(tx);
        });

        await expect(startContextCollection(room as never, host as never)).rejects.toMatchObject({
          code: 'REMATCH_REQUIRED',
          httpStatus: 409,
        });
      }
    });

    it('plain Start while round is in active voting, finalizing, or tie blocks with 409 DECK_ALREADY_FINALIZED', async () => {
      for (const blockingPhase of ['DECK_READY', 'VOTING', 'FINALIZING', 'TIE_ROULETTE']) {
        const room = {
          id: 'room-1',
          roomCode: 'ABC123',
          status: 'ACTIVE',
          expiresAt: new Date(Date.now() + 60000),
        };
        const host = { id: 'host-1', role: 'HOST', roomId: 'room-1' };
        const activeRound = {
          id: 'r-active',
          roundNo: 1,
          phase: blockingPhase,
          roomId: 'room-1',
        };

        vi.spyOn(prisma, '$transaction').mockImplementation(async (cb) => {
          const tx = {
            $queryRaw: vi.fn().mockResolvedValue([]),
            room: { findUnique: vi.fn().mockResolvedValue(room) },
            participant: { findUnique: vi.fn().mockResolvedValue(host) },
            round: { findFirst: vi.fn().mockResolvedValue(activeRound) },
          };
          return (cb as (tx: unknown) => Promise<unknown>)(tx);
        });

        await expect(startContextCollection(room as never, host as never)).rejects.toMatchObject({
          code: 'DECK_ALREADY_FINALIZED',
          httpStatus: 409,
        });
      }
    });
  });

  describe('cancelContextCollection lifecycle guards', () => {
    it('Epic 2 Cancel is limited to COLLECTING and NO_MATCH; rejects VOTING with 409 INVALID_PHASE', async () => {
      const room = {
        id: 'room-1',
        roomCode: 'ABC123',
        status: 'ACTIVE',
        expiresAt: new Date(Date.now() + 60000),
      };
      const host = { id: 'host-1', role: 'HOST', roomId: 'room-1' };
      // Round is in VOTING: canceling must go through Abandon Voting (E4-T25), not Epic 2 Cancel!
      const votingRound = {
        id: 'r-voting',
        roundNo: 1,
        phase: 'VOTING',
        roomId: 'room-1',
      };

      vi.spyOn(prisma, '$transaction').mockImplementation(async (cb) => {
        const tx = {
          $queryRaw: vi.fn().mockResolvedValue([]),
          room: { findUnique: vi.fn().mockResolvedValue(room) },
          participant: { findUnique: vi.fn().mockResolvedValue(host) },
          round: { findFirst: vi.fn().mockResolvedValue(votingRound) },
        };
        return (cb as (tx: unknown) => Promise<unknown>)(tx);
      });

      await expect(cancelContextCollection(room as never, host as never)).rejects.toMatchObject({
        code: 'INVALID_PHASE',
        httpStatus: 409,
        extra: { round: { phase: 'VOTING', roundId: 'r-voting' } },
      });
    });

    it('rejects Cancel when round is already CANCELLED or RESOLVED with 409 CONTEXT_NOT_STARTED', async () => {
      for (const terminalPhase of ['CANCELLED', 'RESOLVED', 'NO_POSITIVE']) {
        const room = {
          id: 'room-1',
          roomCode: 'ABC123',
          status: 'ACTIVE',
          expiresAt: new Date(Date.now() + 60000),
        };
        const host = { id: 'host-1', role: 'HOST', roomId: 'room-1' };
        const round = {
          id: 'r-term',
          roundNo: 1,
          phase: terminalPhase,
          roomId: 'room-1',
        };

        vi.spyOn(prisma, '$transaction').mockImplementation(async (cb) => {
          const tx = {
            $queryRaw: vi.fn().mockResolvedValue([]),
            room: { findUnique: vi.fn().mockResolvedValue(room) },
            participant: { findUnique: vi.fn().mockResolvedValue(host) },
            round: { findFirst: vi.fn().mockResolvedValue(round) },
          };
          return (cb as (tx: unknown) => Promise<unknown>)(tx);
        });

        await expect(cancelContextCollection(room as never, host as never)).rejects.toMatchObject({
          code: 'CONTEXT_NOT_STARTED',
          httpStatus: 409,
        });
      }
    });
  });
});
