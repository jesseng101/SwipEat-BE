import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';

import { createApp } from '../src/app.js';
import { prisma } from '../src/lib/prisma.js';
import { deleteRooms, insertParticipant, insertRoom } from './helpers/db.js';

const app = createApp();
const created = new Set<string>();

async function roomWithHost() {
  const room = await insertRoom();
  created.add(room.roomCode);
  await insertParticipant(room.id, 'HostUser', { role: 'HOST' });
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

describe('Use Case Concurrency: POST /api/v1/rooms/:roomCode/participants', () => {
  it('chính xác 9 trong số 12 request thành công khi phòng chỉ mới có Host (tối đa 10 người)', async () => {
    const room = await roomWithHost();

    // Gửi 12 request đồng thời
    const responses = await Promise.all(
      Array.from({ length: 12 }, (_, i) => join(room.roomCode, { nickname: `Member ${i + 1}` })),
    );

    const successes = responses.filter((res) => res.status === 201);
    const roomFulls = responses.filter((res) => res.body.error?.code === 'ROOM_FULL');

    expect(successes).toHaveLength(9);
    expect(roomFulls).toHaveLength(3);

    // Kiểm tra tổng số lượng trong DB đúng bằng 10 (1 Host + 9 Guests)
    const count = await prisma.participant.count({ where: { roomId: room.id } });
    expect(count).toBe(10);
  });

  it('xử lý race condition khi 2 người cùng nhập nickname giống nhau ("Bảo" và "bảo")', async () => {
    const room = await roomWithHost();

    const responses = await Promise.all([
      join(room.roomCode, { nickname: 'Bảo' }),
      join(room.roomCode, { nickname: 'bảo' }),
    ]);

    const statuses = responses.map((r) => r.status).sort();
    expect(statuses).toEqual([201, 409]);

    const errorResponse = responses.find((r) => r.status === 409);
    expect(errorResponse?.body.error.code).toBe('NICKNAME_TAKEN');

    const count = await prisma.participant.count({ where: { roomId: room.id } });
    expect(count).toBe(2);
  });
});
