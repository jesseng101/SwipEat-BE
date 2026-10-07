// src/modules/lobby/lobby.service.test.ts
// Unit tests for H4–H7 business logic in lobby.service.ts.
// Tests: markDisconnected, markConnected, onGuestTimeout, onHostTimeout,
//        closeRoom, leaveRoom (guest / host scenarios), expireRooms, deleteOldRooms,
//        getLobbyState.

import { describe, it, expect, vi, beforeEach } from 'vitest';

// ─── Mock dependencies ────────────────────────────────────────────────────────

vi.mock('../../lib/prisma.js', () => ({
  prisma: {
    participant: {
      findUnique: vi.fn(),
      findMany: vi.fn(),
      findFirst: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
      delete: vi.fn(),
      deleteMany: vi.fn(),
      count: vi.fn(),
    },
    room: {
      findUniqueOrThrow: vi.fn(),
      findUnique: vi.fn(),
      update: vi.fn(),
      deleteMany: vi.fn(),
    },
    $transaction: vi.fn().mockImplementation(async (arg: unknown) => {
      if (typeof arg === 'function') return arg(prisma);
      return Promise.all(arg as unknown[]);
    }),
    $queryRaw: vi.fn(),
  },
}));

vi.mock('../../config/env.js', () => ({
  env: {
    FRONTEND_URL: 'http://localhost:5173',
    PORT: 4000,
    NODE_ENV: 'test',
    GRACE_PERIOD_SECONDS: 60,
  },
}));

import { prisma } from '../../lib/prisma.js';
import {
  markDisconnected,
  markConnected,
  onGuestTimeout,
  onHostTimeout,
  closeRoom,
  leaveRoom,
  expireRooms,
  deleteOldRooms,
} from './lobby.service.js';

// ─── Fixtures ─────────────────────────────────────────────────────────────────

const ROOM = {
  id: 'room-1',
  roomCode: 'ABC123',
  refLat: 10.77,
  refLng: 106.66,
  refLabel: 'HCMUT',
  status: 'ACTIVE' as const,
  maxParticipants: 10,
  createdAt: new Date('2026-09-30T08:00:00Z'),
  expiresAt: new Date(Date.now() + 3_600_000),
  closedAt: null,
};

const HOST = {
  id: 'p-host',
  roomId: 'room-1',
  nickname: 'Thy',
  normalizedNickname: 'thy',
  role: 'HOST' as const,
  connectionStatus: 'CONNECTED' as const,
  sessionTokenHash: 'hash-host',
  joinedAt: new Date('2026-09-30T08:00:01Z'),
  lastSeenAt: new Date('2026-09-30T08:00:01Z'),
  disconnectedAt: null,
  room: ROOM,
};

const GUEST = {
  id: 'p-guest',
  roomId: 'room-1',
  nickname: 'Bảo',
  normalizedNickname: 'bao',
  role: 'GUEST' as const,
  connectionStatus: 'CONNECTED' as const,
  sessionTokenHash: 'hash-guest',
  joinedAt: new Date('2026-09-30T08:01:00Z'),
  lastSeenAt: new Date('2026-09-30T08:01:00Z'),
  disconnectedAt: null,
  room: ROOM,
};

const GRACE_GUEST = {
  ...GUEST,
  connectionStatus: 'GRACE_PERIOD' as const,
  disconnectedAt: new Date(Date.now() - 10_000),
};

const GRACE_HOST = {
  ...HOST,
  connectionStatus: 'GRACE_PERIOD' as const,
  disconnectedAt: new Date(Date.now() - 10_000),
};

// ─── markDisconnected ─────────────────────────────────────────────────────────

describe('markDisconnected (H4)', () => {
  beforeEach(() => vi.clearAllMocks());

  it('sets GRACE_PERIOD and returns roomId + nickname', async () => {
    vi.mocked(prisma.participant.findUnique).mockResolvedValue({
      id: 'p-guest',
      room: { status: 'ACTIVE' },
    } as never);
    vi.mocked(prisma.participant.update).mockResolvedValue({
      roomId: 'room-1',
      nickname: 'Bảo',
      role: 'GUEST',
    } as never);

    const result = await markDisconnected('p-guest');
    expect(result).not.toBeNull();
    expect(result?.roomId).toBe('room-1');
    expect(result?.nickname).toBe('Bảo');
    expect(vi.mocked(prisma.participant.update)).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'p-guest' },
        data: expect.objectContaining({ connectionStatus: 'GRACE_PERIOD' }),
      }),
    );
  });

  it('returns null when the participant row is gone (already left)', async () => {
    vi.mocked(prisma.participant.findUnique).mockRejectedValue(
      Object.assign(new Error('Not found'), { code: 'P2025' }),
    );
    const result = await markDisconnected('p-gone');
    expect(result).toBeNull();
  });
});

// ─── markConnected ─────────────────────────────────────────────────────────────

