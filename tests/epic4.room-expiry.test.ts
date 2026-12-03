// E4-T09: room expiry and closure rules for the Epic 4 commands (BR-27, AC-05.6, AC-05.7, VE-22).
// Real HTTP routes and real Postgres.

import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';

import { createApp } from '../src/app.js';
import { prisma } from '../src/lib/prisma.js';
import { deleteOldRooms, expireRooms } from '../src/modules/lobby/lobby.service.js';
import { cleanupEpic3Rooms, createTrackedLockedDeck } from './helpers/epic3.js';
import type { LockedDeckFixture } from './helpers/epic3.js';

const app = createApp();
afterAll(cleanupEpic3Rooms);

const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
const path = (f: LockedDeckFixture, tail: string) =>
  `/api/v1/rooms/${encodeURIComponent(f.room.roomCode)}${tail}`;
const members = (f: LockedDeckFixture) => [f.host, ...f.guests];

async function votingFixture(participantCount = 3) {
  const f = await createTrackedLockedDeck({ cardCount: 12, participantCount });
  await prisma.round.update({ where: { id: f.round.id }, data: { phase: 'VOTING' } });
  return f;
}
function ballot(f: LockedDeckFixture, likes: number[]) {
  return {
    roundId: f.round.id,
    deckId: f.deck.id,
    deckVersion: f.deck.version,
    choices: f.deck.places.map((p, i) => ({
      placeId: p.placeId,
      decision: likes.includes(i) ? 'LIKE' : 'PASS',
    })),
    superLikePlaceId: null,
  };
}
const submit = (f: LockedDeckFixture, who: number, likes: number[]) =>
  request(app)
    .post(path(f, '/voting/ballot'))
    .set(bearer(members(f)[who]!.token))
    .send(ballot(f, likes));
const hostPost = (f: LockedDeckFixture, tail: string) =>
  request(app).post(path(f, tail)).set(bearer(f.host.token)).send({ confirm: true });
const results = (f: LockedDeckFixture) =>
  prisma.roundResult.count({ where: { roundId: f.round.id } });
const phaseOf = async (f: LockedDeckFixture) =>
  (await prisma.round.findUniqueOrThrow({ where: { id: f.round.id } })).phase;
const expire = (f: LockedDeckFixture) =>
  prisma.room.update({
    where: { id: f.room.id },
    data: { expiresAt: new Date(Date.now() - 1000) },
  });

describe('E4-T09 Epic 4 commands on an unavailable room', () => {
  it.each(['/round/force-finish', '/round/abandon'])(
    '%s on an expired room answers ROOM_EXPIRED and changes nothing',
    async (tail) => {
      const f = await votingFixture();
      await submit(f, 1, [0]);
      await submit(f, 2, [0]);
      await expire(f);

      const res = await hostPost(f, tail);
      expect(res.status).toBe(410);
      expect(res.body.error.code).toBe('ROOM_EXPIRED');
      expect(await phaseOf(f)).toBe('VOTING');
      expect(await results(f)).toBe(0);
    },
  );

  it.each(['/round/force-finish', '/round/abandon'])(
    '%s on a closed room answers ROOM_CLOSED and changes nothing',
    async (tail) => {
      const f = await votingFixture();
      await submit(f, 1, [0]);
      await submit(f, 2, [0]);
      await prisma.room.update({
        where: { id: f.room.id },
        data: { status: 'CLOSED', closedAt: new Date() },
      });

      const res = await hostPost(f, tail);
      expect(res.status).toBe(410);
      expect(res.body.error.code).toBe('ROOM_CLOSED');
      expect(await phaseOf(f)).toBe('VOTING');
      expect(await results(f)).toBe(0);
    },
  );
});

describe('E4-T09 a cutoff committed before expiry still settles (AC-05.7, VE-22)', () => {
  it('the expiry job and the retention cleanup leave the stored result untouched', async () => {
    const f = await votingFixture();
    for (const who of [0, 1, 2]) expect((await submit(f, who, [0])).status).toBe(201);
    const before = await prisma.roundResult.findUniqueOrThrow({ where: { roundId: f.round.id } });
    expect(await phaseOf(f)).toBe('RESOLVED');

    await expire(f);
    const expired = await expireRooms();
    expect(expired.map((r) => r.roomCode)).toContain(f.room.roomCode);
    await deleteOldRooms();

    const room = await prisma.room.findUniqueOrThrow({ where: { id: f.room.id } });
    expect(room.status).toBe('EXPIRED');
    const after = await prisma.roundResult.findUniqueOrThrow({ where: { roundId: f.round.id } });
    expect(after.id).toBe(before.id);
    expect(after.winnerPlaceId).toBe(before.winnerPlaceId);
    expect(await phaseOf(f)).toBe('RESOLVED');

    // The expired room refuses new commands and does not create a second result.
    const late = await hostPost(f, '/round/force-finish');
    expect(late.status).toBe(410);
    expect(late.body.error.code).toBe('ROOM_EXPIRED');
    expect(await results(f)).toBe(1);
  });
});
