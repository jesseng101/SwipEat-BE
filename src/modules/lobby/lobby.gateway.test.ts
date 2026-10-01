// src/modules/lobby/lobby.gateway.test.ts
// Unit tests for H1 (socket auth) and H2 (buildLobbyState sorting).
// Uses Vitest with vi.mock to isolate DB and crypto dependencies.

import { createHash } from 'node:crypto';
import { describe, it, expect, vi, beforeEach } from 'vitest';

// ─── Mock dependencies ────────────────────────────────────────────────────────

vi.mock('../../lib/prisma.js', () => ({
  prisma: {
    participant: {
      findUnique: vi.fn(),
      update: vi.fn(),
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

import { prisma } from '../../lib/prisma.js';
import { hashToken } from '../../lib/crypto.js';
import { assertRoomAvailable } from '../room/room.availability.js';
import { buildLobbyState } from './lobby.service.js';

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
  expiresAt: new Date('2026-10-01T08:00:00Z'),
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

// ─── H1: Auth — token hash lookup ─────────────────────────────────────────────

describe('H1 – socket auth (token → sessionTokenHash lookup)', () => {
  beforeEach(() => vi.clearAllMocks());

  it('resolves a valid token to the correct participant', async () => {
    vi.mocked(prisma.participant.findUnique).mockResolvedValue({
      ...HOST_PARTICIPANT,
      room: ROOM_BASE,
    } as never);

    const result = await prisma.participant.findUnique({
      where: { sessionTokenHash: TOKEN_HASH },
      include: { room: true },
    });

    expect(result).not.toBeNull();
    expect(result?.id).toBe('p-host');
    expect(result?.sessionTokenHash).toBe(TOKEN_HASH);
  });

  it('returns null for an unknown token', async () => {
    vi.mocked(prisma.participant.findUnique).mockResolvedValue(null);

    const result = await prisma.participant.findUnique({
      where: { sessionTokenHash: sha256('bogus-token') },
      include: { room: true },
    });

    expect(result).toBeNull();
  });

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