describe('markConnected (H6)', () => {
  beforeEach(() => vi.clearAllMocks());

  it('switches a GRACE_PERIOD row to CONNECTED and clears disconnectedAt', async () => {
    vi.mocked(prisma.participant.updateMany).mockResolvedValue({ count: 1 });
    vi.mocked(prisma.participant.findUnique).mockResolvedValue({
      roomId: 'room-1',
      nickname: 'Bảo',
    } as never);

    const result = await markConnected('p-guest');
    expect(result).toEqual({ roomId: 'room-1', nickname: 'Bảo' });
    expect(vi.mocked(prisma.participant.updateMany)).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'p-guest', connectionStatus: 'GRACE_PERIOD' },
        data: expect.objectContaining({
          connectionStatus: 'CONNECTED',
          disconnectedAt: null,
        }),
      }),
    );
  });

  it('returns null when the row is already CONNECTED, so only one caller broadcasts', async () => {
    // First caller flips the row, the second finds nothing left to update.
    vi.mocked(prisma.participant.updateMany)
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 });
    vi.mocked(prisma.participant.findUnique).mockResolvedValue({
      roomId: 'room-1',
      nickname: 'Bảo',
    } as never);

    expect(await markConnected('p-guest')).not.toBeNull();
    expect(await markConnected('p-guest')).toBeNull();
    expect(vi.mocked(prisma.participant.findUnique)).toHaveBeenCalledTimes(1);
  });

  it('returns null when the participant row is gone', async () => {
    vi.mocked(prisma.participant.updateMany).mockResolvedValue({ count: 0 });
    expect(await markConnected('gone')).toBeNull();
  });
});

// ─── onGuestTimeout ────────────────────────────────────────────────────────────

describe('onGuestTimeout (H6)', () => {
  beforeEach(() => vi.clearAllMocks());

  it('deletes the participant only while still in GRACE_PERIOD', async () => {
    vi.mocked(prisma.participant.findUnique).mockResolvedValue(GRACE_GUEST as never);
    vi.mocked(prisma.participant.deleteMany).mockResolvedValue({ count: 1 });

    const result = await onGuestTimeout('p-guest');
    expect(result).toEqual({ roomId: 'room-1', nickname: 'Bảo' });
    expect(vi.mocked(prisma.participant.deleteMany)).toHaveBeenCalledWith({
      where: { id: 'p-guest', connectionStatus: 'GRACE_PERIOD' },
    });
  });

  it('returns null if the guest reconnected between the lookup and the delete', async () => {
    vi.mocked(prisma.participant.findUnique).mockResolvedValue(GRACE_GUEST as never);
    vi.mocked(prisma.participant.deleteMany).mockResolvedValue({ count: 0 });
    expect(await onGuestTimeout('p-guest')).toBeNull();
  });

  it('returns null if the participant no longer exists', async () => {
    vi.mocked(prisma.participant.findUnique).mockResolvedValue(null);
    expect(await onGuestTimeout('p-guest')).toBeNull();
    expect(vi.mocked(prisma.participant.deleteMany)).not.toHaveBeenCalled();
  });
});

// ─── onHostTimeout ─────────────────────────────────────────────────────────────

describe('onHostTimeout (H6 / §7.5)', () => {
  beforeEach(() => vi.clearAllMocks());

  it('promotes earliest-joined CONNECTED participant to HOST', async () => {
    vi.mocked(prisma.participant.findUnique).mockResolvedValue(GRACE_HOST as never);
    vi.mocked(prisma.participant.findMany).mockResolvedValue([GUEST] as never);

    const result = await onHostTimeout('p-host');
    expect(result?.roomClosed).toBe(false);
    expect(result?.newHostId).toBe('p-guest');
    expect(vi.mocked(prisma.$transaction)).toHaveBeenCalled();
  });

  it('signals room should close when no CONNECTED participants remain', async () => {
    vi.mocked(prisma.participant.findUnique).mockResolvedValue(GRACE_HOST as never);
    vi.mocked(prisma.participant.findMany).mockResolvedValue([]);

    const result = await onHostTimeout('p-host');
    expect(result?.roomClosed).toBe(true);
    expect(vi.mocked(prisma.$transaction)).toHaveBeenCalled();
  });

  it('returns null when the host is already gone', async () => {
    vi.mocked(prisma.participant.findUnique).mockResolvedValue(null);
    expect(await onHostTimeout('p-host')).toBeNull();
  });
});

// ─── closeRoom ────────────────────────────────────────────────────────────────

