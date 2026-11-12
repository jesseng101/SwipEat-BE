import { Prisma } from '@prisma/client';

import {
  alreadySubmittedConflict,
  deckMismatch,
  invalidBallot,
  invalidSession,
  type ErrorDetail,
} from '../../common/errors.js';
import { prisma } from '../../lib/prisma.js';
import { normalizeBallotHash, normalizeSuperLikePlaceId } from '../ballot/ballot.hash.js';
import { createAcceptedBallot, findAcceptedBallot } from '../ballot/ballot.repository.js';
import type { BallotWithChoices } from '../ballot/ballot.types.js';
import type { SubmitBallotInput } from './ballot.validation.js';
import { emitVoteStatusChanged } from './voting.events.js';
import { assertDeckIntegrity } from './voting.service.js';
import type {
  AcceptedBallotDto,
  MyBallotDto,
  SubmitBallotResult,
  VotingContext,
} from './voting.types.js';

function toDto(ballot: BallotWithChoices, rankByPlace: Map<string, number>): AcceptedBallotDto {
  const rank = (id: string) => rankByPlace.get(id) ?? Number.MAX_SAFE_INTEGER;
  return {
    ballotId: ballot.id,
    roundId: ballot.roundId,
    deckId: ballot.deckId,
    deckVersion: ballot.deckVersion,
    choices: [...ballot.choices]
      .sort((a, b) => rank(a.placeId) - rank(b.placeId) || (a.placeId < b.placeId ? -1 : 1))
      .map((c) => ({ placeId: c.placeId, decision: c.decision })),
    superLikePlaceId: ballot.superLikePlaceId,
    acceptedAt: ballot.acceptedAt.toISOString(),
  };
}

const PARTICIPANT_FK = 'ballots_participant_id_fkey';

/** True only for a P2003 raised by the participant foreign key of `ballots`. */
export function isParticipantForeignKeyViolation(err: unknown): boolean {
  if (!(err instanceof Prisma.PrismaClientKnownRequestError) || err.code !== 'P2003') return false;
  const meta = err.meta as { constraint?: unknown; field_name?: unknown } | undefined;
  const name = meta?.constraint ?? meta?.field_name;
  return typeof name === 'string' && name.includes(PARTICIPANT_FK);
}

/** Content rules (contract 4.3.3 step 4). Returns one entry per problem; empty = valid. */
export function findBallotContentProblems(
  input: SubmitBallotInput,
  deckPlaceIds: readonly string[],
): ErrorDetail[] {
  const deckSet = new Set(deckPlaceIds);
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  const extras = new Set<string>();
  for (const c of input.choices) {
    if (seen.has(c.placeId)) duplicates.add(c.placeId);
    seen.add(c.placeId);
    if (!deckSet.has(c.placeId)) extras.add(c.placeId);
  }
  const missing = deckPlaceIds.filter((id) => !seen.has(id));

  const problems: ErrorDetail[] = [];
  if (missing.length > 0)
    problems.push({ field: 'choices', rule: 'INCOMPLETE', placeIds: missing });
  if (duplicates.size > 0) {
    problems.push({ field: 'choices', rule: 'DUPLICATE_PLACE', placeIds: [...duplicates] });
  }
  if (extras.size > 0)
    problems.push({ field: 'choices', rule: 'EXTRA_PLACE', placeIds: [...extras] });

  const superLike = normalizeSuperLikePlaceId(input.superLikePlaceId);
  if (superLike !== null) {
    const isLike = input.choices.some((c) => c.placeId === superLike && c.decision === 'LIKE');
    if (!deckSet.has(superLike) || !isLike) {
      problems.push({
        field: 'superLikePlaceId',
        rule: 'INVALID_SUPER_LIKE',
        placeIds: [superLike],
      });
    }
  }
  return problems;
}

/**
 * POST /rooms/:roomCode/voting/ballot (T05). Order: deck identity, existing ballot, content, insert.
 * The Super Like and choices are never logged (FR-14, NFR-02).
 */
