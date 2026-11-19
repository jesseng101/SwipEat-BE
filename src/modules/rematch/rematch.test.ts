// src/modules/rematch/rematch.test.ts
// Unit and mocked-transaction tests for Epic 4 Rematch (E4-T11 & E4-T12).

import type { Participant, PrismaClient, RematchRequest, Room, Round } from '@prisma/client';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';

import { createApp } from '../../app.js';
import { AppError } from '../../common/errors.js';
import { hashToken } from '../../lib/crypto.js';
import type { ContextStateDto } from '../context/context.types.js';
import { generateMasterDeck } from '../deck/deck.engine.js';
import { getIo } from '../lobby/lobby.gateway.js';
import { rematchEvents } from './rematch.events.js';
import { toRematchRequestDto } from './rematch.mapper.js';
import { declineRematchRequest, requestRematch, startRematch } from './rematch.service.js';
import { loadEpic4Supplement } from '../result/result.supplement.js';

vi.mock('../lobby/lobby.gateway.js', () => ({
  getIo: vi.fn(),
}));

const NOW = new Date('2026-11-17T12:00:00.000Z');
const FUTURE = new Date('2026-11-18T12:00:00.000Z');
const PAST = new Date('2026-11-16T12:00:00.000Z');

const HOST_TOKEN = 'host-secret-token';
const GUEST_TOKEN = 'guest-secret-token';

function makeRoom(over: Partial<Room> = {}): Room {
  return {
    id: 'room-1',
    roomCode: 'ABC123',
    refLat: 10.77,
    refLng: 106.68,
    refLabel: 'HCMUT',
    status: 'ACTIVE',
    maxParticipants: 10,
    createdAt: NOW,
    expiresAt: FUTURE,
    closedAt: null,
    stateVersion: 5,
    ...over,
  };
}

function makeParticipant(over: Partial<Participant> = {}): Participant {
  return {
    id: 'part-host',
    roomId: 'room-1',
    nickname: 'Host',
    normalizedNickname: 'host',
    role: 'HOST',
    connectionStatus: 'CONNECTED',
    sessionTokenHash: hashToken(HOST_TOKEN),
    joinedAt: NOW,
    lastSeenAt: NOW,
    disconnectedAt: null,
    ...over,
  };
}

function makeRound(over: Partial<Round> = {}): Round {
  return {
    id: 'round-1',
    roomId: 'room-1',
    roundNo: 1,
    phase: 'RESOLVED',
    startedAt: NOW,
    excludedPlaceIds: [],
    lastNoMatchFingerprint: null,
    includedLockedAt: NOW,
    previousRoundId: null,
    ...over,
  };
}

function makeRematchReq(over: Partial<RematchRequest> = {}): RematchRequest {
  return {
    id: 'req-1',
    roundId: 'round-1',
    requestedByParticipantId: 'part-guest',
    status: 'PENDING',
    createdAt: NOW,
    decidedAt: null,
    decidedByParticipantId: null,
    ...over,
  };
}

function makeContextState(
  round: Round,
  participants: Participant[],
  roomStateVersion = 0,
): ContextStateDto {
  return {
    round: {
      roundId: round.id,
      roundNo: round.roundNo,
      phase: round.phase,
      startedAt: round.startedAt.toISOString(),
      previousRoundId: round.previousRoundId,
      roomStateVersion,
    },
    me: {
      participantId: participants[0]!.id,
      role: participants[0]!.role,
      inRound: true,
      participation: 'ROSTER',
      waitingReason: null,
    },
    status: {
      round: {
        roundId: round.id,
        roundNo: round.roundNo,
        phase: round.phase,
        startedAt: round.startedAt.toISOString(),
        previousRoundId: round.previousRoundId,
        roomStateVersion,
      },
      participants: participants.map((p) => ({
        participantId: p.id,
        nickname: p.nickname,
        role: p.role,
        criteriaStatus: 'NOT_STARTED',
        connectionStatus: p.connectionStatus,
      })),
      totalCount: participants.length,
      submittedCount: 0,
      pendingCount: participants.length,
      canGenerate: false,
      requiresConfirmation: false,
      blockingReason: 'NOT_ENOUGH_SUBMISSIONS',
    },
    myCriteria: null,
    deck: null,
  };
}

