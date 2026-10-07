// src/modules/lobby/lobby.events.test.ts
// Tests the H3 stateChanged broadcast in isolation.
// This file mocks lobby.gateway.js cleanly without importing from it,
// which avoids the circular-mock problem in lobby.gateway.test.ts.

import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../lib/prisma.js', () => ({
  prisma: {
    room: { findUniqueOrThrow: vi.fn() },
  },
}));

vi.mock('../../config/env.js', () => ({
  env: { FRONTEND_URL: 'http://localhost:5173', GRACE_PERIOD_SECONDS: 60 },
}));

vi.mock('./lobby.gateway.js', () => ({
  getIo: vi.fn(),
}));

import { prisma } from '../../lib/prisma.js';
import { getIo } from './lobby.gateway.js';
import { lobbyEvents } from './lobby.events.js';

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
  participants: [
    {
      id: 'p-host',
      nickname: 'Thy',
      role: 'HOST',
      connectionStatus: 'CONNECTED',
      joinedAt: new Date('2026-09-30T08:00:01Z'),
    },
    {
      id: 'p-guest',
      nickname: 'Bảo',
      role: 'GUEST',
      connectionStatus: 'CONNECTED',
      joinedAt: new Date('2026-09-30T08:01:00Z'),
    },
  ],
};

describe('H3 – lobbyEvents.stateChanged broadcast', () => {
  beforeEach(() => vi.clearAllMocks());

  it('emits lobby:state to the room channel with full lastEvent', async () => {
    const mockEmit = vi.fn();
    const mockTo = vi.fn().mockReturnValue({ emit: mockEmit });
    vi.mocked(getIo).mockReturnValue({ to: mockTo } as never);
    vi.mocked(prisma.room.findUniqueOrThrow).mockResolvedValue(ROOM as never);

    await lobbyEvents.stateChanged('room-1', {
      type: 'PARTICIPANT_JOINED',
      participantId: 'p-guest',
      nickname: 'Bảo',
    });

    expect(mockTo).toHaveBeenCalledWith('room:room-1');
    expect(mockEmit).toHaveBeenCalledWith(
      'lobby:state',
      expect.objectContaining({
        lastEvent: expect.objectContaining({
          type: 'PARTICIPANT_JOINED',
          participantId: 'p-guest',
          nickname: 'Bảo',
        }),
      }),
    );
  });

  it('includes newHostParticipantId in lastEvent for HOST_CHANGED', async () => {
    const mockEmit = vi.fn();
    vi.mocked(getIo).mockReturnValue({ to: () => ({ emit: mockEmit }) } as never);
    vi.mocked(prisma.room.findUniqueOrThrow).mockResolvedValue(ROOM as never);

    await lobbyEvents.stateChanged('room-1', {
      type: 'HOST_CHANGED',
      participantId: 'p-host',
      nickname: 'Thy',
      newHostParticipantId: 'p-guest',
    });

    expect(mockEmit).toHaveBeenCalledWith(
      'lobby:state',
      expect.objectContaining({
        lastEvent: expect.objectContaining({
          type: 'HOST_CHANGED',
          newHostParticipantId: 'p-guest',
        }),
      }),
    );
  });

  it('is non-fatal: does not throw when io is not initialized', async () => {
    vi.mocked(getIo).mockImplementation(() => {
      throw new Error('not initialized');
    });
    await expect(
      lobbyEvents.stateChanged('room-1', { type: 'SNAPSHOT' }),
    ).resolves.toBeUndefined();
  });
});