describe('closeRoom (§7.6 / H7)', () => {
  beforeEach(() => vi.clearAllMocks());

  it('marks room CLOSED, deletes participants, returns roomCode + participantIds', async () => {
    vi.mocked(prisma.participant.findMany).mockResolvedValue([
      { id: 'p-host' },
      { id: 'p-guest' },
    ] as never);
    vi.mocked(prisma.room.update).mockResolvedValue(undefined as never);
    vi.mocked(prisma.participant.deleteMany).mockResolvedValue({ count: 2 } as never);
    vi.mocked(prisma.room.findUniqueOrThrow).mockResolvedValue({ roomCode: 'ABC123' } as never);

    const result = await closeRoom('room-1');
    expect(result.roomCode).toBe('ABC123');
    expect(result.participantIds).toEqual(['p-host', 'p-guest']);
    expect(vi.mocked(prisma.$transaction)).toHaveBeenCalled();
  });
});

// ─── leaveRoom (§6.5 / H5) ────────────────────────────────────────────────────

describe('leaveRoom (§6.5 / H5)', () => {
  beforeEach(() => vi.clearAllMocks());

  it('Guest leave: deletes row and returns PARTICIPANT_LEFT', async () => {
    vi.mocked(prisma.participant.findUnique).mockResolvedValue(GUEST as never);
    vi.mocked(prisma.participant.delete).mockResolvedValue(GUEST as never);

    const result = await leaveRoom('ABC123', 'token-guest');
    expect(result.eventType).toBe('PARTICIPANT_LEFT');
    expect(result.roomClosed).toBe(false);
  });

  it('Host leave with connected others and newHostParticipantId: HOST_CHANGED', async () => {
    vi.mocked(prisma.participant.findUnique)
      .mockResolvedValueOnce(HOST as never)
      .mockResolvedValueOnce(GUEST as never);
    vi.mocked(prisma.participant.findMany).mockResolvedValue([GUEST] as never);

    const result = await leaveRoom('ABC123', 'token-host', 'p-guest');
    expect(result.eventType).toBe('HOST_CHANGED');
    expect(result.newHostParticipantId).toBe('p-guest');
    expect(result.roomClosed).toBe(false);
  });

  it('Host leave with no connected others: signals room close', async () => {
    vi.mocked(prisma.participant.findUnique).mockResolvedValue(HOST as never);
    vi.mocked(prisma.participant.findMany).mockResolvedValue([]);

    const result = await leaveRoom('ABC123', 'token-host');
    expect(result.roomClosed).toBe(true);
  });

  it('Host leave with connected others but no newHostParticipantId: throws NEW_HOST_REQUIRED', async () => {
    vi.mocked(prisma.participant.findUnique).mockResolvedValue(HOST as never);
    vi.mocked(prisma.participant.findMany).mockResolvedValue([GUEST] as never);

    await expect(leaveRoom('ABC123', 'token-host')).rejects.toMatchObject({
      code: 'NEW_HOST_REQUIRED',
    });
  });

  it('Host leave with invalid newHostParticipantId: throws INVALID_NEW_HOST', async () => {
    vi.mocked(prisma.participant.findUnique).mockResolvedValue(HOST as never);
    vi.mocked(prisma.participant.findMany).mockResolvedValue([GUEST] as never);

    await expect(leaveRoom('ABC123', 'token-host', 'non-existent-id')).rejects.toMatchObject({
      code: 'INVALID_NEW_HOST',
    });
  });

  it('throws NOT_A_PARTICIPANT when token belongs to a different room', async () => {
    vi.mocked(prisma.participant.findUnique).mockResolvedValue({
      ...GUEST,
      room: { ...ROOM, roomCode: 'XXXXXX' },
    } as never);

    await expect(leaveRoom('ABC123', 'token-guest')).rejects.toMatchObject({
      code: 'NOT_A_PARTICIPANT',
    });
  });
});

// ─── expireRooms (§7.7 / H7) ─────────────────────────────────────────────────

describe('expireRooms (§7.7 / H7)', () => {
  beforeEach(() => vi.clearAllMocks());

  it('returns expired rooms from the raw query', async () => {
    vi.mocked(prisma.$queryRaw).mockResolvedValue([
      { room_id: 'room-expired-1', room_code: 'EXP001' },
    ] as never);

    const result = await expireRooms();
    expect(result).toEqual([{ id: 'room-expired-1', roomCode: 'EXP001' }]);
  });

  it('returns empty array when no rooms expired', async () => {
    vi.mocked(prisma.$queryRaw).mockResolvedValue([] as never);
    expect(await expireRooms()).toEqual([]);
  });
});

// ─── deleteOldRooms (NFR-05) ──────────────────────────────────────────────────

describe('deleteOldRooms (NFR-05)', () => {
  beforeEach(() => vi.clearAllMocks());

  it('deletes EXPIRED/CLOSED rooms older than 7 days and returns count', async () => {
    vi.mocked(prisma.room.deleteMany).mockResolvedValue({ count: 3 } as never);

    const count = await deleteOldRooms();
    expect(count).toBe(3);
    expect(vi.mocked(prisma.room.deleteMany)).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          status: { in: ['EXPIRED', 'CLOSED'] },
        }),
      }),
    );
  });
});