interface MockDbState {
  room: Room;
  participants: Participant[];
  rounds: Round[];
  rematchRequests: RematchRequest[];
  priorDeckPlaces?: { id: string; placeId: string; rank: number }[];
  roundParticipantCreateManyCalls: unknown[];
}

function createMockPrisma(state: MockDbState) {
  const tx = {
    $queryRaw: vi.fn().mockResolvedValue([]),
    room: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) =>
        state.room.id === where.id ? { ...state.room } : null,
      ),
      update: vi.fn(async () => {
        state.room = { ...state.room, stateVersion: state.room.stateVersion + 1 };
        return { stateVersion: state.room.stateVersion };
      }),
    },
    participant: {
      findUnique: vi.fn(
        async ({ where }: { where: { id?: string; sessionTokenHash?: string } }) => {
          const found = state.participants.find(
            (p) =>
              (where.id && p.id === where.id) ||
              (where.sessionTokenHash && p.sessionTokenHash === where.sessionTokenHash),
          );
          return found ? { ...found, room: { ...state.room } } : null;
        },
      ),
      findMany: vi.fn(async () => [...state.participants]),
    },
    round: {
      findFirst: vi.fn(async () => {
        const sorted = [...state.rounds].sort((a, b) => b.roundNo - a.roundNo);
        return sorted[0] ? { ...sorted[0] } : null;
      }),
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => {
        const found = state.rounds.find((r) => r.id === where.id);
        return found ? { ...found } : null;
      }),
      create: vi.fn(async ({ data }: { data: Partial<Round> }) => {
        const created: Round = {
          id: `round-${state.rounds.length + 1}`,
          roomId: data.roomId!,
          roundNo: data.roundNo!,
          phase: data.phase ?? 'COLLECTING',
          startedAt: NOW,
          excludedPlaceIds: data.excludedPlaceIds ?? [],
          lastNoMatchFingerprint: null,
          includedLockedAt: null,
          previousRoundId: data.previousRoundId ?? null,
        };
        state.rounds.push(created);
        return { ...created };
      }),
    },
    roundParticipant: {
      createMany: vi.fn(async (args: unknown) => {
        state.roundParticipantCreateManyCalls.push(args);
        return { count: state.participants.length };
      }),
    },
    masterDeck: {
      findUnique: vi.fn(async ({ where }: { where: { roundId: string } }) => {
        if (!state.priorDeckPlaces) return null;
        return {
          id: 'deck-1',
          roundId: where.roundId,
          places: state.priorDeckPlaces.map((p) => ({ placeId: p.placeId })),
        };
      }),
    },
    rematchRequest: {
      findFirst: vi.fn(async ({ where }: { where: { roundId: string } }) => {
        const matching = state.rematchRequests
          .filter((r) => r.roundId === where.roundId)
          .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
        return matching[0] ? { ...matching[0] } : null;
      }),
      create: vi.fn(async ({ data }: { data: Partial<RematchRequest> }) => {
        const created: RematchRequest = {
          id: `req-${state.rematchRequests.length + 1}`,
          roundId: data.roundId!,
          requestedByParticipantId: data.requestedByParticipantId ?? null,
          status: data.status ?? 'PENDING',
          createdAt: NOW,
          decidedAt: null,
          decidedByParticipantId: null,
        };
        state.rematchRequests.push(created);
        return { ...created };
      }),
      update: vi.fn(
        async ({ where, data }: { where: { id: string }; data: Partial<RematchRequest> }) => {
          const idx = state.rematchRequests.findIndex((r) => r.id === where.id);
          const updated = { ...state.rematchRequests[idx]!, ...data };
          state.rematchRequests[idx] = updated;
          return { ...updated };
        },
      ),
      updateMany: vi.fn(
        async ({
          where,
          data,
        }: {
          where: { roundId: string; status: string };
          data: Partial<RematchRequest>;
        }) => {
          let count = 0;
          state.rematchRequests = state.rematchRequests.map((r) => {
            if (r.roundId === where.roundId && r.status === where.status) {
              count += 1;
              return { ...r, ...data };
            }
            return r;
          });
          return { count };
        },
      ),
    },
  };

  const client = {
    participant: tx.participant,
    $transaction: vi.fn(async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx)),
  } as unknown as PrismaClient;

  return { client, tx };
}

