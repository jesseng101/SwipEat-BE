import {
  Prisma,
  type DeckPlace,
  type MasterDeck,
  type PriceLevel,
  type Round,
  type RoundPhase,
} from '@prisma/client';

import {
  contextNotStarted,
  deckInvalid,
  invalidRoomCode,
  invalidSession,
  notAParticipant,
  notRoundParticipant,
  roundNotReady,
} from '../../common/errors.js';
import { ROOM_CODE_PATTERN } from '../../config/constants.js';
import { hashToken } from '../../lib/crypto.js';
import { prisma } from '../../lib/prisma.js';
import { assertRoomAvailable } from '../room/room.availability.js';
import type {
  ParticipantVoteStatusDto,
  VotingContext,
  VotingEntryDto,
  VotingPlaceSnapshotDto,
  VotingStatusDto,
} from './voting.types.js';

/**
 * Phase gating for voting endpoints:
 * Active voting requires DECK_READY. Future Epic 4 phases can expand this set
 * (e.g. to allow GET /voting/status on waiting/tallying screen).
 * Note: Epic 4 phase agreement is pending; aligned strictly with existing documented phases ('DECK_READY').
 */
export const ALLOWED_VOTING_PHASES: readonly RoundPhase[] = ['DECK_READY'];

/**
 * Validates eligibility for voting endpoints (T04, BR-02, VE-01):
 * 1. Checks roomCode format.
 * 2. Authenticates participant via Bearer token hash.
 * 3. Enforces room status (ACTIVE, not CLOSED or EXPIRED).
 * 4. Finds active round and ensures it is in DECK_READY phase.
 * 5. Verifies participant is in RoundParticipant and NOT excluded (rejects late joiners / excluded members with 403 NOT_ROUND_PARTICIPANT).
 */
export async function authenticateVotingParticipant(
  roomCode: string,
  token: string | undefined,
): Promise<VotingContext> {
  const normalizedCode = roomCode.trim().toUpperCase();
  if (!ROOM_CODE_PATTERN.test(normalizedCode)) {
    throw invalidRoomCode();
  }

  if (!token || typeof token !== 'string') {
    throw invalidSession();
  }

  const tokenHash = hashToken(token);
  const participant = await prisma.participant.findUnique({
    where: { sessionTokenHash: tokenHash },
    include: { room: true },
  });

  if (!participant) {
    throw invalidSession();
  }

  if (participant.room.roomCode !== normalizedCode) {
    throw notAParticipant();
  }

  assertRoomAvailable(participant.room);

  const round = await prisma.round.findFirst({
    where: { roomId: participant.room.id, phase: { not: 'CANCELLED' } },
    orderBy: { roundNo: 'desc' },
  });

  if (!round) {
    throw contextNotStarted();
  }

  if (!ALLOWED_VOTING_PHASES.includes(round.phase as RoundPhase)) {
    throw roundNotReady();
  }

  const member = await prisma.roundParticipant.findUnique({
    where: {
      roundId_participantId: {
        roundId: round.id,
        participantId: participant.id,
      },
    },
  });

  if (!member || member.excluded) {
    throw notRoundParticipant();
  }

  return {
    room: participant.room,
    participant,
    round,
    roundParticipant: member,
  };
}

/**
 * Validates locked deck integrity (FR-31):
 * - Deck must exist
 * - Deck places must not be empty (0 places)
 * - Deck places must not exceed 20 places
 * - Deck places must have no duplicate place IDs
 * - Deck must belong to the active round and be locked (phase = DECK_READY)
 */
export function assertDeckIntegrity(
  deck: (MasterDeck & { places: DeckPlace[] }) | null,
  round: Round,
): asserts deck is MasterDeck & { places: DeckPlace[] } {
  if (!deck) {
    throw deckInvalid('Master deck is missing.');
  }

  if (deck.places.length === 0 || deck.size === 0) {
    throw deckInvalid('Master deck is empty.');
  }

  if (deck.places.length > 20 || deck.size > 20) {
    throw deckInvalid('Master deck exceeds 20 places.');
  }

  if (deck.size !== deck.places.length) {
    throw deckInvalid('Master deck place count mismatch.');
  }

  const placeIds = deck.places.map((p) => p.placeId);
  if (new Set(placeIds).size !== placeIds.length) {
    throw deckInvalid('Master deck contains duplicate place IDs.');
  }

  if (!ALLOWED_VOTING_PHASES.includes(round.phase as RoundPhase)) {
    throw deckInvalid('Master deck is not the active locked deck.');
  }
}

/**
 * Loads the current voting roster and data-derived updatedAt snapshot for a round (T06):
 * Returns { roundId, roster: [{ participantId, displayName, isHost, status }], updatedAt }
 *
 * Snapshot consistency:
 * - Executes within an interactive transaction with explicit RepeatableRead isolation.
 * - All reads (round, non-excluded round participants with participant relation, and ballots)
 *   are transaction-scoped to tx, preventing phantom reads and non-repeatable reads across tables.
 * - updatedAt is derived directly from data: max(ballot.acceptedAt) when ballots exist; defaults to
 *   round.startedAt for initial roster (deterministic initial/null state). Never timestamps at emit time.
 * - Secrecy: returns status (PENDING | SUBMITTED) only; no choices, progress, superLike or totals.
 *
 * Remaining limitations (documented honestly, not claiming race elimination):
 * - max(acceptedAt) is NOT a strictly increasing monotonic version counter:
 *   1) Equal timestamps: multiple submissions committing within the same millisecond share identical updatedAt.
 *   2) Reverse commit/response ordering: a transaction with an earlier acceptedAt committing after a transaction
 *      with a later acceptedAt will NOT increase max(acceptedAt), even though the roster state changed.
 *   3) Departures & exclusions: participant removal mid-round without new ballots does not advance max(acceptedAt).
 * - Safe client-side reconciliation: clients MUST use reconcileVoteStatus (or equivalent absorbing logic)
 *   where SUBMITTED is terminal/absorbing, preventing delayed stale payloads from reverting submitted ballots.
 */
