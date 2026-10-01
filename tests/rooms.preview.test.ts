import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';

import { createApp } from '../src/app.js';
import { deleteRooms, insertParticipant, insertRoom, unusedRoomCode } from './helpers/db.js';

const app = createApp();
const created = new Set<string>();

async function room(options?: Parameters<typeof insertRoom>[0]) {
  const inserted = await insertRoom(options);
  created.add(inserted.roomCode);
  return inserted;
}

afterAll(async () => {
  await deleteRooms(created);
});

describe('GET /api/v1/rooms/:roomCode', () => {
  it('200 with the RoomPreviewDto, counting guests in grace period', async () => {
    const r = await room();
    await insertParticipant(r.id, 'Thy', { role: 'HOST' });
    await insertParticipant(r.id, 'Bảo', { connectionStatus: 'GRACE_PERIOD' });

    const res = await request(app).get(`/api/v1/rooms/${r.roomCode}`);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      room: {
        roomCode: r.roomCode,
        referencePoint: { lat: r.refLat, lng: r.refLng, label: r.refLabel },
        participantCount: 2,
        maxParticipants: 10,
        expiresAt: r.expiresAt.toISOString(),
      },
    });
  });

  it('accepts a lower-case code with spaces around it', async () => {
    const r = await room();

    const res = await request(app).get(
      `/api/v1/rooms/${encodeURIComponent(` ${r.roomCode.toLowerCase()} `)}`,
    );

    expect(res.status).toBe(200);
    expect(res.body.room.roomCode).toBe(r.roomCode);
  });

  it.each(['AB12C', 'AB12CDE', 'AB-2CD', 'AB 2CD'])(
    '400 INVALID_ROOM_CODE for %j',
    async (code) => {
      const res = await request(app).get(`/api/v1/rooms/${encodeURIComponent(code)}`);

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('INVALID_ROOM_CODE');
    },
  );

  it('404 ROOM_NOT_FOUND', async () => {
    const res = await request(app).get(`/api/v1/rooms/${await unusedRoomCode()}`);

    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('ROOM_NOT_FOUND');
  });

  it('410 ROOM_CLOSED', async () => {
    const r = await room({ status: 'CLOSED' });

    const res = await request(app).get(`/api/v1/rooms/${r.roomCode}`);

    expect(res.status).toBe(410);
    expect(res.body.error.code).toBe('ROOM_CLOSED');
  });

  it('410 ROOM_EXPIRED when status is EXPIRED', async () => {
    const r = await room({ status: 'EXPIRED' });

    const res = await request(app).get(`/api/v1/rooms/${r.roomCode}`);

    expect(res.status).toBe(410);
    expect(res.body.error.code).toBe('ROOM_EXPIRED');
  });

  it('410 ROOM_EXPIRED when expiresAt passed before the job ran', async () => {
    const r = await room({ expiresAt: new Date(Date.now() - 1000) });

    const res = await request(app).get(`/api/v1/rooms/${r.roomCode}`);

    expect(res.status).toBe(410);
    expect(res.body.error.code).toBe('ROOM_EXPIRED');
  });

  it('409 ROOM_FULL with 10 participants, including one in grace period', async () => {
    const r = await room();
    await insertParticipant(r.id, 'Host', { role: 'HOST' });
    for (let i = 1; i <= 8; i++) await insertParticipant(r.id, `Guest ${i}`);
    await insertParticipant(r.id, 'Away', { connectionStatus: 'GRACE_PERIOD' });

    const res = await request(app).get(`/api/v1/rooms/${r.roomCode}`);

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('ROOM_FULL');
  });
});
