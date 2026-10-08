// src/modules/lobby/lobby.gateway.test.ts
// Unit tests for H1 (socket auth middleware), H2 (buildLobbyState sorting),
// and H3 (lobbyEvents.stateChanged broadcast).
// Uses Vitest with vi.mock to isolate DB and crypto dependencies.

import { createHash } from 'node:crypto';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type * as LobbyServiceModule from './lobby.service.js';

// ─── Mock dependencies ────────────────────────────────────────────────────────

vi.mock('../../lib/prisma.js', () => ({
  prisma: {
    participant: {
      findUnique: vi.fn(),
      update: vi.fn(),
      findMany: vi.fn(),
    },
    room: {
      findUniqueOrThrow: vi.fn(),
    },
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

// Mock getIo so lobby.events tests don't require a real Socket.IO server.
// We spread the real module so all other exports (authenticate, toSocketError, etc.)
// are preserved; only getIo is replaced.
vi.mock('./lobby.gateway.js', async (importOriginal) => {
  const actual = (await importOriginal()) as object;
  return {
    ...actual,
    getIo: vi.fn(),
  };
});

vi.mock('./lobby.service.js', async (importOriginal) => {
  const actual = await importOriginal<typeof LobbyServiceModule>();
  return {
    ...actual,
    expireRooms: vi.fn(),
    deleteOldRooms: vi.fn(),
  };
});

import { prisma } from '../../lib/prisma.js';
import { hashToken } from '../../lib/crypto.js';
import { assertRoomAvailable } from '../room/room.availability.js';
import { buildLobbyState } from './lobby.service.js';
import { authenticate, toSocketError, getIo } from './lobby.gateway.js';
import { lobbyEvents } from './lobby.events.js';

// ─── Helpers ──────────────────────────────────────────────────────────────────

function sha256(token: string) {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

const TOKEN = 'test-participant-token-32bytes!!';
const TOKEN_HASH = sha256(TOKEN);

const ROOM_BASE = {
  id: 'room-uuid-1',
  roomCode: 'ABC123',
  refLat: 10.77,
  refLng: 106.66,
  refLabel: 'HCMUT',
  status: 'ACTIVE' as const,
  maxParticipants: 10,
  createdAt: new Date('2026-09-30T08:00:00Z'),
  expiresAt: new Date(Date.now() + 3600_000), // always in the future
  closedAt: null,
};

const HOST_PARTICIPANT = {
  id: 'p-host',
  roomId: 'room-uuid-1',
  nickname: 'Thy',
  normalizedNickname: 'thy',
  role: 'HOST' as const,
  connectionStatus: 'CONNECTED' as const,
  sessionTokenHash: TOKEN_HASH,
  joinedAt: new Date('2026-09-30T08:00:01Z'),
  lastSeenAt: new Date('2026-09-30T08:00:01Z'),
  disconnectedAt: null,
};

const GUEST_PARTICIPANT = {
  id: 'p-guest',
  roomId: 'room-uuid-1',
  nickname: 'Bảo',
  normalizedNickname: 'bao',
  role: 'GUEST' as const,
  connectionStatus: 'CONNECTED' as const,
  sessionTokenHash: sha256('guest-token'),
  joinedAt: new Date('2026-09-30T08:01:00Z'),
  lastSeenAt: new Date('2026-09-30T08:01:00Z'),
  disconnectedAt: null,
};

/** Build a minimal fake AppSocket for authenticate() tests. */
function makeSocket(token: unknown): {
  handshake: { auth: { token?: unknown } };
  data: Record<string, unknown>;
} {
  return {
    handshake: { auth: { token } },
    data: {},
  };
}

// ─── H1: toSocketError helper ─────────────────────────────────────────────────

describe('toSocketError', () => {
  it('attaches structured .data to the error', () => {
    const err = toSocketError('ROOM_CLOSED', 'This room has been closed.');
    expect(err.message).toBe('This room has been closed.');
    expect((err as unknown as { data: unknown }).data).toEqual({
      error: { code: 'ROOM_CLOSED', message: 'This room has been closed.' },
    });
  });
});

// ─── H1: authenticate middleware ──────────────────────────────────────────────

describe('H1 – authenticate middleware', () => {
  beforeEach(() => vi.clearAllMocks());

  it('calls next() with no error for a valid token and ACTIVE room', async () => {
    vi.mocked(prisma.participant.findUnique).mockResolvedValue({
      ...HOST_PARTICIPANT,
      room: ROOM_BASE,
    } as never);

    const socket = makeSocket(TOKEN);
    const next = vi.fn();
    await authenticate(socket as never, next);

    expect(next).toHaveBeenCalledWith(); // no error
    expect(socket.data.participantId).toBe('p-host');
    expect(socket.data.roomCode).toBe('ABC123');
  });

  it('calls next(INVALID_SESSION) when token is missing', async () => {
    const socket = makeSocket(undefined);
    const next = vi.fn();
    await authenticate(socket as never, next);

    expect(next).toHaveBeenCalledOnce();
    const [err] = next.mock.calls[0] as [Error & { data: { error: { code: string } } }];
    expect(err.data.error.code).toBe('INVALID_SESSION');
  });

  it('calls next(INVALID_SESSION) when token is not a string (e.g. a number)', async () => {
    const socket = makeSocket(12345);
    const next = vi.fn();
    await authenticate(socket as never, next);

    const [err] = next.mock.calls[0] as [Error & { data: { error: { code: string } } }];
    expect(err.data.error.code).toBe('INVALID_SESSION');
  });

  it('calls next(INVALID_SESSION) when token is not found in DB', async () => {
    vi.mocked(prisma.participant.findUnique).mockResolvedValue(null);

    const socket = makeSocket('unknown-token');
    const next = vi.fn();
    await authenticate(socket as never, next);

    const [err] = next.mock.calls[0] as [Error & { data: { error: { code: string } } }];
    expect(err.data.error.code).toBe('INVALID_SESSION');
  });

  it('calls next(ROOM_CLOSED) when the room is CLOSED', async () => {
    vi.mocked(prisma.participant.findUnique).mockResolvedValue({
      ...HOST_PARTICIPANT,
      room: { ...ROOM_BASE, status: 'CLOSED' },
    } as never);

    const socket = makeSocket(TOKEN);
    const next = vi.fn();
    await authenticate(socket as never, next);

    const [err] = next.mock.calls[0] as [Error & { data: { error: { code: string } } }];
    expect(err.data.error.code).toBe('ROOM_CLOSED');
  });

  it('calls next(ROOM_EXPIRED) when the room is EXPIRED', async () => {
    vi.mocked(prisma.participant.findUnique).mockResolvedValue({
      ...HOST_PARTICIPANT,
      room: { ...ROOM_BASE, status: 'EXPIRED' },
    } as never);

    const socket = makeSocket(TOKEN);
    const next = vi.fn();
    await authenticate(socket as never, next);

    const [err] = next.mock.calls[0] as [Error & { data: { error: { code: string } } }];
    expect(err.data.error.code).toBe('ROOM_EXPIRED');
  });

  it('calls next(INTERNAL_ERROR) when an unexpected exception is thrown', async () => {
    vi.mocked(prisma.participant.findUnique).mockRejectedValue(new Error('DB exploded'));

    const socket = makeSocket(TOKEN);
    const next = vi.fn();
    await authenticate(socket as never, next);

    const [err] = next.mock.calls[0] as [Error & { data: { error: { code: string } } }];
    expect(err.data.error.code).toBe('INTERNAL_ERROR');
  });
});

// ─── H1: Auth — token hash lookup (legacy, kept for regression) ───────────────

describe('H1 – socket auth (token → sessionTokenHash lookup)', () => {
  beforeEach(() => vi.clearAllMocks());

  it('hashes the token consistently (same input → same SHA-256 output)', () => {
    expect(hashToken(TOKEN)).toBe(TOKEN_HASH);
    expect(hashToken(TOKEN)).toBe(hashToken(TOKEN)); // idempotent
  });

  it('produces a different hash for a different token', () => {
    expect(hashToken('token-a')).not.toBe(hashToken('token-b'));
  });
});

// ─── H1: Auth — room availability ────────────────────────────────────────────

describe('H1 – assertRoomAvailable', () => {
  it('passes for an ACTIVE room within its TTL', () => {
    expect(() =>
      assertRoomAvailable({ status: 'ACTIVE', expiresAt: new Date(Date.now() + 3600_000) }),
    ).not.toThrow();
  });

  it('throws ROOM_CLOSED for a CLOSED room', () => {
    expect(() =>
      assertRoomAvailable({ status: 'CLOSED', expiresAt: new Date(Date.now() + 3600_000) }),
    ).toThrow(expect.objectContaining({ code: 'ROOM_CLOSED' }));
  });

  it('throws ROOM_EXPIRED for an EXPIRED room', () => {
    expect(() =>
      assertRoomAvailable({ status: 'EXPIRED', expiresAt: new Date(Date.now() + 3600_000) }),
    ).toThrow(expect.objectContaining({ code: 'ROOM_EXPIRED' }));
  });

  it('throws ROOM_EXPIRED when expiresAt has passed (even if status is ACTIVE)', () => {
    expect(() =>
      assertRoomAvailable({ status: 'ACTIVE', expiresAt: new Date(Date.now() - 1000) }),
    ).toThrow(expect.objectContaining({ code: 'ROOM_EXPIRED' }));
  });

  it('throws ROOM_NOT_FOUND for null', () => {
    expect(() => assertRoomAvailable(null)).toThrow(
      expect.objectContaining({ code: 'ROOM_NOT_FOUND' }),
    );
  });
});
// ─── H2: buildLobbyState — sorting ───────────────────────────────────────────

describe('H2 – buildLobbyState participant sorting', () => {
  beforeEach(() => vi.clearAllMocks());

  it('places HOST first regardless of joinedAt order', async () => {
    const guestEarly = {
      ...GUEST_PARTICIPANT,
      id: 'p-guest-early',
      joinedAt: new Date('2026-09-30T07:59:00Z'), // joined before the host
    };

    vi.mocked(prisma.room.findUniqueOrThrow).mockResolvedValue({
      ...ROOM_BASE,
      participants: [guestEarly, HOST_PARTICIPANT],
    } as never);

    const state = await buildLobbyState('room-uuid-1', 'SNAPSHOT');

    expect(state.participants[0]?.role).toBe('HOST');
    expect(state.participants[0]?.participantId).toBe('p-host');
    expect(state.participants[1]?.participantId).toBe('p-guest-early');
  });

  it('sorts multiple guests by joinedAt ASC after the HOST', async () => {
    const guest1 = { ...GUEST_PARTICIPANT, id: 'g1', joinedAt: new Date('2026-09-30T08:02:00Z') };
    const guest2 = { ...GUEST_PARTICIPANT, id: 'g2', joinedAt: new Date('2026-09-30T08:01:00Z') };

    vi.mocked(prisma.room.findUniqueOrThrow).mockResolvedValue({
      ...ROOM_BASE,
      participants: [guest1, HOST_PARTICIPANT, guest2],
    } as never);

    const state = await buildLobbyState('room-uuid-1', 'SNAPSHOT');

    expect(state.participants.map((p) => p.participantId)).toEqual(['p-host', 'g2', 'g1']);
  });

  it('includes lastEvent with the provided type and metadata', async () => {
    vi.mocked(prisma.room.findUniqueOrThrow).mockResolvedValue({
      ...ROOM_BASE,
      participants: [HOST_PARTICIPANT],
    } as never);

    const state = await buildLobbyState('room-uuid-1', 'PARTICIPANT_JOINED', 'p-host', 'Thy');

    expect(state.lastEvent.type).toBe('PARTICIPANT_JOINED');
    expect(state.lastEvent.participantId).toBe('p-host');
    expect(state.lastEvent.nickname).toBe('Thy');
  });

  it('builds correct RoomDto shape', async () => {
    vi.mocked(prisma.room.findUniqueOrThrow).mockResolvedValue({
      ...ROOM_BASE,
      participants: [HOST_PARTICIPANT, GUEST_PARTICIPANT],
    } as never);

    const state = await buildLobbyState('room-uuid-1', 'SNAPSHOT');

    expect(state.room.roomCode).toBe('ABC123');
    expect(state.room.shareUrl).toBe('http://localhost:5173/join/ABC123');
    expect(state.room.participantCount).toBe(2);
    expect(state.room.status).toBe('ACTIVE');
  });
});

// ─── H3: lobbyEvents.stateChanged ────────────────────────────────────────────
// Full broadcast test lives in lobby.events.test.ts (separate file avoids
// the circular mock issue: this file mocks lobby.gateway.js which it also imports).
// Here we verify only the safety guarantee: a broadcast failure must never throw.
describe('H3 – lobbyEvents.stateChanged safety', () => {
  beforeEach(() => vi.clearAllMocks());

  it('does not throw when getIo fails (broadcast failure is non-fatal)', async () => {
    vi.mocked(getIo).mockImplementation(() => {
      throw new Error('io not ready');
    });

    await expect(
      lobbyEvents.stateChanged('room-uuid-1', { type: 'SNAPSHOT' }),
    ).resolves.toBeUndefined();
  });

  it('does not throw when buildLobbyState fails inside stateChanged', async () => {
    vi.mocked(getIo).mockReturnValue({ to: () => ({ emit: vi.fn() }) } as never);
    vi.mocked(prisma.room.findUniqueOrThrow).mockRejectedValue(new Error('DB error'));

    await expect(
      lobbyEvents.stateChanged('room-uuid-1', {
        type: 'PARTICIPANT_JOINED',
        participantId: 'p-guest',
      }),
    ).resolves.toBeUndefined();
  });
});

// ─── H7: runExpiryJob ────────────────────────────────────────────────────────

describe('H7 – runExpiryJob', () => {
  beforeEach(() => vi.clearAllMocks());

  it('emits room:expired before disconnecting the sockets, and marks them server-ended', async () => {
    const { createServer } = await import('node:http');
    const { initSocket, runExpiryJob, stopExpiryJob, registry } =
      await import('./lobby.gateway.js');
    const { expireRooms, deleteOldRooms } = await import('./lobby.service.js');

    // initSocket() also restores grace timers (first findMany) before the job runs (second).
    vi.mocked(prisma.participant.findMany)
      .mockResolvedValueOnce([] as never)
      .mockResolvedValueOnce([{ id: 'p-host' }, { id: 'p-guest' }] as never);
    vi.mocked(expireRooms).mockResolvedValue([{ id: 'room-uuid-1', roomCode: 'ABC123' } as never]);
    vi.mocked(deleteOldRooms).mockResolvedValue(0);

    const io = initSocket(createServer());
    try {
      const mockEmit = vi.fn();
      const mockTo = vi.fn().mockReturnValue({ emit: mockEmit });
      vi.spyOn(io, 'to').mockImplementation(mockTo as never);

      // One open socket per participant, as the connection handler would register them.
      const sockets = ['p-host', 'p-guest'].map((participantId, i) => {
        const socket = {
          id: `s-${i}`,
          data: {} as { endedByServer?: boolean },
          disconnect: vi.fn(),
        };
        io.sockets.sockets.set(socket.id, socket as never);
        registry.add(participantId, socket.id);
        return socket;
      });

      await runExpiryJob();

      expect(mockTo).toHaveBeenCalledWith('room:room-uuid-1');
      expect(mockEmit).toHaveBeenCalledWith('room:expired', { roomCode: 'ABC123' });
      for (const socket of sockets) {
        expect(socket.data.endedByServer).toBe(true);
        expect(socket.disconnect).toHaveBeenCalledWith(true);
        // Emitting after disconnect would reach nobody (round-1 bug).
        expect(mockEmit.mock.invocationCallOrder[0]).toBeLessThan(
          socket.disconnect.mock.invocationCallOrder[0]!,
        );
      }
      expect(registry.socketsOf('p-host')).toEqual([]);
      expect(registry.socketsOf('p-guest')).toEqual([]);
    } finally {
      stopExpiryJob();
      io.sockets.sockets.clear();
      await io.close();
    }
  });
});
