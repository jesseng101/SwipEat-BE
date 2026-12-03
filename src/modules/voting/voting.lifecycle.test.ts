// src/modules/voting/voting.lifecycle.test.ts
// E4-T23: Lifecycle tests for voting phase transitions, submit guards, and post-round GETs

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { prisma } from '../../lib/prisma.js';
import { submitBallot } from './ballot.submit.js';
import { authenticateVotingParticipant } from './voting.service.js';
import type { VotingContext } from './voting.types.js';

describe('Voting Lifecycle (E4-T23)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  describe('authenticateVotingParticipant phase gating', () => {
    it('accepts VOTING phase for voting endpoints', async () => {
      const fakeRoom = {
        id: 'r1',
        roomCode: 'ABC123',
        status: 'ACTIVE',
        expiresAt: new Date(Date.now() + 60000),
      };
      const fakeParticipant = { id: 'p1', sessionTokenHash: 'hash', room: fakeRoom };
      const fakeRound = { id: 'rnd1', roomId: 'r1', phase: 'VOTING' };
      const fakeMember = { roundId: 'rnd1', participantId: 'p1', excluded: false };

      vi.spyOn(prisma.participant, 'findUnique').mockResolvedValue(fakeParticipant as never);
      vi.spyOn(prisma.round, 'findFirst').mockResolvedValue(fakeRound as never);
      vi.spyOn(prisma.roundParticipant, 'findUnique').mockResolvedValue(fakeMember as never);

      const ctx = await authenticateVotingParticipant('ABC123', 'tok');
      expect(ctx.round.phase).toBe('VOTING');
    });

    it('accepts FINALIZING, TIE_ROULETTE, RESOLVED, and NO_POSITIVE phases for post-voting reads', async () => {
      const phases = ['FINALIZING', 'TIE_ROULETTE', 'RESOLVED', 'NO_POSITIVE'];
      for (const phase of phases) {
        const fakeRoom = {
          id: 'r1',
          roomCode: 'ABC123',
          status: 'ACTIVE',
          expiresAt: new Date(Date.now() + 60000),
        };
        const fakeParticipant = { id: 'p1', sessionTokenHash: 'hash', room: fakeRoom };
        const fakeRound = { id: 'rnd1', roomId: 'r1', phase };
        const fakeMember = { roundId: 'rnd1', participantId: 'p1', excluded: false };

        vi.spyOn(prisma.participant, 'findUnique').mockResolvedValue(fakeParticipant as never);
        vi.spyOn(prisma.round, 'findFirst').mockResolvedValue(fakeRound as never);
        vi.spyOn(prisma.roundParticipant, 'findUnique').mockResolvedValue(fakeMember as never);

        const ctx = await authenticateVotingParticipant('ABC123', 'tok');
        expect(ctx.round.phase).toBe(phase);
      }
    });

    it('rejects pre-voting phases (COLLECTING, GENERATING, NO_MATCH) with 409 ROUND_NOT_READY', async () => {
      const prePhases = ['COLLECTING', 'GENERATING', 'NO_MATCH'];
      for (const phase of prePhases) {
        const fakeRoom = {
          id: 'r1',
          roomCode: 'ABC123',
          status: 'ACTIVE',
          expiresAt: new Date(Date.now() + 60000),
        };
        const fakeParticipant = { id: 'p1', sessionTokenHash: 'hash', room: fakeRoom };
        const fakeRound = { id: 'rnd1', roomId: 'r1', phase };

        vi.spyOn(prisma.participant, 'findUnique').mockResolvedValue(fakeParticipant as never);
        vi.spyOn(prisma.round, 'findFirst').mockResolvedValue(fakeRound as never);

        await expect(authenticateVotingParticipant('ABC123', 'tok')).rejects.toMatchObject({
          code: 'ROUND_NOT_READY',
          httpStatus: 409,
        });
      }
    });
  });

  describe('Submit Ballot guards (E4-T23)', () => {
    it('accepts new ballot when phase is VOTING', async () => {
      const places = [
        { placeId: 'pl-1', rank: 1, name: 'P1' },
        { placeId: 'pl-2', rank: 2, name: 'P2' },
      ];
      const fakeDeck = { id: 'd1', roundId: 'rnd1', version: 1, size: 2, places };
      const fakeRoom = {
        id: 'r1',
        roomCode: 'ABC123',
        status: 'ACTIVE',
        expiresAt: new Date(Date.now() + 60000),
        stateVersion: 5,
      };
      const fakeRound = { id: 'rnd1', roomId: 'r1', phase: 'VOTING', deck: fakeDeck };
      const fakeParticipant = { id: 'p1', sessionTokenHash: 'hash', room: fakeRoom };

      const ctx: VotingContext = {
        room: fakeRoom as never,
        round: fakeRound as never,
        participant: fakeParticipant as never,
        roundParticipant: { roundId: 'rnd1', participantId: 'p1', excluded: false } as never,
      };

      vi.spyOn(prisma.masterDeck, 'findUnique').mockResolvedValue(fakeDeck as never);
      vi.spyOn(prisma.ballot, 'findUnique').mockResolvedValue(null);

      const fakeCreatedBallot = {
        id: 'ballot-1',
        roundId: 'rnd1',
        deckId: 'd1',
        deckVersion: 1,
        participantId: 'p1',
        superLikePlaceId: null,
        normalizedHash: 'h',
        acceptedAt: new Date(),
        choices: [
          { placeId: 'pl-1', decision: 'LIKE' },
          { placeId: 'pl-2', decision: 'PASS' },
        ],
      };

      vi.spyOn(prisma, '$transaction').mockImplementation(async (cb) => {
        const tx = {
          $queryRaw: vi.fn().mockResolvedValue([]),
          room: { findUnique: vi.fn().mockResolvedValue(fakeRoom) },
          round: { findUnique: vi.fn().mockResolvedValue(fakeRound) },
          participant: { findUnique: vi.fn().mockResolvedValue(fakeParticipant) },
          // p2 is still pending, so this submit must not auto-finalize (E4-T06).
          roundParticipant: {
            findUnique: vi.fn().mockResolvedValue({ excluded: false }),
            findMany: vi.fn().mockResolvedValue([{ participantId: 'p1' }, { participantId: 'p2' }]),
          },
          ballot: {
            create: vi.fn().mockResolvedValue(fakeCreatedBallot),
            findMany: vi.fn().mockResolvedValue([{ participantId: 'p1' }]),
          },
          ballotChoice: { createMany: vi.fn().mockResolvedValue({ count: 2 }) },
        };
        return (cb as (tx: unknown) => Promise<unknown>)(tx);
      });

      const res = await submitBallot(ctx, {
        roundId: 'rnd1',
        deckId: 'd1',
        deckVersion: 1,
        choices: [
          { placeId: 'pl-1', decision: 'LIKE' },
          { placeId: 'pl-2', decision: 'PASS' },
        ],
        superLikePlaceId: null,
        submissionIdentity: null,
      });

      expect(res.httpStatus).toBe(201);
      expect(res.body.outcome).toBe('ACCEPTED');
    });

    it('rejects late new ballot when round is no longer VOTING with 409 ROUND_NOT_VOTING and round snapshot', async () => {
      const places = [{ placeId: 'pl-1', rank: 1, name: 'P1' }];
      const fakeDeck = { id: 'd1', roundId: 'rnd1', version: 1, size: 1, places };
      const fakeRoom = {
        id: 'r1',
        roomCode: 'ABC123',
        status: 'ACTIVE',
        expiresAt: new Date(Date.now() + 60000),
        stateVersion: 12,
      };
      // Round phase transitioned to RESOLVED (cutoff passed)
      const fakeRound = { id: 'rnd1', roomId: 'r1', phase: 'RESOLVED', deck: fakeDeck };
      const fakeParticipant = { id: 'p1', sessionTokenHash: 'hash', room: fakeRoom };

      const ctx: VotingContext = {
        room: fakeRoom as never,
        round: fakeRound as never,
        participant: fakeParticipant as never,
        roundParticipant: { roundId: 'rnd1', participantId: 'p1', excluded: false } as never,
      };

      vi.spyOn(prisma.masterDeck, 'findUnique').mockResolvedValue(fakeDeck as never);
      // No existing ballot (new voter)
      vi.spyOn(prisma.ballot, 'findUnique').mockResolvedValue(null);

      vi.spyOn(prisma, '$transaction').mockImplementation(async (cb) => {
        const tx = {
          $queryRaw: vi.fn().mockResolvedValue([]),
          room: { findUnique: vi.fn().mockResolvedValue(fakeRoom) },
          round: { findUnique: vi.fn().mockResolvedValue(fakeRound) },
          participant: { findUnique: vi.fn().mockResolvedValue(fakeParticipant) },
          roundParticipant: { findUnique: vi.fn().mockResolvedValue({ excluded: false }) },
        };
        return (cb as (tx: unknown) => Promise<unknown>)(tx);
      });

      await expect(
        submitBallot(ctx, {
          roundId: 'rnd1',
          deckId: 'd1',
          deckVersion: 1,
          choices: [{ placeId: 'pl-1', decision: 'LIKE' }],
          superLikePlaceId: null,
          submissionIdentity: null,
        }),
      ).rejects.toMatchObject({
        code: 'ROUND_NOT_VOTING',
        httpStatus: 409,
        extra: {
          round: {
            roundId: 'rnd1',
            phase: 'RESOLVED',
            roomStateVersion: 12,
          },
        },
      });
    });

    it('rejects late new ballot when round is CANCELLED with 409 ROUND_NOT_VOTING and round snapshot', async () => {
      const places = [{ placeId: 'pl-1', rank: 1, name: 'P1' }];
      const fakeDeck = { id: 'd1', roundId: 'rnd1', version: 1, size: 1, places };
      const fakeRoom = {
        id: 'r1',
        roomCode: 'ABC123',
        status: 'ACTIVE',
        expiresAt: new Date(Date.now() + 60000),
        stateVersion: 13,
      };
      const fakeRound = { id: 'rnd1', roomId: 'r1', phase: 'CANCELLED', deck: fakeDeck };
      const fakeParticipant = { id: 'p1', sessionTokenHash: 'hash', room: fakeRoom };

      const ctx: VotingContext = {
        room: fakeRoom as never,
        round: fakeRound as never,
        participant: fakeParticipant as never,
        roundParticipant: { roundId: 'rnd1', participantId: 'p1', excluded: false } as never,
      };

      vi.spyOn(prisma.masterDeck, 'findUnique').mockResolvedValue(fakeDeck as never);
      vi.spyOn(prisma.ballot, 'findUnique').mockResolvedValue(null);

      await expect(
        submitBallot(ctx, {
          roundId: 'rnd1',
          deckId: 'd1',
          deckVersion: 1,
          choices: [{ placeId: 'pl-1', decision: 'LIKE' }],
          superLikePlaceId: null,
          submissionIdentity: null,
        }),
      ).rejects.toMatchObject({
        code: 'ROUND_NOT_VOTING',
        httpStatus: 409,
        extra: {
          round: {
            roundId: 'rnd1',
            phase: 'CANCELLED',
            roomStateVersion: 13,
          },
        },
      });
    });

    it('preserves legitimate already-accepted equivalent retry behavior even when round has moved past VOTING', async () => {
      const places = [{ placeId: 'pl-1', rank: 1, name: 'P1' }];
      const fakeDeck = { id: 'd1', roundId: 'rnd1', version: 1, size: 1, places };
      const fakeRoom = {
        id: 'r1',
        roomCode: 'ABC123',
        status: 'ACTIVE',
        expiresAt: new Date(Date.now() + 60000),
        stateVersion: 15,
      };
      // Round is RESOLVED!
      const fakeRound = { id: 'rnd1', roomId: 'r1', phase: 'RESOLVED', deck: fakeDeck };
      const fakeParticipant = { id: 'p1', sessionTokenHash: 'hash', room: fakeRoom };

      const ctx: VotingContext = {
        room: fakeRoom as never,
        round: fakeRound as never,
        participant: fakeParticipant as never,
        roundParticipant: { roundId: 'rnd1', participantId: 'p1', excluded: false } as never,
      };

      vi.spyOn(prisma.masterDeck, 'findUnique').mockResolvedValue(fakeDeck as never);

      // Existing accepted ballot with same choices
      const { normalizeBallotHash } = await import('../ballot/ballot.hash.js');
      const hash = normalizeBallotHash({
        deckId: 'd1',
        deckVersion: 1,
        superLikePlaceId: null,
        choices: [{ placeId: 'pl-1', decision: 'LIKE' }],
      });

      const existingBallot = {
        id: 'ballot-accepted-earlier',
        roundId: 'rnd1',
        deckId: 'd1',
        deckVersion: 1,
        participantId: 'p1',
        superLikePlaceId: null,
        normalizedHash: hash,
        acceptedAt: new Date('2026-11-17T11:59:00Z'),
        choices: [{ placeId: 'pl-1', decision: 'LIKE' }],
      };

      vi.spyOn(prisma.ballot, 'findUnique').mockResolvedValue(existingBallot as never);

      const res = await submitBallot(ctx, {
        roundId: 'rnd1',
        deckId: 'd1',
        deckVersion: 1,
        choices: [{ placeId: 'pl-1', decision: 'LIKE' }],
        superLikePlaceId: null,
        submissionIdentity: null,
      });

      // Equivalent retry returns 200 ALREADY_ACCEPTED
      expect(res.httpStatus).toBe(200);
      expect(res.body.outcome).toBe('ALREADY_ACCEPTED');
      expect(res.body.ballot.ballotId).toBe('ballot-accepted-earlier');
    });

    it('preserves equivalent already-accepted ballot retry after round phase becomes CANCELLED', async () => {
      const places = [{ placeId: 'pl-1', rank: 1, name: 'P1' }];
      const fakeDeck = { id: 'd1', roundId: 'rnd1', version: 1, size: 1, places };
      const fakeRoom = {
        id: 'r1',
        roomCode: 'ABC123',
        status: 'ACTIVE',
        expiresAt: new Date(Date.now() + 60000),
        stateVersion: 16,
      };
      const fakeRound = { id: 'rnd1', roomId: 'r1', phase: 'CANCELLED', deck: fakeDeck };
      const fakeParticipant = { id: 'p1', sessionTokenHash: 'hash', room: fakeRoom };

      const ctx: VotingContext = {
        room: fakeRoom as never,
        round: fakeRound as never,
        participant: fakeParticipant as never,
        roundParticipant: { roundId: 'rnd1', participantId: 'p1', excluded: false } as never,
      };

      vi.spyOn(prisma.masterDeck, 'findUnique').mockResolvedValue(fakeDeck as never);

      const { normalizeBallotHash } = await import('../ballot/ballot.hash.js');
      const hash = normalizeBallotHash({
        deckId: 'd1',
        deckVersion: 1,
        superLikePlaceId: null,
        choices: [{ placeId: 'pl-1', decision: 'LIKE' }],
      });

      const existingBallot = {
        id: 'ballot-accepted-before-cancel',
        roundId: 'rnd1',
        deckId: 'd1',
        deckVersion: 1,
        participantId: 'p1',
        superLikePlaceId: null,
        normalizedHash: hash,
        acceptedAt: new Date('2026-11-17T11:59:00Z'),
        choices: [{ placeId: 'pl-1', decision: 'LIKE' }],
      };

      vi.spyOn(prisma.ballot, 'findUnique').mockResolvedValue(existingBallot as never);

      const res = await submitBallot(ctx, {
        roundId: 'rnd1',
        deckId: 'd1',
        deckVersion: 1,
        choices: [{ placeId: 'pl-1', decision: 'LIKE' }],
        superLikePlaceId: null,
        submissionIdentity: null,
      });

      expect(res.httpStatus).toBe(200);
      expect(res.body.outcome).toBe('ALREADY_ACCEPTED');
      expect(res.body.ballot.ballotId).toBe('ballot-accepted-before-cancel');
    });
  });
});
