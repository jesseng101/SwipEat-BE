import request from 'supertest';
import { afterAll, describe, expect, it, vi } from 'vitest';

import { createApp } from '../src/app.js';
import { hashToken } from '../src/lib/crypto.js';
import { prisma } from '../src/lib/prisma.js';
import { lobbyEvents } from '../src/modules/lobby/lobby.events.js';
import { deleteRooms, insertParticipant, insertRoom, unusedRoomCode } from './helpers/db.js';

const app = createApp();
const created = new Set<string>();

/** An ACTIVE room holding only its Host, like right after POST /rooms. */
async function roomWithHost(options?: Parameters<typeof insertRoom>[0]) {
  const room = await insertRoom(options);
  created.add(room.roomCode);
  await insertParticipant(room.id, 'Host', { role: 'HOST' });
  return room;
}

function join(roomCode: string, body: unknown) {
  return request(app)
    .post(`/api/v1/rooms/${encodeURIComponent(roomCode)}/participants`)
    .send(body as object);
}

afterAll(async () => {
  await deleteRooms(created);
});

describe('POST /api/v1/rooms/:roomCode/participants', () => {
  it('201 with a SessionDto for the new Guest', async () => {
    const room = await roomWithHost();

    const res = await join(room.roomCode.toLowerCase(), { nickname: '  Bảo   Nguyễn ' });

    expect(res.status).toBe(201);
    expect(res.body.room).toMatchObject({
      roomCode: room.roomCode,
      shareUrl: `http://localhost:5173/join/${room.roomCode}`,
      status: 'ACTIVE',
      participantCount: 2,
    });
    expect(res.body.participant).toMatchObject({
      nickname: 'Bảo Nguyễn',
      role: 'GUEST',
      connectionStatus: 'CONNECTED',
    });
    expect(res.body.participantToken).toMatch(/^[A-Za-z0-9_-]{43}$/);

    const guest = await prisma.participant.findUniqueOrThrow({
      where: { id: res.body.participant.participantId },
    });
    expect(guest.sessionTokenHash).toBe(hashToken(res.body.participantToken));
  });

  it('notifies the lobby after the join is committed', async () => {
    const room = await roomWithHost();
    const stateChanged = vi.spyOn(lobbyEvents, 'stateChanged');

    const res = await join(room.roomCode, { nickname: 'An' });

    expect(stateChanged).toHaveBeenCalledWith(room.id, {
      type: 'PARTICIPANT_JOINED',
      participantId: res.body.participant.participantId,
      nickname: 'An',
    });
    stateChanged.mockRestore();
  });

  it('still returns 201 if the lobby broadcast fails', async () => {
    const room = await roomWithHost();
    const stateChanged = vi
      .spyOn(lobbyEvents, 'stateChanged')
      .mockRejectedValueOnce(new Error('socket down'));
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});

    const res = await join(room.roomCode, { nickname: 'An' });

    expect(res.status).toBe(201);
    expect(log).toHaveBeenCalled();
    stateChanged.mockRestore();
    log.mockRestore();
  });

  it('400 INVALID_ROOM_CODE for a bad code format', async () => {
    const res = await join('AB-2CD', { nickname: 'An' });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_ROOM_CODE');
  });

  it('400 VALIDATION_ERROR for an invalid nickname', async () => {
    const room = await roomWithHost();

    const res = await join(room.roomCode, { nickname: 'Bảo 😀' });

    expect(res.status).toBe(400);
    expect(res.body.error.details[0]).toEqual({ field: 'nickname', rule: 'charset' });
  });

  it('404 ROOM_NOT_FOUND', async () => {
    const res = await join(await unusedRoomCode(), { nickname: 'An' });

    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('ROOM_NOT_FOUND');
  });

  it('410 ROOM_CLOSED', async () => {
    const room = await roomWithHost({ status: 'CLOSED' });

    const res = await join(room.roomCode, { nickname: 'An' });

    expect(res.status).toBe(410);
    expect(res.body.error.code).toBe('ROOM_CLOSED');
  });

  it.each([
    ['status EXPIRED', { status: 'EXPIRED' as const }],
    ['expiresAt passed', { expiresAt: new Date(Date.now() - 1000) }],
  ])('410 ROOM_EXPIRED when %s', async (_case, options) => {
    const room = await roomWithHost(options);

    const res = await join(room.roomCode, { nickname: 'An' });

    expect(res.status).toBe(410);
    expect(res.body.error.code).toBe('ROOM_EXPIRED');
  });

  it('409 ROOM_FULL when 10 participants hold a place, grace period included', async () => {
    const room = await roomWithHost();
    for (let i = 1; i <= 8; i++) await insertParticipant(room.id, `Guest ${i}`);
    await insertParticipant(room.id, 'Away', { connectionStatus: 'GRACE_PERIOD' });

    const res = await join(room.roomCode, { nickname: 'An' });

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('ROOM_FULL');
  });

  it.each([
    ['exact', 'Bảo', 'Bảo'],
    ['different case', 'Bảo', 'bẢO'],
    ['extra spaces', 'Bảo Nguyễn', '  Bảo   Nguyễn '],
  ])('409 NICKNAME_TAKEN – %s', async (_case, existing, requested) => {
    const room = await roomWithHost();
    await insertParticipant(room.id, existing);

    const res = await join(room.roomCode, { nickname: requested });

    expect(res.status).toBe(409);
    expect(res.body.error).toMatchObject({
      code: 'NICKNAME_TAKEN',
      details: [{ field: 'nickname', rule: 'unique' }],
    });
  });

  it('409 NICKNAME_TAKEN when the name belongs to someone in grace period', async () => {
    const room = await roomWithHost();
    await insertParticipant(room.id, 'Bảo', { connectionStatus: 'GRACE_PERIOD' });

    const res = await join(room.roomCode, { nickname: 'bảo' });

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('NICKNAME_TAKEN');
  });

  it('the same nickname is free in another room', async () => {
    const roomA = await roomWithHost();
    const roomB = await roomWithHost();
    await insertParticipant(roomA.id, 'Bảo');

    const res = await join(roomB.roomCode, { nickname: 'Bảo' });

    expect(res.status).toBe(201);
  });
});

describe('concurrent joins (FR-10, NFR-04)', () => {
  it('12 joins at a room holding only the Host → exactly 9 succeed, 3 ROOM_FULL', async () => {
    const room = await roomWithHost();

    const responses = await Promise.all(
      Array.from({ length: 12 }, (_, i) => join(room.roomCode, { nickname: `Guest ${i + 1}` })),
    );

    const statuses = responses.map((res) => res.status).sort();
    expect(statuses.filter((s) => s === 201)).toHaveLength(9);
    expect(responses.filter((res) => res.body.error?.code === 'ROOM_FULL')).toHaveLength(3);
    expect(await prisma.participant.count({ where: { roomId: room.id } })).toBe(10);
  });

  it('"An" and "an" at the same time → 1 succeeds, 1 NICKNAME_TAKEN', async () => {
    const room = await roomWithHost();

    const responses = await Promise.all([
      join(room.roomCode, { nickname: 'An' }),
      join(room.roomCode, { nickname: 'an' }),
    ]);

    expect(responses.map((res) => res.status).sort()).toEqual([201, 409]);
    expect(responses.find((res) => res.status === 409)?.body.error.code).toBe('NICKNAME_TAKEN');
    expect(await prisma.participant.count({ where: { roomId: room.id } })).toBe(2);
  });
});
