import type {
  DeckPlace,
  MasterDeck,
  Prisma,
  PrismaClient,
  Room,
  Round,
  RoundPhase,
} from '@prisma/client';

import { generateParticipantToken, generateRoomCode, hashToken } from '../../src/lib/crypto.js';
import { prisma } from '../../src/lib/prisma.js';
import { toNormalizedKey } from '../../src/modules/room/room.validation.js';

export interface FixtureParticipant {
  id: string;
  nickname: string;
  token: string;
  role: 'HOST' | 'GUEST';
}

export interface LockedDeckFixture {
  room: Room;
  round: Round;
  deck: MasterDeck & { places: DeckPlace[] };
  host: FixtureParticipant;
  guests: FixtureParticipant[];
  participants: FixtureParticipant[];
}

export interface CreateLockedDeckOptions {
  cardCount: 1 | 12 | 20 | number;
  roomCode?: string;
  participantCount?: number;
  deterministicTokens?: boolean;
  expiresInDays?: number;
  phase?: RoundPhase;
  db?: PrismaClient | Prisma.TransactionClient;
}

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

/** Default reference point (HCMUT Campus 1). */
export const DEFAULT_REF_POINT = {
  lat: 10.7725,
  lng: 106.658,
  label: 'HCMUT – 268 Lý Thường Kiệt',
};

/** Standard fixture codes for seed/testing */
export const FIXTURE_ROOM_CODES = {
  CARD_1: 'E3DEC1',
  CARD_12: 'E3DC12',
  CARD_20: 'E3DC20',
} as const;

/**
 * Creates a room with participants, a round in DECK_READY phase,
 * and a locked MasterDeck with exactly cardCount (1, 12, or 20) places.
 */
export async function createLockedDeckFixture(
  options: CreateLockedDeckOptions,
): Promise<LockedDeckFixture> {
  const db = options.db ?? prisma;
  const count = options.cardCount;
  const participantCount = Math.max(options.participantCount ?? 2, 1);
  const code = options.roomCode ?? generateRoomCode();
  const days = options.expiresInDays ?? 30; // 30 days default so staging fixtures do not expire prematurely
  const useDeterministicTokens =
    options.deterministicTokens ??
    Object.values(FIXTURE_ROOM_CODES).includes(
      code as (typeof FIXTURE_ROOM_CODES)[keyof typeof FIXTURE_ROOM_CODES],
    );

  // Create room
  const room = await db.room.create({
    data: {
      roomCode: code,
      refLat: DEFAULT_REF_POINT.lat,
      refLng: DEFAULT_REF_POINT.lng,
      refLabel: DEFAULT_REF_POINT.label,
      status: 'ACTIVE',
      expiresAt: new Date(Date.now() + days * DAY),
    },
  });

  // Create participants
  const participants: FixtureParticipant[] = [];
  for (let i = 0; i < participantCount; i++) {
    const role: 'HOST' | 'GUEST' = i === 0 ? 'HOST' : 'GUEST';
    const nickname = i === 0 ? 'Host' : `Guest${i}`;
    const token = useDeterministicTokens
      ? `tok_${code.toLowerCase()}_${role.toLowerCase()}${i > 0 ? `_${i}` : ''}`
      : generateParticipantToken();

    const p = await db.participant.create({
      data: {
        roomId: room.id,
        nickname,
        normalizedNickname: toNormalizedKey(nickname),
        role,
        connectionStatus: 'CONNECTED',
        sessionTokenHash: hashToken(token),
      },
    });
    participants.push({ id: p.id, nickname, token, role });
  }

  // Create round in DECK_READY with includedLockedAt set
  const round = await db.round.create({
    data: {
      roomId: room.id,
      roundNo: 1,
      phase: options.phase ?? 'VOTING',
      includedLockedAt: new Date(),
    },
  });

  // Create round participants
  for (const p of participants) {
    await db.roundParticipant.create({
      data: {
        roundId: round.id,
        participantId: p.id,
        excluded: false,
      },
    });
  }

  // Create locked deck with cardCount DeckPlaces
  const placesData = Array.from({ length: count }, (_, i) => {
    const rank = i + 1;
    const placeId = `seed-hcmut1-${String(rank).padStart(3, '0')}`;
    return {
      rank,
      totalScore: 100 - rank,
      placeId,
      name: `Demo Place ${rank}`,
      photoUrl: '/places/placeholder-vietnamese.svg',
      address: `${rank} Lý Thường Kiệt, Q10`,
      latitude: DEFAULT_REF_POINT.lat,
      longitude: DEFAULT_REF_POINT.lng,
      cuisineTags: ['VIETNAMESE'],
      priceLevel: 'BUDGET' as const,
      rating: 4.5,
      menuPreview: 'Phở, Cơm tấm',
      dietarySupportTags: [],
      allergenAccommodationTags: [],
      distanceKm: 0.5 + rank * 0.1,
      metadataSource: 'TEAM_SEED',
    };
  });

  const deck = await db.masterDeck.create({
    data: {
      roundId: round.id,
      effectiveRadiusKm: 5,
      size: count,
      version: 1,
      places: {
        create: placesData,
      },
    },
    include: {
      places: {
        orderBy: { rank: 'asc' },
      },
    },
  });

  return {
    room,
    round,
    deck,
    host: participants[0]!,
    guests: participants.slice(1),
    participants,
  };
}

/**
 * Seeds deterministic 1, 12, and 20-card locked deck fixtures for manual test / staging.
 * Safe to run repeatedly (cleans up existing rooms with the fixture codes).
 */
export async function seedLockedDeckFixtures(
  db: PrismaClient | Prisma.TransactionClient = prisma,
): Promise<LockedDeckFixture[]> {
  const codes = Object.values(FIXTURE_ROOM_CODES);
  await db.room.deleteMany({ where: { roomCode: { in: codes } } });

  const f1 = await createLockedDeckFixture({
    cardCount: 1,
    roomCode: FIXTURE_ROOM_CODES.CARD_1,
    deterministicTokens: true,
    expiresInDays: 30,
    db,
  });
  const f12 = await createLockedDeckFixture({
    cardCount: 12,
    roomCode: FIXTURE_ROOM_CODES.CARD_12,
    deterministicTokens: true,
    expiresInDays: 30,
    db,
  });
  const f20 = await createLockedDeckFixture({
    cardCount: 20,
    roomCode: FIXTURE_ROOM_CODES.CARD_20,
    deterministicTokens: true,
    expiresInDays: 30,
    db,
  });

  return [f1, f12, f20];
}
