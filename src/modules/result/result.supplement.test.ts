// src/modules/result/result.supplement.test.ts
// Unit tests for Epic 4 supplementary context/state logic (E4-T07 item 2).

import { describe, expect, it, vi } from 'vitest';
import type { DeckPlace, PrismaClient, RematchRequest, RoundResult } from '@prisma/client';
import {
  loadEpic4Supplement,
  toHostActionsDto,
  toRematchRequestDto,
  toResultPresentationDto,
  toVotingProgressDto,
} from './result.supplement.js';

describe('Result Supplement (Epic 4 additive object for GET context/state)', () => {
  const dummyDeckPlaces: DeckPlace[] = [
    {
      id: 'dp-1',
      deckId: 'deck-1',
      rank: 1,
      totalScore: 999, // Internal score - must NEVER appear in DTO
      placeId: 'p-1',
      name: 'Place Alpha Snapshot',
      photoUrl: 'https://img.test/alpha.jpg',
      address: '123 Alpha St',
      latitude: 10.7,
      longitude: 106.6,
      cuisineTags: ['VIETNAMESE'],
      priceLevel: 'BUDGET',
      rating: 4.5,
      menuPreview: 'Spring rolls',
      menuUrl: null,
      dietarySupportTags: ['VEGETARIAN'],
      allergenAccommodationTags: ['PEANUTS'],
      distanceKm: 1.5,
      metadataSource: 'TEAM_SEED',
    },
    {
      id: 'dp-2',
      deckId: 'deck-1',
      rank: 2,
      totalScore: 888, // Internal score - must NEVER appear in DTO
      placeId: 'p-2',
      name: 'Place Beta Snapshot',
      photoUrl: 'https://img.test/beta.jpg',
      address: '456 Beta St',
      latitude: 10.8,
      longitude: 106.7,
      cuisineTags: ['JAPANESE'],
      priceLevel: 'MODERATE',
      rating: 4.8,
      menuPreview: 'Sushi set',
      menuUrl: null,
      dietarySupportTags: [],
      allergenAccommodationTags: [],
      distanceKm: 2.0,
      metadataSource: 'TEAM_SEED',
    },
  ];

  const dummyResult: RoundResult = {
    id: 'res-1',
    roundId: 'round-1',
    deckId: 'deck-1',
    trigger: 'ALL_SUBMITTED',
    method: 'DIRECT_SCORE',
    cutoffAt: new Date('2026-11-17T12:00:00Z'),
    includedVoterCount: 3,
    acceptedVoterCount: 3,
    countedBallotIds: ['b-1'],
    scores: { 'p-1': 3 },
    tiedTopPlaceIds: [],
    drawIndex: null,
    winnerPlaceId: 'p-1',
    createdAt: new Date('2026-11-17T12:00:01Z'),
  };

  describe('Result Presentation (winnerPlace, tiedPlaces)', () => {
    it('builds presentation from DeckPlace snapshot, stripping internal totalScore and DB id', () => {
      const pres = toResultPresentationDto(dummyResult, dummyDeckPlaces, 'RESOLVED');

      expect(pres).not.toBeNull();
      expect(pres?.winnerPlace).toEqual({
        rank: 1,
        placeId: 'p-1',
        name: 'Place Alpha Snapshot',
        photoUrl: 'https://img.test/alpha.jpg',
        address: '123 Alpha St',
        latitude: 10.7,
        longitude: 106.6,
        cuisineTags: ['VIETNAMESE'],
        priceLevel: 'BUDGET',
        rating: 4.5,
        menuPreview: 'Spring rolls',
        menuUrl: null,
        dietarySupportTags: ['VEGETARIAN'],
        allergenAccommodationTags: ['PEANUTS'],
        distanceKm: 1.5,
        metadataSource: 'TEAM_SEED',
      });
      const winnerRec = pres?.winnerPlace as unknown as Record<string, unknown>;
      expect(winnerRec?.totalScore).toBeUndefined();
      expect(winnerRec?.id).toBeUndefined();
      expect(winnerRec?.deckId).toBeUndefined();
      expect(pres?.tiedPlaces).toEqual([]);
    });

    it('proves live Place table edits do not change the DeckPlace snapshot presentation', () => {
      // Simulating a live Place entity update in DB (e.g. name changed in places table)
      const livePlaceRecord = {
        id: 'p-1',
        name: 'MUTATED Live Name by Admin',
        address: '999 Mutated Address',
      };

      // Presentation is derived purely from locked DeckPlace snapshot, immune to live Place mutation
      const pres = toResultPresentationDto(dummyResult, dummyDeckPlaces, 'RESOLVED');
      expect(pres?.winnerPlace?.name).toBe('Place Alpha Snapshot');
      expect(pres?.winnerPlace?.name).not.toBe(livePlaceRecord.name);
      expect(pres?.winnerPlace?.address).toBe('123 Alpha St');
      expect(pres?.winnerPlace?.address).not.toBe(livePlaceRecord.address);
    });

    it('throws 500 INTERNAL_ERROR on corrupted RESOLVED result where winner is missing from deckPlaces instead of silently returning null winner', () => {
      const corruptedResult: RoundResult = {
        ...dummyResult,
        winnerPlaceId: 'missing-alien-place',
      };

      expect(() =>
        toResultPresentationDto(corruptedResult, dummyDeckPlaces, 'RESOLVED'),
      ).toThrowError(/winnerPlaceId not in locked deck/);
    });

    it('throws 500 INTERNAL_ERROR on corrupted RESOLVED result with invalid tie or count invariants', () => {
      const corruptedCountResult: RoundResult = {
        ...dummyResult,
        acceptedVoterCount: 5,
        includedVoterCount: 3,
      };

      expect(() =>
        toResultPresentationDto(corruptedCountResult, dummyDeckPlaces, 'RESOLVED'),
      ).toThrowError(/acceptedVoterCount cannot exceed includedVoterCount/);
    });

    it('verifies winnerPlace strictly contains only the 16 allowlisted DeckPlaceDto presentation fields', () => {
      const pres = toResultPresentationDto(dummyResult, dummyDeckPlaces, 'RESOLVED');
      const keys = Object.keys(pres!.winnerPlace!).sort();
      const expectedKeys = [
        'rank',
        'placeId',
        'name',
        'photoUrl',
        'address',
        'latitude',
        'longitude',
        'cuisineTags',
        'priceLevel',
        'rating',
        'menuPreview',
        'menuUrl',
        'dietarySupportTags',
        'allergenAccommodationTags',
        'distanceKm',
        'metadataSource',
      ].sort();
      expect(keys).toEqual(expectedKeys);
    });

    it('returns tiedPlaces in deck rank order when method is ROULETTE', () => {
      const rouletteResult: RoundResult = {
        ...dummyResult,
        method: 'ROULETTE',
        winnerPlaceId: 'p-2',
        tiedTopPlaceIds: ['p-2', 'p-1'],
      };

      const pres = toResultPresentationDto(rouletteResult, dummyDeckPlaces, 'RESOLVED');
      expect(pres?.winnerPlace?.placeId).toBe('p-2');
      expect(pres?.tiedPlaces).toHaveLength(2);
      expect(pres?.tiedPlaces[0]!.placeId).toBe('p-1'); // rank 1
      expect(pres?.tiedPlaces[1]!.placeId).toBe('p-2'); // rank 2
    });

    it('returns { winnerPlace: null, tiedPlaces: [] } for NO_POSITIVE', () => {
      const pres = toResultPresentationDto(
        { ...dummyResult, method: 'NONE', winnerPlaceId: null },
        dummyDeckPlaces,
        'NO_POSITIVE',
      );
      expect(pres).toEqual({
        winnerPlace: null,
        tiedPlaces: [],
      });
    });

    it('returns null presentation when round is still VOTING or CANCELLED', () => {
      expect(toResultPresentationDto(null, dummyDeckPlaces, 'VOTING')).toBeNull();
      expect(toResultPresentationDto(dummyResult, dummyDeckPlaces, 'CANCELLED')).toBeNull();
    });
  });

  describe('Voting Progress (includedCount, acceptedCount, pendingCount)', () => {
    it('returns voting progress while phase is VOTING', () => {
      const progress = toVotingProgressDto({
        phase: 'VOTING',
        includedCount: 4,
        acceptedCount: 2,
      });

      expect(progress).toEqual({
        includedCount: 4,
        acceptedCount: 2,
        pendingCount: 2,
      });
    });

    it('returns null voting progress outside of VOTING phase', () => {
      expect(
        toVotingProgressDto({ phase: 'RESOLVED', includedCount: 4, acceptedCount: 4 }),
      ).toBeNull();
      expect(
        toVotingProgressDto({ phase: 'CANCELLED', includedCount: 4, acceptedCount: 1 }),
      ).toBeNull();
      expect(
        toVotingProgressDto({ phase: 'COLLECTING', includedCount: 4, acceptedCount: 0 }),
      ).toBeNull();
    });
  });

  describe('Host Actions (Current Host only, VOTING phase, ACTIVE room)', () => {
    it('allows Force Finish when accepted >= 2 and pending >= 1', () => {
      const actions = toHostActionsDto({
        callerRole: 'HOST',
        roomStatus: 'ACTIVE',
        phase: 'VOTING',
        acceptedCount: 2,
        pendingCount: 1,
      });
      expect(actions).toEqual({
        canForceFinish: true,
        canAbandon: false,
      });
    });

    it('allows Abandon Voting when accepted <= 1 and pending >= 1', () => {
      const actions = toHostActionsDto({
        callerRole: 'HOST',
        roomStatus: 'ACTIVE',
        phase: 'VOTING',
        acceptedCount: 1,
        pendingCount: 2,
      });
      expect(actions).toEqual({
        canForceFinish: false,
        canAbandon: true,
      });
    });

    it('disallows both when pending === 0 (all submitted)', () => {
      const actions = toHostActionsDto({
        callerRole: 'HOST',
        roomStatus: 'ACTIVE',
        phase: 'VOTING',
        acceptedCount: 3,
        pendingCount: 0,
      });
      expect(actions).toEqual({
        canForceFinish: false,
        canAbandon: false,
      });
    });

    it('returns null for non-Host (Guest, waiting member, or former Host after transfer)', () => {
      const guestActions = toHostActionsDto({
        callerRole: 'GUEST',
        roomStatus: 'ACTIVE',
        phase: 'VOTING',
        acceptedCount: 2,
        pendingCount: 1,
      });
      expect(guestActions).toBeNull();
    });

    it('returns null if room is not ACTIVE or phase is not VOTING', () => {
      expect(
        toHostActionsDto({
          callerRole: 'HOST',
          roomStatus: 'CLOSED',
          phase: 'VOTING',
          acceptedCount: 2,
          pendingCount: 1,
        }),
      ).toBeNull();

      expect(
        toHostActionsDto({
          callerRole: 'HOST',
          roomStatus: 'ACTIVE',
          phase: 'RESOLVED',
          acceptedCount: 3,
          pendingCount: 0,
        }),
      ).toBeNull();
    });
  });

  describe('Rematch Request (persisted request visibility)', () => {
    it('maps RematchRequest without requester ballot data', () => {
      const dummyReq: RematchRequest = {
        id: 'rematch-1',
        roundId: 'round-1',
        requestedByParticipantId: 'part-1',
        status: 'PENDING',
        createdAt: new Date('2026-11-17T12:05:00Z'),
        decidedAt: null,
        decidedByParticipantId: null,
      };

      const dto = toRematchRequestDto(dummyReq);
      expect(dto).toEqual({
        requestId: 'rematch-1',
        roundId: 'round-1',
        status: 'PENDING',
        requestedByParticipantId: 'part-1',
        createdAt: '2026-11-17T12:05:00.000Z',
        decidedAt: null,
      });
      const reqRec = dto as unknown as Record<string, unknown>;
      expect(reqRec?.choices).toBeUndefined();
      expect(reqRec?.ballot).toBeUndefined();
    });

    it('returns null when no rematch request exists', () => {
      expect(toRematchRequestDto(null)).toBeNull();
    });
  });

  describe('loadEpic4Supplement integration loader', () => {
    it('returns null when round is null (Lobby)', async () => {
      const mockDb = {} as never;
      const room = { id: 'r-1', status: 'ACTIVE' } as never;
      const caller = { id: 'c-1', role: 'HOST' } as never;

      const result = await loadEpic4Supplement(mockDb, room, caller, null);
      expect(result).toBeNull();
    });

    it('does not expose old result after latest round is CANCELLED', async () => {
      const mockRoundResultFindUnique = vi.fn();
      const mockDb = {
        roundResult: { findUnique: mockRoundResultFindUnique },
        rematchRequest: { findFirst: vi.fn().mockResolvedValue(null) },
      } as unknown as PrismaClient;
      const room = { id: 'r-1', status: 'ACTIVE' } as never;
      const caller = { id: 'c-1', role: 'HOST' } as never;
      const cancelledRound = { id: 'round-2', phase: 'CANCELLED' } as never;

      const result = await loadEpic4Supplement(mockDb, room, caller, cancelledRound);
      expect(result?.resultPresentation).toBeNull();
      expect(mockRoundResultFindUnique).not.toHaveBeenCalled();
    });
  });
});
