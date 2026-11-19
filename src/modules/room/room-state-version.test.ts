// src/modules/room/room-state-version.test.ts

import type { Prisma } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';

import { bumpRoomStateVersion } from './room-state-version.js';

describe('bumpRoomStateVersion', () => {
  it('transactionally increments stateVersion and returns the new version', async () => {
    const update = vi.fn().mockResolvedValue({ stateVersion: 42 });
    const fakeTx = {
      room: { update },
    } as unknown as Prisma.TransactionClient;

    const version = await bumpRoomStateVersion(fakeTx, 'room-uuid-1');

    expect(update).toHaveBeenCalledWith({
      where: { id: 'room-uuid-1' },
      data: { stateVersion: { increment: 1 } },
      select: { stateVersion: true },
    });
    expect(version).toBe(42);
  });
});
