import type { DeckPlace, MasterDeck, PriceLevel, Round, RoundPhase } from '@prisma/client';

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
} from './voting.types.js';

/**
 * Phase gating for voting endpoints:
 * Active voting requires DECK_READY. Future Epic 4 phases can expand this set
 * (e.g. to allow GET /voting/status on waiting/tallying screen).
 */
export const ALLOWED_VOTING_PHASES: RoundPhase[] = ['DECK_READY'];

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

  if (round.phase !== 'DECK_READY') {
    throw deckInvalid('Master deck is not the active locked deck.');
  }
}

/**
 * Loads the current voting roster for a round (T06):
 * Returns [{ participantId, displayName, isHost, status: 'PENDING' | 'SUBMITTED' }]
 * Pending = no accepted ballot stored on server.
 * Only non-excluded round participants are included.
 */
export async function loadVotingRoster(roundId: string): Promise<ParticipantVoteStatusDto[]> {
  const members = await prisma.roundParticipant.findMany({
    where: { roundId, excluded: false },
    include: { participant: true },
  });

  // Sort HOST first, then joinedAt ASC
  const sorted = [...members].sort((a, b) => {
    if (a.participant.role === 'HOST' && b.participant.role !== 'HOST') return -1;
    if (b.participant.role === 'HOST' && a.participant.role !== 'HOST') return 1;
    return a.participant.joinedAt.getTime() - b.participant.joinedAt.getTime();
  });

  const ballots = await prisma.ballot.findMany({
    where: { roundId },
    select: { participantId: true },
  });

  const submittedSet = new Set(ballots.map((b) => b.participantId));

  return sorted.map((m) => ({
    participantId: m.participantId,
    displayName: m.participant.nickname,
    isHost: m.participant.role === 'HOST',
    status: submittedSet.has(m.participantId) ? ('SUBMITTED' as const) : ('PENDING' as const),
  }));
}

/**
 * Builds the full voting entry payload (T04 + T06):
 * - deckId, deckVersion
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

  const roster = await loadVotingRoster(round.id);
  const myEntry = roster.find((r) => r.participantId === participantId);
  const myStatus = myEntry?.status ?? 'PENDING';

  return {
    deckId: deck.id,
    deckVersion: deck.version ?? 1,
    places,
    myStatus,
    roster,
  };
}
