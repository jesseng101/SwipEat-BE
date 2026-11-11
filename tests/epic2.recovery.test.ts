// T09 / T16: dead rooms on the read endpoints, and what several clients see after a deck exists.
// Real Postgres and real routes; no mocks.

import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { prisma } from '../src/lib/prisma.js';
import { ensureSeedPlaces } from '../src/modules/place/place.seed.js';
import { deleteRooms } from './helpers/db.js';
import { app, as, created, generate, getDeck, readyRoom, url } from './helpers/epic2.js';

beforeAll(async () => {
  await ensureSeedPlaces();
});
afterAll(async () => {
  await deleteRooms(created);
});

const state = (code: string, m: Parameters<typeof as>[0]) =>
  request(app).get(url(code, '/context/state')).set(as(m));

describe('dead rooms on the read endpoints', () => {
  it.each([
    ['CLOSED', { status: 'CLOSED' as const }, 'ROOM_CLOSED'],
    ['EXPIRED status', { status: 'EXPIRED' as const }, 'ROOM_EXPIRED'],
    ['expiresAt passed', { expiresAt: new Date(Date.now() - 1000) }, 'ROOM_EXPIRED'],
  ])('%s: 410 on /context/state and /deck', async (_case, data, code) => {
    const { room, host } = await readyRoom();
    await generate(room.roomCode, host);
    await prisma.room.update({ where: { id: room.id }, data });

    for (const res of [await state(room.roomCode, host), await getDeck(room.roomCode, host)]) {
      expect(res.status).toBe(410);
      expect(res.body.error.code).toBe(code);
    }
  });
});

describe('several clients after the deck is ready', () => {
  it('every in-round client recovers the same deck; the state matches GET /deck', async () => {
    const { room, host, guests } = await readyRoom(4);
    const gen = await generate(room.roomCode, host);
    expect(gen.status).toBe(201);

    for (const m of [host, ...guests]) {
      const [s, d] = await Promise.all([state(room.roomCode, m), getDeck(room.roomCode, m)]);
      expect(s.status).toBe(200);
      expect(s.body.round.phase).toBe('DECK_READY');
      expect(s.body.deck).toEqual(gen.body.deck);
      expect(d.body.deck).toEqual(gen.body.deck);
    }
  });

  it('concurrent reconnects (state) all agree while the Host repeats generate', async () => {
    const { room, host, guests } = await readyRoom(4);
    await generate(room.roomCode, host);
    const results = await Promise.all([
      ...[host, ...guests].map((m) => state(room.roomCode, m)),
      generate(room.roomCode, host),
    ]);
    const states = results.slice(0, 4);
    const repeat = results[4]!;
    expect(repeat.status).toBe(200);
    for (const s of states) expect(s.body.deck).toEqual(repeat.body.deck);
  });

  it('a late joiner has no deck in state or GET /deck, while members still do', async () => {
    const { room, host, guests } = await readyRoom(3);
    await generate(room.roomCode, host);
    // Through the real join route: the round is already running, so this is a late joiner.
    const joined = await request(app)
      .post(`/api/v1/rooms/${room.roomCode}/participants`)
      .send({ nickname: 'Late Joiner' });
    expect(joined.status).toBe(201);
    const lateMember = {
      id: joined.body.participant.participantId as string,
      token: joined.body.participantToken as string,
    };

    const s = await state(room.roomCode, lateMember);
    expect(s.status).toBe(200);
    expect(s.body.deck).toBeNull();
    expect((await getDeck(room.roomCode, lateMember)).status).toBe(403);
    expect((await state(room.roomCode, guests[0]!)).body.deck).not.toBeNull();
  });
});