function threeParticipants(): Participant[] {
  return [
    makeParticipant({
      id: 'part-host',
      role: 'HOST',
      nickname: 'Host',
      normalizedNickname: 'host',
    }),
    makeParticipant({
      id: 'part-guest',
      role: 'GUEST',
      nickname: 'Guest1',
      normalizedNickname: 'guest1',
      sessionTokenHash: hashToken(GUEST_TOKEN),
    }),
    makeParticipant({
      id: 'part-guest-2',
      role: 'GUEST',
      nickname: 'Guest2',
      normalizedNickname: 'guest2',
      sessionTokenHash: hashToken('guest2-token'),
    }),
  ];
}

describe('E4-T11: requestRematch & declineRematchRequest', () => {
  it('allows any current member to request rematch on RESOLVED round (201, version bump, event)', async () => {
    const state: MockDbState = {
      room: makeRoom({ stateVersion: 10 }),
      participants: threeParticipants(),
      rounds: [makeRound({ phase: 'RESOLVED' })],
      rematchRequests: [],
      roundParticipantCreateManyCalls: [],
    };
    const { client } = createMockPrisma(state);
    const emitRequested = vi.fn();

    const res = await requestRematch('ABC123', GUEST_TOKEN, {
      prismaClient: client,
      now: () => NOW,
      emitRequested,
    });

    expect(res.httpStatus).toBe(201);
    expect(res.body).toEqual({
      rematchRequest: {
        requestId: 'req-1',
        roundId: 'round-1',
        status: 'PENDING',
        requestedByParticipantId: 'part-guest',
        createdAt: NOW.toISOString(),
        decidedAt: null,
      },
      roomStateVersion: 11,
    });
    expect(emitRequested).toHaveBeenCalledTimes(1);
    expect(emitRequested).toHaveBeenCalledWith('room-1', {
      roundId: 'round-1',
      roomStateVersion: 11,
      requestId: 'req-1',
      requestedByParticipantId: 'part-guest',
    });
  });

  it('works on NO_POSITIVE and returns 200 without version bump or event when PENDING already exists', async () => {
    const state: MockDbState = {
      room: makeRoom({ stateVersion: 12 }),
      participants: threeParticipants(),
      rounds: [makeRound({ phase: 'NO_POSITIVE' })],
      rematchRequests: [makeRematchReq({ status: 'PENDING' })],
      roundParticipantCreateManyCalls: [],
    };
    const { client } = createMockPrisma(state);
    const emitRequested = vi.fn();

    const res = await requestRematch('ABC123', HOST_TOKEN, {
      prismaClient: client,
      now: () => NOW,
      emitRequested,
    });

    expect(res.httpStatus).toBe(200);
    expect(res.body.roomStateVersion).toBe(12);
    expect(res.body.rematchRequest.status).toBe('PENDING');
    expect(emitRequested).not.toHaveBeenCalled();
  });

  it('rejects request with 409 REMATCH_ALREADY_DECLINED if prior request was DECLINED', async () => {
    const state: MockDbState = {
      room: makeRoom(),
      participants: threeParticipants(),
      rounds: [makeRound({ phase: 'RESOLVED' })],
      rematchRequests: [makeRematchReq({ status: 'DECLINED', decidedAt: NOW })],
      roundParticipantCreateManyCalls: [],
    };
    const { client } = createMockPrisma(state);

    await expect(
      requestRematch('ABC123', GUEST_TOKEN, { prismaClient: client, now: () => NOW }),
    ).rejects.toMatchObject({ code: 'REMATCH_ALREADY_DECLINED', httpStatus: 409 });
  });

  it('rejects request with 409 INVALID_PHASE on VOTING, COLLECTING, CANCELLED', async () => {
    for (const phase of ['VOTING', 'COLLECTING', 'CANCELLED'] as const) {
      const state: MockDbState = {
        room: makeRoom(),
        participants: threeParticipants(),
        rounds: [makeRound({ phase })],
        rematchRequests: [],
        roundParticipantCreateManyCalls: [],
      };
      const { client } = createMockPrisma(state);
      await expect(
        requestRematch('ABC123', GUEST_TOKEN, { prismaClient: client, now: () => NOW }),
      ).rejects.toMatchObject({ code: 'INVALID_PHASE', httpStatus: 409 });
    }
  });

  it('current Host declines PENDING request: stores decidedAt/decidedBy, bumps version, emits rematch:declined (nullable requester)', async () => {
    const state: MockDbState = {
      room: makeRoom({ stateVersion: 7 }),
      participants: threeParticipants(),
      rounds: [makeRound({ phase: 'RESOLVED' })],
      rematchRequests: [makeRematchReq({ status: 'PENDING', requestedByParticipantId: null })],
      roundParticipantCreateManyCalls: [],
    };
    const { client } = createMockPrisma(state);
    const emitDeclined = vi.fn();

    const res = await declineRematchRequest('ABC123', HOST_TOKEN, {
      prismaClient: client,
      now: () => NOW,
      emitDeclined,
    });

    expect(res.httpStatus).toBe(200);
    expect(res.body).toEqual({
      rematchRequest: {
        requestId: 'req-1',
        roundId: 'round-1',
        status: 'DECLINED',
        requestedByParticipantId: null,
        createdAt: NOW.toISOString(),
        decidedAt: NOW.toISOString(),
      },
      roomStateVersion: 8,
    });
    expect(state.rematchRequests[0]!.decidedByParticipantId).toBe('part-host');
    expect(emitDeclined).toHaveBeenCalledTimes(1);
    expect(emitDeclined).toHaveBeenCalledWith('room-1', {
      roundId: 'round-1',
      roomStateVersion: 8,
      requestId: 'req-1',
      requestedByParticipantId: null,
    });
  });

  it('decline replay returns 200 with no version bump or event; absent/accepted throws NO_OPEN_REMATCH_REQUEST', async () => {
    const declinedState: MockDbState = {
      room: makeRoom({ stateVersion: 8 }),
      participants: threeParticipants(),
      rounds: [makeRound({ phase: 'RESOLVED' })],
      rematchRequests: [makeRematchReq({ status: 'DECLINED', decidedAt: NOW })],
      roundParticipantCreateManyCalls: [],
    };
    const emitDeclined = vi.fn();
    const replay = await declineRematchRequest('ABC123', HOST_TOKEN, {
      prismaClient: createMockPrisma(declinedState).client,
      now: () => NOW,
      emitDeclined,
    });
    expect(replay.httpStatus).toBe(200);
    expect(replay.body.roomStateVersion).toBe(8);
    expect(emitDeclined).not.toHaveBeenCalled();

    for (const reqs of [[], [makeRematchReq({ status: 'ACCEPTED', decidedAt: NOW })]]) {
      const emptyState: MockDbState = {
        room: makeRoom(),
        participants: threeParticipants(),
        rounds: [makeRound({ phase: 'RESOLVED' })],
        rematchRequests: reqs,
        roundParticipantCreateManyCalls: [],
      };
      await expect(
        declineRematchRequest('ABC123', HOST_TOKEN, {
          prismaClient: createMockPrisma(emptyState).client,
          now: () => NOW,
        }),
      ).rejects.toMatchObject({ code: 'NO_OPEN_REMATCH_REQUEST', httpStatus: 409 });
    }
  });

  it('former Host after transfer gets 403 NOT_HOST on decline; new Host succeeds', async () => {
    const transferred = threeParticipants().map((p) => {
      if (p.id === 'part-host') return { ...p, role: 'GUEST' as const };
      if (p.id === 'part-guest') return { ...p, role: 'HOST' as const };
      return p;
    });
    const state: MockDbState = {
      room: makeRoom(),
      participants: transferred,
      rounds: [makeRound({ phase: 'RESOLVED' })],
      rematchRequests: [
        makeRematchReq({ status: 'PENDING', requestedByParticipantId: 'part-guest-2' }),
      ],
      roundParticipantCreateManyCalls: [],
    };
    const { client } = createMockPrisma(state);

    await expect(
      declineRematchRequest('ABC123', HOST_TOKEN, { prismaClient: client, now: () => NOW }),
    ).rejects.toMatchObject({ code: 'NOT_HOST', httpStatus: 403 });

    const ok = await declineRematchRequest('ABC123', GUEST_TOKEN, {
      prismaClient: client,
      now: () => NOW,
      emitDeclined: vi.fn(),
    });
    expect(ok.body.rematchRequest.status).toBe('DECLINED');
  });
});

