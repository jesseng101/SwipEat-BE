// src/modules/room/room-transaction.test.ts

import type { Prisma } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';

import { lockRoomAndLatestRound } from './room-transaction.js';

describe('lockRoomAndLatestRound', () => {
  it('locks room and latest round in order and returns caller and room/round records', async () => {
    const queryRaw = vi.fn().mockResolvedValue([]);
    const fakeRoom = {
      id: 'room-1',
      status: 'ACTIVE',
      expiresAt: new Date(Date.now() + 60000),
    };
    const fakeRound = {
      id: 'round-2',
      roomId: 'room-1',
      roundNo: 2,
      phase: 'VOTING',
    };
    const fakeCaller = {
      id: 'host-1',
      roomId: 'room-1',
      role: 'HOST',
    };

    const fakeTx = {
      $queryRaw: queryRaw,
      room: { findUnique: vi.fn().mockResolvedValue(fakeRoom) },
      round: {
        findFirst: vi.fn().mockResolvedValue(fakeRound),
        findUnique: vi.fn().mockResolvedValue(fakeRound),
      },
      participant: { findUnique: vi.fn().mockResolvedValue(fakeCaller) },
    } as unknown as Prisma.TransactionClient;

    const res = await lockRoomAndLatestRound(fakeTx, 'room-1', 'host-1');
    expect(res.room).toBe(fakeRoom);
    expect(res.round).toBe(fakeRound);
    expect(res.caller).toBe(fakeCaller);
    expect(queryRaw).toHaveBeenCalledTimes(2);
  });

  it('rejects with CONTEXT_NOT_STARTED if no round exists in the room', async () => {
    const queryRaw = vi.fn().mockResolvedValue([]);
    const fakeRoom = {
      id: 'room-1',
      status: 'ACTIVE',
      expiresAt: new Date(Date.now() + 60000),
    };
    const fakeTx = {
      $queryRaw: queryRaw,
      room: { findUnique: vi.fn().mockResolvedValue(fakeRoom) },
      round: {
        findFirst: vi.fn().mockResolvedValue(null),
      },
      participant: { findUnique: vi.fn() },
    } as unknown as Prisma.TransactionClient;

    await expect(lockRoomAndLatestRound(fakeTx, 'room-1', 'host-1')).rejects.toMatchObject({
      code: 'CONTEXT_NOT_STARTED',
      httpStatus: 409,
    });
  });
});
