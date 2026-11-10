import { Prisma } from '@prisma/client';
import { afterAll, describe, expect, it } from 'vitest';

import { prisma } from '../src/lib/prisma.js';
import {
  countSubmittedByRound,
  createAcceptedBallot,
  findAcceptedBallot,
} from '../src/modules/ballot/ballot.repository.js';
import { cleanupEpic3Rooms, createTrackedLockedDeck } from './helpers/epic3.js';

afterAll(async () => {
  await cleanupEpic3Rooms();
});

describe('E3-T02: Ballot and BallotChoice Prisma Data Model & Migration', () => {
  describe('Definition of Done: unique constraint verified by inserting two ballots', () => {
    it('rejects inserting two ballots for the same round and participant with P2002', async () => {
      const fixture = await createTrackedLockedDeck({ cardCount: 12 });
      const { round, host, deck } = fixture;

      // First ballot insertion succeeds
      const firstBallot = await createAcceptedBallot({
        roundId: round.id,
        participantId: host.id,
        deckId: deck.id,
        deckVersion: 1,
        superLikePlaceId: deck.places[0]!.placeId,
        normalizedHash: 'hash-first-submission-001',
        submissionIdentity: 'client-fingerprint-1',
        choices: [
          { placeId: deck.places[0]!.placeId, decision: 'LIKE' },
          { placeId: deck.places[1]!.placeId, decision: 'PASS' },
        ],
      });

      expect(firstBallot.id).toBeDefined();
      expect(firstBallot.roundId).toBe(round.id);
      expect(firstBallot.participantId).toBe(host.id);
      expect(firstBallot.choices).toHaveLength(2);

      // Second ballot insertion for the same (roundId, participantId) MUST fail
      await expect(
        createAcceptedBallot({
          roundId: round.id,
          participantId: host.id,
          deckId: deck.id,
          deckVersion: 1,
          normalizedHash: 'hash-second-submission-002',
          choices: [{ placeId: deck.places[0]!.placeId, decision: 'PASS' }],
        }),
      ).rejects.toThrowError(Prisma.PrismaClientKnownRequestError);

      try {
        await createAcceptedBallot({
          roundId: round.id,
          participantId: host.id,
          deckId: deck.id,
          deckVersion: 1,
          normalizedHash: 'hash-second-submission-002',
          choices: [{ placeId: deck.places[0]!.placeId, decision: 'PASS' }],
        });
        expect.unreachable('Should have thrown unique constraint violation');
      } catch (err) {
        expect(err).toBeInstanceOf(Prisma.PrismaClientKnownRequestError);
        const prismaErr = err as Prisma.PrismaClientKnownRequestError;
        expect(prismaErr.code).toBe('P2002');
      }
    });

    it('rejects duplicate choices for the same placeId within one ballot with P2002', async () => {
      const fixture = await createTrackedLockedDeck({ cardCount: 12 });
      const { round, guests, deck } = fixture;
      const guest = guests[0]!;

      await expect(
        prisma.ballot.create({
          data: {
            roundId: round.id,
            participantId: guest.id,
            deckId: deck.id,
            normalizedHash: 'hash-dup-choice-test',
            choices: {
              create: [
                { deckId: deck.id, placeId: deck.places[0]!.placeId, decision: 'LIKE' },
                { deckId: deck.id, placeId: deck.places[0]!.placeId, decision: 'PASS' }, // Duplicate placeId in same ballot
              ],
            },
          },
        }),
      ).rejects.toThrowError(Prisma.PrismaClientKnownRequestError);

      try {
        await prisma.ballot.create({
          data: {
            roundId: round.id,
            participantId: guest.id,
            deckId: deck.id,
            normalizedHash: 'hash-dup-choice-test',
            choices: {
              create: [
                { deckId: deck.id, placeId: deck.places[0]!.placeId, decision: 'LIKE' },
                { deckId: deck.id, placeId: deck.places[0]!.placeId, decision: 'PASS' },
              ],
            },
          },
        });
        expect.unreachable('Should have thrown unique constraint violation');
      } catch (err) {
        expect(err).toBeInstanceOf(Prisma.PrismaClientKnownRequestError);
        const prismaErr = err as Prisma.PrismaClientKnownRequestError;
        expect(prismaErr.code).toBe('P2002');
      }
    });

    it('enforces composite foreign key from ballot_choices to deck_places(deck_id, place_id)', async () => {
      const fixture = await createTrackedLockedDeck({ cardCount: 12 });
      const { round, guests, deck } = fixture;
      const guest = guests[0]!;

      // placeId that is NOT in the locked deck
      await expect(
        prisma.ballot.create({
          data: {
            roundId: round.id,
            participantId: guest.id,
            deckId: deck.id,
            normalizedHash: 'hash-invalid-choice-place',
            choices: {
              create: [{ deckId: deck.id, placeId: 'non-existent-place-id', decision: 'LIKE' }],
            },
          },
        }),
      ).rejects.toThrowError(Prisma.PrismaClientKnownRequestError);
    });

    it('enforces composite foreign key from ballot.super_like_place_id to deck_places(deck_id, place_id)', async () => {
      const fixture = await createTrackedLockedDeck({ cardCount: 12 });
      const { round, guests, deck } = fixture;
      const guest = guests[0]!;

      // superLikePlaceId that is NOT in the locked deck
      await expect(
        prisma.ballot.create({
          data: {
            roundId: round.id,
            participantId: guest.id,
            deckId: deck.id,
            superLikePlaceId: 'non-existent-superlike-place-id',
            normalizedHash: 'hash-invalid-superlike-place',
            choices: {
              create: [{ deckId: deck.id, placeId: deck.places[0]!.placeId, decision: 'LIKE' }],
            },
          },
        }),
      ).rejects.toThrowError(Prisma.PrismaClientKnownRequestError);
    });
  });

  describe('Referential action and Cascade delete behaviour', () => {
    it('deleting a room cascade-deletes its round, deck, ballot and ballot choices', async () => {
      const fixture = await createTrackedLockedDeck({ cardCount: 12 });
      const { room, round, host, deck } = fixture;

      const ballot = await createAcceptedBallot({
        roundId: round.id,
        participantId: host.id,
        deckId: deck.id,
        normalizedHash: 'cascade-room-test-hash',
        choices: [
          { placeId: deck.places[0]!.placeId, decision: 'LIKE' },
          { placeId: deck.places[1]!.placeId, decision: 'PASS' },
        ],
      });

      // Confirm ballot and choices exist
      expect(await prisma.ballot.findUnique({ where: { id: ballot.id } })).not.toBeNull();
      expect(await prisma.ballotChoice.count({ where: { ballotId: ballot.id } })).toBe(2);

      // Delete the room
      await prisma.room.delete({ where: { id: room.id } });

      // Ballot and choices must be gone (CASCADE)
      expect(await prisma.ballot.findUnique({ where: { id: ballot.id } })).toBeNull();
      expect(await prisma.ballotChoice.count({ where: { ballotId: ballot.id } })).toBe(0);
      expect(await prisma.masterDeck.findUnique({ where: { id: deck.id } })).toBeNull();
    });

    it('deleting a participant sets ballot.participantId to null without deleting ballot or choices (BR-37)', async () => {
      const fixture = await createTrackedLockedDeck({ cardCount: 12 });
      const { round, host, deck } = fixture;

      const ballot = await createAcceptedBallot({
        roundId: round.id,
        participantId: host.id,
        deckId: deck.id,
        normalizedHash: 'setnull-part-test-hash',
        choices: [{ placeId: deck.places[0]!.placeId, decision: 'LIKE' }],
      });

      // Delete the participant
      await prisma.participant.delete({ where: { id: host.id } });

      // Ballot and choices are preserved; participantId is set to null (SetNull referential action)
      const updatedBallot = await prisma.ballot.findUnique({ where: { id: ballot.id } });
      expect(updatedBallot).not.toBeNull();
      expect(updatedBallot?.participantId).toBeNull();
      expect(await prisma.ballotChoice.count({ where: { ballotId: ballot.id } })).toBe(1);
    });
  });

  describe('Repository helpers', () => {
    it('findAcceptedBallot returns null before submission, and ballot with choices after submission', async () => {
      const fixture = await createTrackedLockedDeck({ cardCount: 12 });
      const { round, host, deck } = fixture;

      // Before submission -> null
      expect(await findAcceptedBallot(round.id, host.id)).toBeNull();

      // Submit ballot
      await createAcceptedBallot({
        roundId: round.id,
        participantId: host.id,
        deckId: deck.id,
        superLikePlaceId: deck.places[0]!.placeId,
        normalizedHash: 'repo-helper-test-hash',
        choices: [
          { placeId: deck.places[0]!.placeId, decision: 'LIKE' },
          { placeId: deck.places[1]!.placeId, decision: 'PASS' },
        ],
      });

      // After submission -> ballot with choices
      const found = await findAcceptedBallot(round.id, host.id);
      expect(found).not.toBeNull();
      expect(found?.roundId).toBe(round.id);
      expect(found?.participantId).toBe(host.id);
      expect(found?.superLikePlaceId).toBe(deck.places[0]!.placeId);
      expect(found?.choices).toHaveLength(2);
      expect(found?.choices[0]!.placeId).toBe(deck.places[0]!.placeId);
      expect(found?.choices[0]!.decision).toBe('LIKE');
      expect(found?.choices[1]!.decision).toBe('PASS');
    });

    it('countSubmittedByRound correctly counts submitted ballots for the round', async () => {
      const fixture = await createTrackedLockedDeck({ cardCount: 12, participantCount: 3 });
      const { round, host, guests, deck } = fixture;

      // Initially 0
      expect(await countSubmittedByRound(round.id)).toBe(0);

      // Host submits
      await createAcceptedBallot({
        roundId: round.id,
        participantId: host.id,
        deckId: deck.id,
        normalizedHash: 'count-test-hash-1',
        choices: [{ placeId: deck.places[0]!.placeId, decision: 'LIKE' }],
      });
      expect(await countSubmittedByRound(round.id)).toBe(1);

      // Guest 0 submits
      await createAcceptedBallot({
        roundId: round.id,
        participantId: guests[0]!.id,
        deckId: deck.id,
        normalizedHash: 'count-test-hash-2',
        choices: [{ placeId: deck.places[0]!.placeId, decision: 'PASS' }],
      });
      expect(await countSubmittedByRound(round.id)).toBe(2);

      // Guest 1 submits
      await createAcceptedBallot({
        roundId: round.id,
        participantId: guests[1]!.id,
        deckId: deck.id,
        normalizedHash: 'count-test-hash-3',
        choices: [{ placeId: deck.places[0]!.placeId, decision: 'LIKE' }],
      });
      expect(await countSubmittedByRound(round.id)).toBe(3);
    });
  });

  describe('Seed/fixtures: rooms with 1, 12, and 20-card locked decks', () => {
    it('creates a room with a 1-card locked deck', async () => {
      const fixture = await createTrackedLockedDeck({ cardCount: 1 });
      expect(fixture.room.status).toBe('ACTIVE');
      expect(fixture.round.phase).toBe('DECK_READY');
      expect(fixture.round.includedLockedAt).not.toBeNull();
      expect(fixture.deck.size).toBe(1);
      expect(fixture.deck.places).toHaveLength(1);
      expect(fixture.deck.places[0]!.rank).toBe(1);
    });

    it('creates a room with a 12-card locked deck', async () => {
      const fixture = await createTrackedLockedDeck({ cardCount: 12 });
      expect(fixture.room.status).toBe('ACTIVE');
      expect(fixture.round.phase).toBe('DECK_READY');
      expect(fixture.round.includedLockedAt).not.toBeNull();
      expect(fixture.deck.size).toBe(12);
      expect(fixture.deck.places).toHaveLength(12);
      const ranks = fixture.deck.places.map((p) => p.rank);
      expect(ranks).toEqual(Array.from({ length: 12 }, (_, i) => i + 1));
    });

    it('creates a room with a 20-card locked deck', async () => {
      const fixture = await createTrackedLockedDeck({ cardCount: 20 });
      expect(fixture.room.status).toBe('ACTIVE');
      expect(fixture.round.phase).toBe('DECK_READY');
      expect(fixture.round.includedLockedAt).not.toBeNull();
      expect(fixture.deck.size).toBe(20);
      expect(fixture.deck.places).toHaveLength(20);
      const ranks = fixture.deck.places.map((p) => p.rank);
      expect(ranks).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
    });
  });
});
