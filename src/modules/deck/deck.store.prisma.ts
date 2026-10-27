// src/modules/deck/deck.store.prisma.ts
// Prisma adapter of the DeckStore port (T08). Every `withRoomLock` is one transaction that holds the
// room row lock (`SELECT … FOR UPDATE`), the same lock Start / Save / Submit / Cancel use, so a
// concurrent edit and a generate can never interleave (contract 6.8, BR-21).

import type { Prisma } from '@prisma/client';

import { contextNotStarted, roomNotFound } from '../../common/errors.js';
import { prisma } from '../../lib/prisma.js';
import { toMasterDeckDto } from '../context/context.mapper.js';
import type { RadiusKm } from '../context/context.types.js';
import { LocalSeedProvider } from '../place/place.provider.local-seed.js';
import type { Place } from '../place/place.types.js';
import type { EngineCriteria } from './deck.engine.js';
import type {
  Caller,
  DeckStore,
  DeckTx,
  RoomState,
  RoundParticipant,
  RoundState,
} from './deck.service.js';

const provider = new LocalSeedProvider();

/**
 * Each transaction first waits for the room row lock, which a concurrent Save / Submit / Start may
 * hold, so the default 5 s interactive timeout is too tight. The engine itself runs outside any
 * transaction (contract 6.8 step 2).
 */
const TX_OPTIONS = { maxWait: 5_000, timeout: 15_000 } as const;

function createTx(tx: Prisma.TransactionClient, roomId: string): DeckTx {
  /** The round id cannot change while the room lock is held: look it up once per transaction. */
  let cachedRoundId: string | undefined;
  async function activeRoundId(): Promise<string> {
    cachedRoundId ??= (await activeRound()).id;
    return cachedRoundId;
  }

  async function activeRound() {
    const round = await tx.round.findFirst({
      where: { roomId, phase: { not: 'CANCELLED' } },
      orderBy: { roundNo: 'desc' },
    });
    if (!round) throw contextNotStarted();
    return round;
  }

  return {
    async room(): Promise<RoomState> {
      const room = await tx.room.findUniqueOrThrow({ where: { id: roomId } });
      return {
        status: room.status,
        expiresAt: room.expiresAt,
        referencePoint: { latitude: room.refLat, longitude: room.refLng },
      };
    },

    async caller(participantId: string): Promise<Caller | null> {
      const participant = await tx.participant.findFirst({ where: { id: participantId, roomId } });
      return participant ? { role: participant.role } : null;
    },

    async round(): Promise<RoundState> {
      const round = await activeRound();
      const [members, records, deck] = await Promise.all([
        tx.roundParticipant.findMany({ where: { roundId: round.id } }),
        tx.criteriaRecord.findMany({ where: { roundId: round.id } }),
        tx.masterDeck.findUnique({ where: { roundId: round.id }, include: { places: true } }),
      ]);
      const byParticipant = new Map(records.map((r) => [r.participantId, r]));
      const participants: RoundParticipant[] = members.map((m) => {
        const record = byParticipant.get(m.participantId);
        const submitted =
          record?.status === 'SUBMITTED' && record.radiusKm !== null && record.budget !== null
            ? ({
                radiusKm: record.radiusKm as RadiusKm,
                budget: record.budget,
                cuisines: record.cuisines,
                dietary: record.dietary,
                allergies: record.allergies,
              } as EngineCriteria)
            : null;
        return {
          participantId: m.participantId,
          excluded: m.excluded,
          submitted,
          criteriaVersion: record?.version ?? 0,
        };
      });
      const deckDto = deck ? toMasterDeckDto(deck, round.roundNo) : null;
      return {
        roundNo: round.roundNo,
        phase: round.phase,
        excludedPlaceIds: round.excludedPlaceIds,
        lastNoMatchFingerprint: round.lastNoMatchFingerprint,
        inclusionLocked: round.includedLockedAt !== null,
        participants,
        deck: deckDto,
      };
    },

    async excludeParticipants(ids) {
      if (ids.length === 0) return;
      await tx.roundParticipant.updateMany({
        where: { roundId: await activeRoundId(), participantId: { in: ids } },
        data: { excluded: true },
      });
    },

    async lockInclusion() {
      await tx.round.updateMany({
        where: { id: await activeRoundId(), includedLockedAt: null },
        data: { includedLockedAt: new Date() },
      });
    },

    async setPhase(phase) {
      await tx.round.update({ where: { id: await activeRoundId() }, data: { phase } });
    },

    async saveDeck(deck) {
      await tx.masterDeck.create({
        data: {
          roundId: await activeRoundId(),
          effectiveRadiusKm: deck.effectiveRadiusKm,
          size: deck.size,
          generatedAt: new Date(deck.generatedAt),
          places: {
            create: deck.places.map((p) => ({
              rank: p.rank,
              placeId: p.placeId,
              name: p.name,
              photoUrl: p.photoUrl,
              address: p.address,
              latitude: p.latitude,
              longitude: p.longitude,
              cuisineTags: p.cuisineTags,
              priceLevel: p.priceLevel,
              rating: p.rating,
              menuPreview: p.menuPreview,
              menuUrl: p.menuUrl,
              dietarySupportTags: p.dietarySupportTags,
              allergenAccommodationTags: p.allergenAccommodationTags,
              distanceKm: p.distanceKm,
              metadataSource: p.metadataSource,
            })),
          },
        },
      });
    },

    async saveNoMatch(fingerprint) {
      await tx.round.update({
        where: { id: await activeRoundId() },
        data: { lastNoMatchFingerprint: fingerprint },
      });
    },
  };
}

export const prismaDeckStore: DeckStore = {
  async withRoomLock(roomCode, fn) {
    return prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{ room_id: string }[]>`
        SELECT room_id FROM rooms WHERE room_code = ${roomCode} FOR UPDATE`;
      const roomId = rows[0]?.room_id;
      if (!roomId) throw roomNotFound();
      return fn(createTx(tx, roomId));
    }, TX_OPTIONS);
  },

  loadCandidates(area): Promise<Place[]> {
    return provider.findCandidates(area);
  },
};