describe('E4-T12: startRematch', () => {
  it('refuses to start without a locked prior deck instead of dropping the BR-24 exclusions', async () => {
    const participants = threeParticipants();
    const state: MockDbState = {
      room: makeRoom({ stateVersion: 10 }),
      participants,
      rounds: [makeRound({ id: 'round-1', roundNo: 1, phase: 'RESOLVED' })],
      rematchRequests: [],
      priorDeckPlaces: [],
      roundParticipantCreateManyCalls: [],
    };
    const { client } = createMockPrisma(state);
    const emitContextStarted = vi.fn();

    await expect(
      startRematch(
        'ABC123',
        HOST_TOKEN,
        { confirm: true },
        { prismaClient: client, now: () => NOW, emitContextStarted },
      ),
    ).rejects.toMatchObject({ code: 'INTERNAL_ERROR', httpStatus: 500 });

    expect(state.rounds).toHaveLength(1);
    expect(emitContextStarted).not.toHaveBeenCalled();
  });

  it('creates COLLECTING roundNo+1 with previousRoundId, actual DeckPlace.placeId exclusions (not UUIDs), accepts PENDING request, emits context:started once', async () => {
    const participants = threeParticipants();
    const state: MockDbState = {
      room: makeRoom({ stateVersion: 10 }),
      participants,
      rounds: [
        makeRound({ id: 'round-1', roundNo: 1, phase: 'RESOLVED', excludedPlaceIds: ['old-r0'] }),
      ],
      rematchRequests: [makeRematchReq({ status: 'PENDING' })],
      priorDeckPlaces: [
        { id: 'uuid-deck-place-1', placeId: 'seed-hcmut1-001', rank: 1 },
        { id: 'uuid-deck-place-2', placeId: 'seed-hcmut1-002', rank: 2 },
      ],
      roundParticipantCreateManyCalls: [],
    };
    const { client } = createMockPrisma(state);
    const emitContextStarted = vi.fn();

    const res = await startRematch(
      'ABC123',
      HOST_TOKEN,
      { confirm: true },
      {
        prismaClient: client,
        now: () => NOW,
        loadState: async (r, _c, round) => makeContextState(round!, participants, r.stateVersion),
        emitContextStarted,
      },
    );

    expect(res.httpStatus).toBe(201);
    expect(res.state.round).toEqual({
      roundId: 'round-2',
      roundNo: 2,
      phase: 'COLLECTING',
      startedAt: NOW.toISOString(),
      previousRoundId: 'round-1',
      roomStateVersion: 11,
    });
    expect(state.rounds[1]!.excludedPlaceIds).toEqual(['seed-hcmut1-001', 'seed-hcmut1-002']);
    expect(state.rounds[1]!.excludedPlaceIds).not.toContain('uuid-deck-place-1');
    expect(state.rounds[1]!.excludedPlaceIds).not.toContain('old-r0');
    expect(state.rematchRequests[0]!.status).toBe('ACCEPTED');
    expect(state.rematchRequests[0]!.decidedByParticipantId).toBe('part-host');
    expect(state.roundParticipantCreateManyCalls).toHaveLength(1);
    expect(emitContextStarted).toHaveBeenCalledTimes(1);
    expect(emitContextStarted).toHaveBeenCalledWith('room-1', res.state.status);
  });

  it('supports 1 and 20 exclusion sizes and third round excludes only immediate prior deck', async () => {
    const twentyPlaces = Array.from({ length: 20 }, (_, i) => ({
      id: `dp-uuid-${i + 1}`,
      placeId: `seed-place-${i + 1}`,
      rank: i + 1,
    }));
    const participants = threeParticipants();
    const state: MockDbState = {
      room: makeRoom({ stateVersion: 1 }),
      participants,
      rounds: [
        makeRound({
          id: 'round-2',
          roundNo: 2,
          phase: 'NO_POSITIVE',
          previousRoundId: 'round-1',
          excludedPlaceIds: ['seed-round1-only'],
        }),
      ],
      rematchRequests: [],
      priorDeckPlaces: twentyPlaces,
      roundParticipantCreateManyCalls: [],
    };
    const { client } = createMockPrisma(state);

    const res = await startRematch(
      'ABC123',
      HOST_TOKEN,
      { confirm: true },
      {
        prismaClient: client,
        now: () => NOW,
        loadState: async (r, _c, round) => makeContextState(round!, participants, r.stateVersion),
        emitContextStarted: vi.fn(),
      },
    );

    expect(res.httpStatus).toBe(201);
    expect(state.rounds[1]!.roundNo).toBe(3);
    expect(state.rounds[1]!.excludedPlaceIds).toHaveLength(20);
    expect(state.rounds[1]!.excludedPlaceIds).not.toContain('seed-round1-only');
  });

  it('allows Host direct start after DECLINED request without overwriting DECLINED status', async () => {
    const participants = threeParticipants();
    const state: MockDbState = {
      room: makeRoom({ stateVersion: 3 }),
      participants,
      rounds: [makeRound({ phase: 'RESOLVED' })],
      rematchRequests: [makeRematchReq({ status: 'DECLINED', decidedAt: NOW })],
      priorDeckPlaces: [{ id: 'dp-1', placeId: 'seed-1', rank: 1 }],
      roundParticipantCreateManyCalls: [],
    };
    const { client } = createMockPrisma(state);

    const res = await startRematch(
      'ABC123',
      HOST_TOKEN,
      { confirm: true },
      {
        prismaClient: client,
        now: () => NOW,
        loadState: async (r, _c, round) => makeContextState(round!, participants, r.stateVersion),
        emitContextStarted: vi.fn(),
      },
    );

    expect(res.httpStatus).toBe(201);
    expect(state.rematchRequests[0]!.status).toBe('DECLINED');
  });

  it('returns 200 idempotently on second Host start tab without creating round, bumping version, or emitting', async () => {
    const participants = threeParticipants();
    const state: MockDbState = {
      room: makeRoom({ stateVersion: 11 }),
      participants,
      rounds: [
        makeRound({ id: 'round-1', roundNo: 1, phase: 'RESOLVED' }),
        makeRound({ id: 'round-2', roundNo: 2, phase: 'COLLECTING', previousRoundId: 'round-1' }),
      ],
      rematchRequests: [],
      roundParticipantCreateManyCalls: [],
    };
    const { client } = createMockPrisma(state);
    const emitContextStarted = vi.fn();

    const res = await startRematch(
      'ABC123',
      HOST_TOKEN,
      { confirm: true },
      {
        prismaClient: client,
        now: () => NOW,
        loadState: async (r, _c, round) => makeContextState(round!, participants, r.stateVersion),
        emitContextStarted,
      },
    );

    expect(res.httpStatus).toBe(200);
    expect(state.rounds).toHaveLength(2);
    expect(res.state.round?.roomStateVersion).toBe(11);
    expect(emitContextStarted).not.toHaveBeenCalled();
  });

  it('never treats CANCELLED as rematch and validates confirm + >= 3 boundary + room expiry/closure', async () => {
    const cancelledState: MockDbState = {
      room: makeRoom(),
      participants: threeParticipants(),
      rounds: [makeRound({ phase: 'CANCELLED' })],
      rematchRequests: [],
      roundParticipantCreateManyCalls: [],
    };
    await expect(
      startRematch(
        'ABC123',
        HOST_TOKEN,
        { confirm: true },
        { prismaClient: createMockPrisma(cancelledState).client, now: () => NOW },
      ),
    ).rejects.toMatchObject({ code: 'INVALID_PHASE', httpStatus: 409 });

    const unconfirmedState: MockDbState = {
      room: makeRoom(),
      participants: threeParticipants(),
      rounds: [makeRound({ phase: 'RESOLVED' })],
      rematchRequests: [],
      roundParticipantCreateManyCalls: [],
    };
    await expect(
      startRematch(
        'ABC123',
        HOST_TOKEN,
        {},
        { prismaClient: createMockPrisma(unconfirmedState).client, now: () => NOW },
      ),
    ).rejects.toMatchObject({ code: 'CONFIRMATION_REQUIRED', httpStatus: 409 });
    await expect(
      startRematch(
        'ABC123',
        HOST_TOKEN,
        { confirm: 'yes' },
        { prismaClient: createMockPrisma(unconfirmedState).client, now: () => NOW },
      ),
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR', httpStatus: 400 });

    const twoMembersState: MockDbState = {
      room: makeRoom(),
      participants: threeParticipants().slice(0, 2),
      rounds: [makeRound({ phase: 'RESOLVED' })],
      rematchRequests: [],
      roundParticipantCreateManyCalls: [],
    };
    await expect(
      startRematch(
        'ABC123',
        HOST_TOKEN,
        { confirm: true },
        { prismaClient: createMockPrisma(twoMembersState).client, now: () => NOW },
      ),
    ).rejects.toMatchObject({ code: 'NOT_ENOUGH_PARTICIPANTS', httpStatus: 409 });

    const expiredState: MockDbState = {
      room: makeRoom({ expiresAt: PAST }),
      participants: threeParticipants(),
      rounds: [makeRound({ phase: 'RESOLVED' })],
      rematchRequests: [],
      roundParticipantCreateManyCalls: [],
    };
    await expect(
      startRematch(
        'ABC123',
        HOST_TOKEN,
        { confirm: true },
        { prismaClient: createMockPrisma(expiredState).client, now: () => NOW },
      ),
    ).rejects.toMatchObject({ code: 'ROOM_EXPIRED', httpStatus: 410 });
  });

  it('exhausted deck after rematch exclusion transitions honestly to NO_MATCH preserving constraints', () => {
    const result = generateMasterDeck({
      referencePoint: { latitude: 10.77, longitude: 106.68 },
      excludedPlaceIds: ['p-1', 'p-2'],
      criteria: [
        { radiusKm: 5, budget: 'BUDGET', cuisines: [], dietary: ['VEGAN'], allergies: [] },
        { radiusKm: 5, budget: 'BUDGET', cuisines: [], dietary: [], allergies: [] },
        { radiusKm: 5, budget: 'BUDGET', cuisines: [], dietary: [], allergies: [] },
      ],
      places: [
        {
          placeId: 'p-1',
          name: 'Only Place 1',
          photoUrl: '/a.jpg',
          address: 'A',
          latitude: 10.77,
          longitude: 106.68,
          cuisineTags: ['VIETNAMESE'],
          priceLevel: 'BUDGET',
          typicalPriceVnd: 45000,
          rating: 4.5,
          menuPreview: 'x',
          menuUrl: null,
          dietarySupportTags: ['VEGAN'],
          allergenAccommodationTags: [],
          metadataSource: 'TEAM_SEED',
        },
        {
          placeId: 'p-2',
          name: 'Only Place 2',
          photoUrl: '/b.jpg',
          address: 'B',
          latitude: 10.77,
          longitude: 106.68,
          cuisineTags: ['VIETNAMESE'],
          priceLevel: 'BUDGET',
          typicalPriceVnd: 45000,
          rating: 4.5,
          menuPreview: 'y',
          menuUrl: null,
          dietarySupportTags: ['VEGAN'],
          allergenAccommodationTags: [],
          metadataSource: 'TEAM_SEED',
        },
      ],
    });

    expect(result).toEqual({ outcome: 'NO_MATCH', effectiveRadiusKm: 5 });
  });

  it('toRematchRequestDto uses strict allowlist and rematchEvents swallows getIo errors', () => {
    const dto = toRematchRequestDto(makeRematchReq({ decidedByParticipantId: 'secret-decider' }));
    expect(Object.keys(dto).sort()).toEqual([
      'createdAt',
      'decidedAt',
      'requestId',
      'requestedByParticipantId',
      'roundId',
      'status',
    ]);
    expect((dto as unknown as Record<string, unknown>).decidedByParticipantId).toBeUndefined();

    vi.mocked(getIo).mockImplementation(() => {
      throw new AppError('INTERNAL_ERROR', 500, 'not initialized');
    });
    expect(() =>
      rematchEvents.requested('room-1', {
        roundId: 'r1',
        roomStateVersion: 1,
        requestId: 'req-1',
        requestedByParticipantId: 'p1',
      }),
    ).not.toThrow();
    expect(() =>
      rematchEvents.declined('room-1', {
        roundId: 'r1',
        roomStateVersion: 2,
        requestId: 'req-1',
        requestedByParticipantId: null,
      }),
    ).not.toThrow();
  });

  it('rejects confirm:false with 400 VALIDATION_ERROR on RESOLVED and before COLLECTING rematch replay', async () => {
    const participants = threeParticipants();
    const resolvedState: MockDbState = {
      room: makeRoom(),
      participants,
      rounds: [makeRound({ phase: 'RESOLVED' })],
      rematchRequests: [],
      roundParticipantCreateManyCalls: [],
    };
    await expect(
      startRematch(
        'ABC123',
        HOST_TOKEN,
        { confirm: false },
        { prismaClient: createMockPrisma(resolvedState).client, now: () => NOW },
      ),
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR', httpStatus: 400 });

    const replayState: MockDbState = {
      room: makeRoom(),
      participants,
      rounds: [
        makeRound({ id: 'round-1', roundNo: 1, phase: 'RESOLVED' }),
        makeRound({ id: 'round-2', roundNo: 2, phase: 'COLLECTING', previousRoundId: 'round-1' }),
      ],
      rematchRequests: [],
      roundParticipantCreateManyCalls: [],
    };
    await expect(
      startRematch(
        'ABC123',
        HOST_TOKEN,
        { confirm: false },
        { prismaClient: createMockPrisma(replayState).client, now: () => NOW },
      ),
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR', httpStatus: 400 });

    await expect(
      startRematch(
        'ABC123',
        HOST_TOKEN,
        {},
        { prismaClient: createMockPrisma(replayState).client, now: () => NOW },
      ),
    ).rejects.toMatchObject({ code: 'CONFIRMATION_REQUIRED', httpStatus: 409 });
  });

  it('loadEpic4Supplement exposes PENDING, DECLINED, ACCEPTED and nullable requester without leaking decidedBy', async () => {
    const room = { id: 'room-1', status: 'ACTIVE' } as never;
    const guest = { id: 'part-2', role: 'GUEST' } as never;
    const dbWith = (req: unknown, onWhere?: (roundId: string) => void) =>
      ({
        roundResult: { findUnique: vi.fn(async () => null) },
        deckPlace: { findMany: vi.fn(async () => []) },
        rematchRequest: {
          findFirst: vi.fn(async ({ where }: { where: { roundId: string } }) => {
            onWhere?.(where.roundId);
            return req;
          }),
        },
      }) as unknown as PrismaClient;

    const pending = await loadEpic4Supplement(
      dbWith(makeRematchReq({ status: 'PENDING', requestedByParticipantId: null })),
      room,
      guest,
      makeRound({ phase: 'RESOLVED' }),
    );
    expect(pending?.rematchRequest).toEqual({
      requestId: 'req-1',
      roundId: 'round-1',
      status: 'PENDING',
      requestedByParticipantId: null,
      createdAt: NOW.toISOString(),
      decidedAt: null,
    });

    // A COLLECTING rematch keeps showing how the finished round ended.
    let askedRoundId = '';
    const collectingRematch = makeRound({
      id: 'round-2',
      roundNo: 2,
      phase: 'COLLECTING',
      previousRoundId: 'round-1',
    });
    const accepted = await loadEpic4Supplement(
      dbWith(
        makeRematchReq({ status: 'ACCEPTED', decidedAt: NOW, decidedByParticipantId: 'part-host' }),
        (id) => (askedRoundId = id),
      ),
      room,
      guest,
      collectingRematch,
    );
    expect(askedRoundId).toBe('round-1');
    expect(accepted?.rematchRequest?.status).toBe('ACCEPTED');
    expect(
      (accepted?.rematchRequest as unknown as Record<string, unknown>).decidedByParticipantId,
    ).toBeUndefined();
  });

  it('route-level Express errorHandler catches rejected AppErrors on rematch routes', async () => {
    const app = createApp();

    const r1 = await request(app).post('/api/v1/rooms/ABC123/rematch/request');
    expect(r1.status).toBe(401);
    expect(r1.body.error.code).toBe('INVALID_SESSION');

    const r2 = await request(app).post('/api/v1/rooms/ABC123/rematch/request/decline');
    expect(r2.status).toBe(401);
    expect(r2.body.error.code).toBe('INVALID_SESSION');

    const r3 = await request(app)
      .post('/api/v1/rooms/INVALID!/rematch/start')
      .set('Authorization', 'Bearer some-token')
      .send({ confirm: true });
    expect(r3.status).toBe(400);
    expect(r3.body.error.code).toBe('INVALID_ROOM_CODE');
  });
});