export async function loadVotingRosterSnapshot(roundId: string): Promise<VotingStatusDto> {
  return await prisma.$transaction(
    async (tx) => {
      const round = await tx.round.findUnique({
        where: { id: roundId },
        select: { id: true, startedAt: true },
      });

      if (!round) {
        throw contextNotStarted();
      }

      const [members, ballots] = await Promise.all([
        tx.roundParticipant.findMany({
          where: { roundId, excluded: false },
          include: { participant: true },
        }),
        tx.ballot.findMany({
          where: { roundId },
          select: { participantId: true, acceptedAt: true },
        }),
      ]);

      // Sort HOST first, then joinedAt ASC
      const sorted = [...members].sort((a, b) => {
        if (a.participant.role === 'HOST' && b.participant.role !== 'HOST') return -1;
        if (b.participant.role === 'HOST' && a.participant.role !== 'HOST') return 1;
        return a.participant.joinedAt.getTime() - b.participant.joinedAt.getTime();
      });

      const submittedSet = new Set(ballots.map((b) => b.participantId));

      const roster: ParticipantVoteStatusDto[] = sorted.map((m) => ({
        participantId: m.participantId,
        displayName: m.participant.nickname,
        isHost: m.participant.role === 'HOST',
        status: submittedSet.has(m.participantId) ? ('SUBMITTED' as const) : ('PENDING' as const),
      }));

      let latestDate = round.startedAt;
      for (const b of ballots) {
        if (b.acceptedAt > latestDate) {
          latestDate = b.acceptedAt;
        }
      }

      return {
        roundId,
        roster,
        updatedAt: latestDate.toISOString(),
      };
    },
    {
      isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
    },
  );
}

/**
 * Safe client-side status reconciliation protocol for voting roster payloads (T06).
 * Solves equal timestamp races, out-of-order event arrivals, and reverse commit ordering:
 * 1. Rejects payload if roundId differs from current round.
 * 2. If current is null, returns incoming.
 * 3. If incoming.updatedAt < current.updatedAt: discards incoming as stale.
 * 4. Monotonic absorbing SUBMITTED state: once a participant is observed as SUBMITTED in this round,
 *    they remain SUBMITTED. A delayed or equal-timestamp payload with PENDING cannot revert an accepted vote.
 * 5. Returns merged roster with the latest valid updatedAt.
 */
export function reconcileVoteStatus(
  current: VotingStatusDto | null,
  incoming: VotingStatusDto,
): VotingStatusDto {
  if (!current) {
    return incoming;
  }
  if (incoming.roundId !== current.roundId) {
    return current;
  }

  const inTime = new Date(incoming.updatedAt).getTime();
  const curTime = new Date(current.updatedAt).getTime();

  if (inTime < curTime) {
    // Stale payload: discard
    return current;
  }

  // Map known statuses: SUBMITTED is terminal/absorbing in a round
  const currentStatusMap = new Map(current.roster.map((p) => [p.participantId, p.status]));

  // Merge roster: preserve SUBMITTED if participant was already known submitted
  const mergedRoster = incoming.roster.map((p) => {
    const prevStatus = currentStatusMap.get(p.participantId);
    if (prevStatus === 'SUBMITTED' && p.status === 'PENDING') {
      return { ...p, status: 'SUBMITTED' as const };
    }
    return p;
  });

  return {
    roundId: incoming.roundId,
    roster: mergedRoster,
    updatedAt: incoming.updatedAt,
  };
}

/**
 * Loads the current voting roster for a round (T06):
 * Returns [{ participantId, displayName, isHost, status: 'PENDING' | 'SUBMITTED' }]
 * Pending = no accepted ballot stored on server.
 * Only non-excluded round participants are included.
 */
export async function loadVotingRoster(roundId: string): Promise<ParticipantVoteStatusDto[]> {
  const snapshot = await loadVotingRosterSnapshot(roundId);
  return snapshot.roster;
}

/**
 * Builds the full voting entry payload (T04 + T06):
 * - roundId
 * - deckId, deckVersion
 * - me: { participantId }
 * - ordered place snapshots (rank ASC)
 * - myStatus ('PENDING' | 'SUBMITTED')
 * - roster status list
 */
export async function loadVotingEntry(
  round: Round,
  participantId: string,
): Promise<VotingEntryDto> {
  const deck = await prisma.masterDeck.findUnique({
    where: { roundId: round.id },
    include: {
      places: {
        orderBy: { rank: 'asc' },
      },
    },
  });

  assertDeckIntegrity(deck, round);

  const places: VotingPlaceSnapshotDto[] = deck.places.map((p) => ({
    placeId: p.placeId,
    rank: p.rank,
    name: p.name,
    photoUrl: p.photoUrl,
    menuPreview: p.menuPreview,
    address: p.address,
    priceLevel: (p.priceLevel ?? null) as PriceLevel | null,
    rating: p.rating,
    distanceKm: p.distanceKm,
  }));

  const snapshot = await loadVotingRosterSnapshot(round.id);
  const myEntry = snapshot.roster.find((r) => r.participantId === participantId);
  const myStatus = myEntry?.status ?? 'PENDING';

  return {
    roundId: round.id,
    deckId: deck.id,
    deckVersion: deck.version ?? 1,
    me: {
      participantId,
    },
    places,
    myStatus,
    roster: snapshot.roster,
  };
}
