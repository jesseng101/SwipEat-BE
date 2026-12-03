// src/modules/round/abandon/abandon.test.ts
// Unit tests for Abandon Voting (Epic 4 T25, AB#129)

import { beforeEach, describe, expect, it, vi } from 'vitest';

import * as abandonEvents from './abandon.events.js';
import { abandonRound } from './abandon.service.js';

const NOW = new Date('2026-11-17T12:00:00.000Z');
const FUTURE = new Date(NOW.getTime() + 3600_000);

function mockPrisma(options: {
  room?: Record<string, unknown> | null;
  participant?: unknown;
  caller?: unknown;
  latestRound?: unknown;
  round?: unknown;
  acceptedBallots?: unknown[];
  includedParticipants?: unknown[];
  roomStateVersion?: number;
  throwOnUpdate?: boolean;
  hasDeck?: boolean;
}) {
  const queryRaw = vi.fn().mockResolvedValue([]);
  const room = (options.room ?? {
    id: 'room-uuid-1',
    roomCode: 'ABC123',
    status: 'ACTIVE',
    expiresAt: FUTURE,
    stateVersion: options.roomStateVersion ?? 10,
  }) as Record<string, unknown> & { stateVersion?: number };

  const participant =
    options.participant !== undefined
      ? options.participant
      : {
          id: 'caller-uuid-1',
          role: 'HOST',
          sessionTokenHash: 'valid-hash',
          room,
        };

  const caller =
    options.caller !== undefined
      ? options.caller
      : {
          id: 'caller-uuid-1',
          role: 'HOST',
        };

  const round =
    options.round !== undefined
      ? options.round
      : {
          id: 'round-uuid-1',
          roundNo: 1,
          phase: 'VOTING',
        };

  const latestRound = options.latestRound !== undefined ? options.latestRound : round;

  const acceptedBallots = options.acceptedBallots ?? [];
  const includedParticipants = options.includedParticipants ?? [
    { participantId: 'p1', excluded: false },
    { participantId: 'p2', excluded: false },
  ];

  const updateRound = vi.fn().mockImplementation(() => {
    if (options.throwOnUpdate) throw new Error('DB write failed');
    return Promise.resolve({ ...round, phase: 'CANCELLED' });
  });

  const updateRoom = vi.fn().mockResolvedValue({
    stateVersion: (room.stateVersion ?? 10) + 1,
  });

  const tx = {
    $queryRaw: queryRaw,
    room: {
      findUnique: vi.fn().mockResolvedValue(room),
      update: updateRoom,
    },
    participant: {
      findUnique: vi.fn().mockResolvedValue(caller),
    },
    round: {
      findFirst: vi.fn().mockResolvedValue(latestRound),
      findUnique: vi.fn().mockResolvedValue(round),
      update: updateRound,
    },
    ballot: {
      findMany: vi.fn().mockResolvedValue(acceptedBallots),
    },
    roundParticipant: {
      findMany: vi.fn().mockResolvedValue(includedParticipants),
    },
    masterDeck: {
      findUnique: vi.fn().mockResolvedValue(options.hasDeck === false ? null : { id: 'deck-1' }),
    },
  };

  const db = {
    participant: {
      findUnique: vi.fn().mockResolvedValue(participant),
    },
    $transaction: vi
      .fn()
      .mockImplementation(async (callback: (tx: unknown) => Promise<unknown>) => {
        return callback(tx);
      }),
  };

  return { db, tx, updateRound, updateRoom, queryRaw };
}

