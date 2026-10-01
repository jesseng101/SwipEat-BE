import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { createApp } from '../src/app.js';
import * as crypto from '../src/lib/crypto.js';
import { deleteRooms, insertRoom, validReferencePoint } from './helpers/db.js';

vi.mock('../src/lib/crypto.js', { spy: true });

const app = createApp();
const created = new Set<string>();
let takenCode: string;

beforeAll(async () => {
  takenCode = (await insertRoom()).roomCode;
  created.add(takenCode);
});

afterAll(async () => {
  await deleteRooms(created);
});

describe('POST /api/v1/rooms – room code collisions (FR-04)', () => {
  it('retries with a new code and succeeds without the Host resubmitting', async () => {
    const generate = vi.mocked(crypto.generateRoomCode);
    generate.mockClear();
    generate.mockReturnValueOnce(takenCode).mockReturnValueOnce(takenCode);

    const res = await request(app)
      .post('/api/v1/rooms')
      .send({ nickname: 'Thy', referencePoint: validReferencePoint });
    created.add(res.body.room?.roomCode);

    expect(res.status).toBe(201);
    expect(res.body.room.roomCode).not.toBe(takenCode);
    expect(generate).toHaveBeenCalledTimes(3);
  });

  it('503 ROOM_CODE_UNAVAILABLE after 5 collisions', async () => {
    const generate = vi.mocked(crypto.generateRoomCode);
    generate.mockClear();
    generate.mockReturnValue(takenCode);

    const res = await request(app)
      .post('/api/v1/rooms')
      .send({ nickname: 'Thy', referencePoint: validReferencePoint });
    const attempts = generate.mock.calls.length;
    generate.mockReset();

    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('ROOM_CODE_UNAVAILABLE');
    expect(attempts).toBe(5);
  });
});
