import type { Prisma, PrismaClient } from '@prisma/client';

import { prisma } from '../../lib/prisma.js';
import { normalizeSuperLikePlaceId } from './ballot.hash.js';
import type { BallotWithChoices, CreateBallotInput } from './ballot.types.js';

/**
 * Finds exactly one accepted ballot for a participant in a given round.
 * Returns null if no accepted ballot has been submitted.
 */
export async function findAcceptedBallot(
  roundId: string,
  participantId: string,
  db: PrismaClient | Prisma.TransactionClient = prisma,
): Promise<BallotWithChoices | null> {
  return db.ballot.findUnique({
    where: {
      roundId_participantId: {
        roundId,
        participantId,
      },
    },
    include: {
      choices: true,
    },
  });
}

/**
 * Counts the number of accepted ballots submitted for a round.
 */
export async function countSubmittedByRound(
  roundId: string,
  db: PrismaClient | Prisma.TransactionClient = prisma,
): Promise<number> {
  return db.ballot.count({
    where: {
      roundId,
    },
  });
}

/**
 * Persists an immutable accepted ballot with all its choices in an atomic operation.
 * Fails with unique constraint error if a ballot already exists for this round and participant.
 *
 * Requirements & Invariants:
 * - deckVersion is required and must be sourced directly from deck.version.
 * - superLikePlaceId is normalized via normalizeSuperLikePlaceId before persistence,
 *   matching normalizeBallotHash.
 * - The composite FK (deck_id, super_like_place_id) -> deck_places(deck_id, place_id)
 *   guarantees at the DB layer that superLikePlaceId exists in the deck.
 * - Note for T05 (Voting Module): The submission service layer must additionally validate
 *   that superLikePlaceId corresponds to a choice marked LIKE on this ballot (BR-23, AC-08.2/08.9).
 */
export async function createAcceptedBallot(
  input: CreateBallotInput,
  db: PrismaClient | Prisma.TransactionClient = prisma,
): Promise<BallotWithChoices> {
  const normalizedSuperLike = normalizeSuperLikePlaceId(input.superLikePlaceId);

  return db.ballot.create({
    data: {
      roundId: input.roundId,
      participantId: input.participantId,
      deckId: input.deckId,
      deckVersion: input.deckVersion,
      superLikePlaceId: normalizedSuperLike,
      normalizedHash: input.normalizedHash,
      submissionIdentity: input.submissionIdentity ?? null,
      acceptedAt: input.acceptedAt,
      choices: {
        create: input.choices.map((c) => ({
          deckId: input.deckId,
          placeId: c.placeId,
          decision: c.decision,
        })),
      },
    },
    include: {
      choices: true,
    },
  });
}
