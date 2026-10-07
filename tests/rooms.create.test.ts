import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';

import { createApp } from '../src/app.js';
import { hashToken } from '../src/lib/crypto.js';
import { prisma } from '../src/lib/prisma.js';
import { deleteRooms, validReferencePoint } from './helpers/db.js';

const app = createApp();
const created = new Set<string>();

function createRoom(body: unknown) {
  return request(app)
    .post('/api/v1/rooms')
    .send(body as object)
    .then((res) => {
      if (res.body?.room?.roomCode) created.add(res.body.room.roomCode);
      return res;
    });
}

afterAll(async () => {
  await deleteRooms(created);
});

describe('POST /api/v1/rooms', () => {
  it('201 with a SessionDto for the Host', async () => {
    const before = Date.now();
    const res = await createRoom({ nickname: '  Thy  ', referencePoint: validReferencePoint });

    expect(res.status).toBe(201);
    const { room, participant, participantToken } = res.body;
    expect(room).toEqual({
      roomCode: expect.stringMatching(/^[A-Z0-9]{6}$/),
      shareUrl: `http://localhost:5173/join/${room.roomCode}`,
      referencePoint: validReferencePoint,
      status: 'ACTIVE',
      maxParticipants: 10,
      participantCount: 1,
      createdAt: expect.any(String),
      expiresAt: expect.any(String),
    });
    expect(participant).toEqual({
      participantId: expect.any(String),
      nickname: 'Thy',
      role: 'HOST',
      connectionStatus: 'CONNECTED',
      joinedAt: expect.any(String),
    });
    expect(participantToken).toMatch(/^[A-Za-z0-9_-]{43}$/);

    const createdAt = Date.parse(room.createdAt);
    expect(createdAt).toBeGreaterThanOrEqual(before - 1000);
    expect(Date.parse(room.expiresAt) - createdAt).toBe(24 * 60 * 60 * 1000);
  });

  it('stores only the SHA-256 hash of the token', async () => {
    const res = await createRoom({ nickname: 'Bảo', referencePoint: validReferencePoint });

    const host = await prisma.participant.findUniqueOrThrow({
      where: { id: res.body.participant.participantId },
    });
    expect(host.sessionTokenHash).toBe(hashToken(res.body.participantToken));
    expect(host.normalizedNickname).toBe('bảo');
    expect(JSON.stringify(res.body)).not.toContain(host.sessionTokenHash);
  });

  it('400 VALIDATION_ERROR for an invalid nickname, pointing at the field', async () => {
    const res = await createRoom({ nickname: 'A', referencePoint: validReferencePoint });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(res.body.error.details[0]).toEqual({ field: 'nickname', rule: 'min_length' });
  });

  it('400 VALIDATION_ERROR for a keycap emoji nickname (BR-02)', async () => {
    const res = await createRoom({ nickname: '1️⃣', referencePoint: validReferencePoint });

    expect(res.status).toBe(400);
    expect(res.body.error.details[0]).toEqual({ field: 'nickname', rule: 'charset' });
  });

  it.each([
    ['missing referencePoint', { nickname: 'Thy' }, 'referencePoint'],
    [
      'missing label',
      { nickname: 'Thy', referencePoint: { lat: 10, lng: 106 } },
      'referencePoint.label',
    ],
    [
      'lat = 200',
      { nickname: 'Thy', referencePoint: { ...validReferencePoint, lat: 200 } },
      'referencePoint.lat',
    ],
  ])('400 VALIDATION_ERROR for %s', async (_case, body, field) => {
    const res = await createRoom(body);

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(res.body.error.details[0].field).toBe(field);
  });

  it('400 VALIDATION_ERROR for a missing body', async () => {
    const res = await request(app).post('/api/v1/rooms');

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });
});