describe('Abandon Voting (T25)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });
  it('successfully abandons when 0 accepted and >=1 pending (200, CANCELLED, bumps version, emits round:abandoned)', async () => {
    const { db, updateRound, updateRoom } = mockPrisma({
      acceptedBallots: [],
      includedParticipants: [{ participantId: 'p1', excluded: false }],
    });
    const emitSpy = vi.spyOn(abandonEvents, 'emitRoundAbandoned').mockImplementation(() => {});

    const res = await abandonRound(
      'ABC123',
      'bearer-token',
      { confirm: true },
      {
        prismaClient: db as never,
        now: () => NOW,
      },
    );

    expect(res.httpStatus).toBe(200);
    expect(res.body.phase).toBe('CANCELLED');
    expect(res.body.roundId).toBe('round-uuid-1');
    expect(res.body.roomStateVersion).toBe(11);
    expect(updateRound).toHaveBeenCalledWith({
      where: { id: 'round-uuid-1' },
      data: { phase: 'CANCELLED' },
    });
    expect(updateRoom).toHaveBeenCalled();
    expect(emitSpy).toHaveBeenCalledWith('room-uuid-1', 'round-uuid-1', 11);
  });

  it('successfully abandons when 1 accepted and >=1 pending (200, CANCELLED)', async () => {
    const { db } = mockPrisma({
      acceptedBallots: [{ id: 'b1', participantId: 'p1' }],
      includedParticipants: [
        { participantId: 'p1', excluded: false },
        { participantId: 'p2', excluded: false },
      ],
    });
    const emitSpy = vi.spyOn(abandonEvents, 'emitRoundAbandoned').mockImplementation(() => {});

    const res = await abandonRound(
      'ABC123',
      'bearer-token',
      { confirm: true },
      {
        prismaClient: db as never,
        now: () => NOW,
      },
    );

    expect(res.httpStatus).toBe(200);
    expect(res.body.phase).toBe('CANCELLED');
    expect(emitSpy).toHaveBeenCalled();
  });

  it('re-reads Host under lock: allows current Host even if outside round roster', async () => {
    // caller is Host in the room, but NOT in roundParticipant roster
    const { db } = mockPrisma({
      caller: { id: 'host-spectator', role: 'HOST' },
      acceptedBallots: [],
      includedParticipants: [{ participantId: 'p1', excluded: false }],
    });

    const res = await abandonRound(
      'ABC123',
      'bearer-token',
      { confirm: true },
      {
        prismaClient: db as never,
        now: () => NOW,
      },
    );
    expect(res.httpStatus).toBe(200);
    expect(res.body.phase).toBe('CANCELLED');
  });

  it('rejects stale Host or non-Host with 403 NOT_HOST', async () => {
    const { db } = mockPrisma({
      caller: { id: 'caller-uuid-1', role: 'GUEST' },
    });

    await expect(
      abandonRound(
        'ABC123',
        'bearer-token',
        { confirm: true },
        {
          prismaClient: db as never,
          now: () => NOW,
        },
      ),
    ).rejects.toMatchObject({
      code: 'NOT_HOST',
      httpStatus: 403,
    });
  });

  it('rejects expired room with 410 ROOM_EXPIRED', async () => {
    const { db } = mockPrisma({
      room: {
        id: 'room-uuid-1',
        roomCode: 'ABC123',
        status: 'EXPIRED',
        expiresAt: new Date(NOW.getTime() - 1000),
      },
    });

    await expect(
      abandonRound(
        'ABC123',
        'bearer-token',
        { confirm: true },
        {
          prismaClient: db as never,
          now: () => NOW,
        },
      ),
    ).rejects.toMatchObject({
      code: 'ROOM_EXPIRED',
      httpStatus: 410,
    });
  });

  it('rejects closed room with 410 ROOM_CLOSED', async () => {
    const { db } = mockPrisma({
      room: {
        id: 'room-uuid-1',
        roomCode: 'ABC123',
        status: 'CLOSED',
        expiresAt: FUTURE,
      },
    });

    await expect(
      abandonRound(
        'ABC123',
        'bearer-token',
        { confirm: true },
        {
          prismaClient: db as never,
          now: () => NOW,
        },
      ),
    ).rejects.toMatchObject({
      code: 'ROOM_CLOSED',
      httpStatus: 410,
    });
  });

  it('rejects with 409 ROUND_ALREADY_TERMINAL when latest round is RESOLVED or NO_POSITIVE', async () => {
    const { db } = mockPrisma({
      round: { id: 'round-uuid-1', roundNo: 1, phase: 'RESOLVED' },
    });

    await expect(
      abandonRound(
        'ABC123',
        'bearer-token',
        { confirm: true },
        {
          prismaClient: db as never,
          now: () => NOW,
        },
      ),
    ).rejects.toMatchObject({
      code: 'ROUND_ALREADY_TERMINAL',
      httpStatus: 409,
      extra: { round: { phase: 'RESOLVED', roundId: 'round-uuid-1' } },
    });
  });

  it('rejects with 409 INVALID_PHASE when latest round is in FINALIZING, TIE_ROULETTE, or COLLECTING', async () => {
    const { db } = mockPrisma({
      round: { id: 'round-uuid-1', roundNo: 1, phase: 'FINALIZING' },
    });

    await expect(
      abandonRound(
        'ABC123',
        'bearer-token',
        { confirm: true },
        {
          prismaClient: db as never,
          now: () => NOW,
        },
      ),
    ).rejects.toMatchObject({
      code: 'INVALID_PHASE',
      httpStatus: 409,
      extra: { round: { phase: 'FINALIZING', roundId: 'round-uuid-1' } },
    });
  });

  it('idempotent replay of same latest CANCELLED returns 200 with same state, no extra emit, no extra version bump', async () => {
    const { db, updateRound, updateRoom } = mockPrisma({
      round: { id: 'round-uuid-1', roundNo: 1, phase: 'CANCELLED' },
      roomStateVersion: 15,
    });
    const emitSpy = vi.spyOn(abandonEvents, 'emitRoundAbandoned').mockImplementation(() => {});

    const res = await abandonRound(
      'ABC123',
      'bearer-token',
      { confirm: true },
      {
        prismaClient: db as never,
        now: () => NOW,
      },
    );

    expect(res.httpStatus).toBe(200);
    expect(res.body.phase).toBe('CANCELLED');
    expect(res.body.roomStateVersion).toBe(15);
    expect(updateRound).not.toHaveBeenCalled();
    expect(updateRoom).not.toHaveBeenCalled();
    expect(emitSpy).not.toHaveBeenCalled();
  });

  it('replay on a CANCELLED round that never had a deck (Epic 2 Cancel) is INVALID_PHASE, not a 200', async () => {
    const { db, updateRound, updateRoom } = mockPrisma({
      round: { id: 'round-uuid-1', roundNo: 1, phase: 'CANCELLED' },
      hasDeck: false,
    });

    await expect(
      abandonRound(
        'ABC123',
        'bearer-token',
        { confirm: true },
        { prismaClient: db as never, now: () => NOW },
      ),
    ).rejects.toMatchObject({
      code: 'INVALID_PHASE',
      httpStatus: 409,
      extra: { round: { phase: 'CANCELLED', roundId: 'round-uuid-1' } },
    });
    expect(updateRound).not.toHaveBeenCalled();
    expect(updateRoom).not.toHaveBeenCalled();
  });

  it('refuses with 409 ABANDON_NOT_ALLOWED when >=2 ballots are accepted (suggests Force Finish)', async () => {
    const { db } = mockPrisma({
      acceptedBallots: [
        { id: 'b1', participantId: 'p1' },
        { id: 'b2', participantId: 'p2' },
      ],
      includedParticipants: [
        { participantId: 'p1', excluded: false },
        { participantId: 'p2', excluded: false },
        { participantId: 'p3', excluded: false },
      ],
    });

    await expect(
      abandonRound(
        'ABC123',
        'bearer-token',
        { confirm: true },
        {
          prismaClient: db as never,
          now: () => NOW,
        },
      ),
    ).rejects.toMatchObject({
      code: 'ABANDON_NOT_ALLOWED',
      httpStatus: 409,
      extra: { round: { phase: 'VOTING', roundId: 'round-uuid-1' } },
    });
  });

  it('refuses with 409 ABANDON_NOT_ALLOWED when there are no pending participants', async () => {
    const { db } = mockPrisma({
      acceptedBallots: [{ id: 'b1', participantId: 'p1' }],
      includedParticipants: [
        { participantId: 'p1', excluded: false }, // only p1, who already submitted!
      ],
    });

    await expect(
      abandonRound(
        'ABC123',
        'bearer-token',
        { confirm: true },
        {
          prismaClient: db as never,
          now: () => NOW,
        },
      ),
    ).rejects.toMatchObject({
      code: 'ABANDON_NOT_ALLOWED',
      httpStatus: 409,
    });
  });

  it('counts accepted ballots of departed voters (participantId: null) in the accepted count', async () => {
    // 1 departed voter with accepted ballot + 1 active voter with accepted ballot = 2 accepted -> ABANDON_NOT_ALLOWED
    const { db } = mockPrisma({
      acceptedBallots: [
        { id: 'b-departed', participantId: null },
        { id: 'b2', participantId: 'p2' },
      ],
      includedParticipants: [
        { participantId: 'p2', excluded: false },
        { participantId: 'p3', excluded: false },
      ],
    });

    await expect(
      abandonRound(
        'ABC123',
        'bearer-token',
        { confirm: true },
        {
          prismaClient: db as never,
          now: () => NOW,
        },
      ),
    ).rejects.toMatchObject({
      code: 'ABANDON_NOT_ALLOWED',
      httpStatus: 409,
    });
  });

  it('rejects bad confirm type or confirm: false with 400 VALIDATION_ERROR', async () => {
    const { db } = mockPrisma({
      acceptedBallots: [],
      includedParticipants: [{ participantId: 'p1', excluded: false }],
    });

    await expect(
      abandonRound(
        'ABC123',
        'bearer-token',
        { confirm: 'true' },
        {
          prismaClient: db as never,
          now: () => NOW,
        },
      ),
    ).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
      httpStatus: 400,
      details: [{ field: 'confirm', rule: 'invalid_type' }],
    });

    await expect(
      abandonRound(
        'ABC123',
        'bearer-token',
        { confirm: false },
        {
          prismaClient: db as never,
          now: () => NOW,
        },
      ),
    ).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
      httpStatus: 400,
      details: [{ field: 'confirm', rule: 'must_be_true' }],
    });
  });

  it('rejects missing confirm with 409 CONFIRMATION_REQUIRED', async () => {
    const { db } = mockPrisma({
      acceptedBallots: [],
      includedParticipants: [{ participantId: 'p1', excluded: false }],
    });

    await expect(
      abandonRound(
        'ABC123',
        'bearer-token',
        {},
        {
          prismaClient: db as never,
          now: () => NOW,
        },
      ),
    ).rejects.toMatchObject({
      code: 'CONFIRMATION_REQUIRED',
      httpStatus: 409,
    });
  });

  it('emits no socket event if database transaction fails (rollback safety)', async () => {
    const { db } = mockPrisma({
      acceptedBallots: [],
      includedParticipants: [{ participantId: 'p1', excluded: false }],
      throwOnUpdate: true,
    });
    const emitSpy = vi.spyOn(abandonEvents, 'emitRoundAbandoned').mockImplementation(() => {});

    await expect(
      abandonRound(
        'ABC123',
        'bearer-token',
        { confirm: true },
        {
          prismaClient: db as never,
          now: () => NOW,
        },
      ),
    ).rejects.toThrow('DB write failed');

    expect(emitSpy).not.toHaveBeenCalled();
  });
});