export async function submitBallot(
  ctx: VotingContext,
  input: SubmitBallotInput,
): Promise<SubmitBallotResult> {
  const { round, participant, room } = ctx;

  const deck = await prisma.masterDeck.findUnique({
    where: { roundId: round.id },
    include: { places: { orderBy: { rank: 'asc' } } },
  });
  assertDeckIntegrity(deck, round);

  const mismatched: string[] = [];
  if (input.roundId !== round.id) mismatched.push('roundId');
  if (input.deckId !== deck.id) mismatched.push('deckId');
  if (input.deckVersion !== deck.version) mismatched.push('deckVersion');
  if (mismatched.length > 0) throw deckMismatch(mismatched);

  const rankByPlace = new Map(deck.places.map((p) => [p.placeId, p.rank]));
  const submittedHash = normalizeBallotHash({
    deckId: deck.id,
    deckVersion: deck.version,
    superLikePlaceId: input.superLikePlaceId,
    choices: input.choices,
  });

  const resolveExisting = (existing: BallotWithChoices): SubmitBallotResult => {
    const dto = toDto(existing, rankByPlace);
    if (existing.normalizedHash === submittedHash) {
      return {
        httpStatus: 200,
        body: { outcome: 'ALREADY_ACCEPTED', myStatus: 'SUBMITTED', ballot: dto },
      };
    }
    throw alreadySubmittedConflict(undefined, dto);
  };

  const existing = await findAcceptedBallot(round.id, participant.id);
  if (existing) return resolveExisting(existing);

  const problems = findBallotContentProblems(
    input,
    deck.places.map((p) => p.placeId),
  );
  if (problems.length > 0) throw invalidBallot(problems);

  let created: BallotWithChoices;
  try {
    created = await prisma.$transaction((tx) =>
      createAcceptedBallot(
        {
          roundId: round.id,
          participantId: participant.id,
          deckId: deck.id,
          deckVersion: deck.version,
          superLikePlaceId: input.superLikePlaceId,
          normalizedHash: submittedHash,
          submissionIdentity: input.submissionIdentity,
          choices: input.choices,
        },
        tx,
      ),
    );
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError) {
      if (err.code === 'P2002') {
        // Lost a race on (roundId, participantId): resolve against the winner, no new row.
        const winner = await findAcceptedBallot(round.id, participant.id);
        if (winner) return resolveExisting(winner);
      }
      if (isParticipantForeignKeyViolation(err)) {
        // The participant row vanished (left the room) between the guard and the insert.
        // Any other FK violation (round, deck, deck place) is a server-side data problem and
        // falls through to a 500, so the client never clears a valid session for it.
        throw invalidSession();
      }
    }
    throw err;
  }

  // Only after commit, and only for a first acceptance. A failed emit must not fail the request.
  void emitVoteStatusChanged(room.id, round.id).catch((err: unknown) => {
    console.error(
      `[voting] vote:status-changed emit failed for round ${round.id}:`,
      err instanceof Error ? err.message : 'unknown error',
    );
  });

  return {
    httpStatus: 201,
    body: { outcome: 'ACCEPTED', myStatus: 'SUBMITTED', ballot: toDto(created, rankByPlace) },
  };
}

/** GET /rooms/:roomCode/voting/ballot/me (T05, FR-26). Only ever returns the caller's own ballot. */
export async function loadMyBallot(ctx: VotingContext): Promise<MyBallotDto> {
  const { round, participant } = ctx;
  const ballot = await findAcceptedBallot(round.id, participant.id);
  if (!ballot) return { roundId: round.id, myStatus: 'PENDING', ballot: null };

  const places = await prisma.deckPlace.findMany({
    where: { deckId: ballot.deckId },
    select: { placeId: true, rank: true },
  });
  const rankByPlace = new Map(places.map((p) => [p.placeId, p.rank]));
  return { roundId: round.id, myStatus: 'SUBMITTED', ballot: toDto(ballot, rankByPlace) };
}
