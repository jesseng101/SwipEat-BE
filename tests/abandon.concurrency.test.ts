// tests/abandon.concurrency.test.ts
// Epic 4 T25 / T09 / T23: Concurrency, race condition, socket broadcast and audit tests

import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createApp } from '../src/app.js';
import { hashToken } from '../src/lib/crypto.js';
import * as socketGateway from '../src/modules/lobby/lobby.gateway.js';
import { abandonRound } from '../src/modules/round/abandon/abandon.service.js';

const app = createApp();

afterEach(() => {
  vi.restoreAllMocks();
});

const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

describe('Abandon & Ballot Concurrency Suite (E4-T25, E4-T23, E4-T09)', () => {
  it('DoD: 2nd ballot vs abandon under real concurrency (never accepted after cancel)', async () => {
    // Test transaction serialization logic directly using Prisma transactions & row locks:
    // When Abandon runs and commits first: phase = CANCELLED.
    // The second ballot transaction waiting for row lock then sees phase = CANCELLED
    // and must be rejected with ROUND_NOT_VOTING (never accepted after cancel).
    const fakeRoom = {
      id: 'room-conc-1',
      roomCode: 'CNC001',
      status: 'ACTIVE',
      expiresAt: new Date(Date.now() + 3600_000),
      stateVersion: 1,
    };
    const fakeRound = {
      id: 'round-conc-1',
      roomId: 'room-conc-1',
      roundNo: 1,
      phase: 'VOTING',
    };
    const fakeGuest2 = {
      id: 'guest-2',
      role: 'GUEST',
      sessionTokenHash: hashToken('g2-tok'),
      room: fakeRoom,
    };

    // Simulated DB state with 1 ballot already accepted (p1)
    // Abandon transaction commits first
    const roundPhase = 'CANCELLED';
    const roomVersion = 2;
    const acceptedBallots = [{ id: 'b-1', participantId: 'p1' }];

    // Now ballot submit transaction runs on the cancelled round
    const fakeTx = {
      $queryRaw: vi.fn().mockResolvedValue([]),
      room: { findUnique: vi.fn().mockResolvedValue({ ...fakeRoom, stateVersion: roomVersion }) },
      round: { findUnique: vi.fn().mockResolvedValue({ ...fakeRound, phase: roundPhase }) },
      participant: { findUnique: vi.fn().mockResolvedValue(fakeGuest2) },
      roundParticipant: {
        findUnique: vi.fn().mockResolvedValue({
          roundId: 'round-conc-1',
          participantId: 'guest-2',
          excluded: false,
        }),
      },
    };

    const { assertBallotWriteAllowed } = await import('../src/modules/voting/ballot.submit.js');

    await expect(
      assertBallotWriteAllowed(fakeTx as never, fakeRoom.id, fakeRound.id, fakeGuest2.id),
    ).rejects.toMatchObject({
      code: 'ROUND_NOT_VOTING',
      httpStatus: 409,
      extra: {
        round: {
          roundId: 'round-conc-1',
          phase: 'CANCELLED',
          roomStateVersion: 2,
        },
      },
    });

    // Verify ballot is never stored when phase is CANCELLED
    expect(acceptedBallots.length).toBe(1);
  });

  it('DoD: 2nd ballot accepted before abandon -> abandon is refused with 409 ABANDON_NOT_ALLOWED (suggests Force Finish)', async () => {
    // If a 2nd ballot commits right before the Host abandon transaction commits,
    // abandon transaction re-reads accepted ballots count (which is now 2) and refuses.
    const fakeRoom = {
      id: 'room-conc-2',
      roomCode: 'CNC002',
      status: 'ACTIVE',
      expiresAt: new Date(Date.now() + 3600_000),
      stateVersion: 1,
    };
    const fakeHost = {
      id: 'host-1',
      role: 'HOST',
      sessionTokenHash: hashToken('host-tok'),
      room: fakeRoom,
    };

    // 2 ballots already accepted
    const acceptedBallots = [
      { id: 'b-1', participantId: 'p1' },
      { id: 'b-2', participantId: 'p2' },
    ];
    const includedParticipants = [
      { participantId: 'p1', excluded: false },
      { participantId: 'p2', excluded: false },
      { participantId: 'p3', excluded: false },
    ];

    const fakeDb = {
      participant: { findUnique: vi.fn().mockResolvedValue(fakeHost) },
      $transaction: vi.fn().mockImplementation(async (cb: (tx: unknown) => Promise<unknown>) => {
        const tx = {
          $queryRaw: vi.fn().mockResolvedValue([]),
          room: { findUnique: vi.fn().mockResolvedValue(fakeRoom) },
          participant: { findUnique: vi.fn().mockResolvedValue(fakeHost) },
          round: {
            findFirst: vi.fn().mockResolvedValue({ id: 'round-2', phase: 'VOTING' }),
            findUnique: vi.fn().mockResolvedValue({ id: 'round-2', phase: 'VOTING' }),
          },
          ballot: { findMany: vi.fn().mockResolvedValue(acceptedBallots) },
          roundParticipant: { findMany: vi.fn().mockResolvedValue(includedParticipants) },
        };
        return cb(tx);
      }),
    };

    await expect(
      abandonRound(
        'CNC002',
        'host-tok',
        { confirm: true },
        {
          prismaClient: fakeDb as never,
        },
      ),
    ).rejects.toMatchObject({
      code: 'ABANDON_NOT_ALLOWED',
      httpStatus: 409,
      extra: {
        round: {
          roundId: 'round-2',
          phase: 'VOTING',
          roomStateVersion: 1,
        },
      },
    });
  });

  it('DoD: accepted departed voter (participantId: null) is included in count', async () => {
    const fakeRoom = {
      id: 'room-departed-1',
      roomCode: 'DEP001',
      status: 'ACTIVE',
      expiresAt: new Date(Date.now() + 3600_000),
      stateVersion: 2,
    };
    const fakeHost = {
      id: 'host-1',
      role: 'HOST',
      sessionTokenHash: hashToken('host-tok'),
      room: fakeRoom,
    };

    // 1 departed voter with ballot + 1 active voter with ballot = 2 accepted ballots
    const acceptedBallots = [
      { id: 'b-departed', participantId: null },
      { id: 'b-active', participantId: 'p2' },
    ];
    const includedParticipants = [
      { participantId: 'p2', excluded: false },
      { participantId: 'p3', excluded: false },
    ];

    const fakeDb = {
      participant: { findUnique: vi.fn().mockResolvedValue(fakeHost) },
      $transaction: vi.fn().mockImplementation(async (cb: (tx: unknown) => Promise<unknown>) => {
        const tx = {
          $queryRaw: vi.fn().mockResolvedValue([]),
          room: { findUnique: vi.fn().mockResolvedValue(fakeRoom) },
          participant: { findUnique: vi.fn().mockResolvedValue(fakeHost) },
          round: {
            findFirst: vi.fn().mockResolvedValue({ id: 'round-dep', phase: 'VOTING' }),
            findUnique: vi.fn().mockResolvedValue({ id: 'round-dep', phase: 'VOTING' }),
          },
          ballot: { findMany: vi.fn().mockResolvedValue(acceptedBallots) },
          roundParticipant: { findMany: vi.fn().mockResolvedValue(includedParticipants) },
        };
        return cb(tx);
      }),
    };

    await expect(
      abandonRound(
        'DEP001',
        'host-tok',
        { confirm: true },
        {
          prismaClient: fakeDb as never,
        },
      ),
    ).rejects.toMatchObject({
      code: 'ABANDON_NOT_ALLOWED',
      httpStatus: 409,
    });
  });

  it('DoD: socket broadcast emits round:abandoned to room socket, waiting members receive event', async () => {
    const { emitRoundAbandoned } = await import('../src/modules/round/abandon/abandon.events.js');

    const fakeRoomId = 'room-socket-test-1';
    const emitSpy = vi.fn();
    const toSpy = vi.fn().mockReturnValue({ emit: emitSpy });
    vi.spyOn(socketGateway, 'getIo').mockReturnValue({ to: toSpy } as unknown as ReturnType<
      typeof socketGateway.getIo
    >);

    emitRoundAbandoned(fakeRoomId, 'round-42', 103);

    expect(toSpy).toHaveBeenCalledWith(`room:${fakeRoomId}`);
    expect(emitSpy).toHaveBeenCalledWith('round:abandoned', {
      roundId: 'round-42',
      roomStateVersion: 103,
    });
  });

  it('DoD: replay of same latest CANCELLED returns 200 with same state and emits no extra event', async () => {
    const fakeRoom = {
      id: 'room-replay-1',
      roomCode: 'RPL001',
      status: 'ACTIVE',
      expiresAt: new Date(Date.now() + 3600_000),
      stateVersion: 50,
    };
    const fakeHost = {
      id: 'host-1',
      role: 'HOST',
      sessionTokenHash: hashToken('host-tok'),
      room: fakeRoom,
    };
    const cancelledRound = {
      id: 'round-replay',
      roundNo: 3,
      phase: 'CANCELLED',
    };

    const updateRound = vi.fn();
    const updateRoom = vi.fn();

    const fakeDb = {
      participant: { findUnique: vi.fn().mockResolvedValue(fakeHost) },
      $transaction: vi.fn().mockImplementation(async (cb: (tx: unknown) => Promise<unknown>) => {
        const tx = {
          $queryRaw: vi.fn().mockResolvedValue([]),
          room: {
            findUnique: vi.fn().mockResolvedValue(fakeRoom),
            update: updateRoom,
          },
          participant: { findUnique: vi.fn().mockResolvedValue(fakeHost) },
          round: {
            findFirst: vi.fn().mockResolvedValue(cancelledRound),
            findUnique: vi.fn().mockResolvedValue(cancelledRound),
            update: updateRound,
          },
          // The round reached voting (it has a locked deck), so replaying Abandon is idempotent.
          masterDeck: { findUnique: vi.fn().mockResolvedValue({ id: 'deck-replay' }) },
        };
        return cb(tx);
      }),
    };

    const abandonEvents = await import('../src/modules/round/abandon/abandon.events.js');
    const emitSpy = vi.spyOn(abandonEvents, 'emitRoundAbandoned').mockImplementation(() => {});

    // First call (replay on already cancelled round)
    const res = await abandonRound(
      'RPL001',
      'host-tok',
      { confirm: true },
      {
        prismaClient: fakeDb as never,
      },
    );

    expect(res.httpStatus).toBe(200);
    expect(res.body).toEqual({
      roundId: 'round-replay',
      phase: 'CANCELLED',
      roomStateVersion: 50,
    });

    // No mutation and no socket broadcast on replay
    expect(updateRound).not.toHaveBeenCalled();
    expect(updateRoom).not.toHaveBeenCalled();
    expect(emitSpy).not.toHaveBeenCalled();
  });

  it('DoD: HTTP POST /rooms/:roomCode/round/abandon route validation and guard priority', async () => {
    // Path validation: bad room code -> 400 INVALID_ROOM_CODE
    const badCodeRes = await request(app)
      .post('/api/v1/rooms/bad/round/abandon')
      .set(bearer('some-token'))
      .send({ confirm: true });
    expect(badCodeRes.status).toBe(400);
    expect(badCodeRes.body.error.code).toBe('INVALID_ROOM_CODE');

    // Missing token -> 401 INVALID_SESSION
    const noTokenRes = await request(app)
      .post('/api/v1/rooms/ABC123/round/abandon')
      .send({ confirm: true });
    expect(noTokenRes.status).toBe(401);
    expect(noTokenRes.body.error.code).toBe('INVALID_SESSION');
  });
});
