// E3-T16: eligibility matrix. Every Epic 3 voting endpoint must refuse the same callers with
// the same status and error code, and a refusal must not leak deck, ballot or roster data.

import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';

import { createApp } from '../src/app.js';
import { hashToken } from '../src/lib/crypto.js';
import { prisma } from '../src/lib/prisma.js';
import { insertParticipant } from './helpers/db.js';
import { cleanupEpic3Rooms, createTrackedLockedDeck } from './helpers/epic3.js';
import type { LockedDeckFixture } from './helpers/epic3.js';

const app = createApp();

afterAll(async () => {
  await cleanupEpic3Rooms();
});

const base = (code: string) => `/api/v1/rooms/${encodeURIComponent(code)}/voting`;

type Call = (f: LockedDeckFixture, token: string | null) => request.Test;

const withAuth = (t: request.Test, token: string | null) =>
  token === null ? t : t.set('Authorization', `Bearer ${token}`);

const ballotBody = (f: LockedDeckFixture) => ({
  roundId: f.round.id,
  deckId: f.deck.id,
  deckVersion: f.deck.version,
  choices: f.deck.places.map((p) => ({ placeId: p.placeId, decision: 'LIKE' })),
  superLikePlaceId: f.deck.places[0]!.placeId,
});

const endpoints: Array<{ name: string; call: Call }> = [
  {
    name: 'GET voting entry',
    call: (f, t) => withAuth(request(app).get(base(f.room.roomCode)), t),
  },
  {
    name: 'GET voting/status',
    call: (f, t) => withAuth(request(app).get(`${base(f.room.roomCode)}/status`), t),
  },
  {
    name: 'POST voting/ballot',
    call: (f, t) =>
      withAuth(request(app).post(`${base(f.room.roomCode)}/ballot`), t).send(ballotBody(f)),
  },
  {
    name: 'GET voting/ballot/me',
    call: (f, t) => withAuth(request(app).get(`${base(f.room.roomCode)}/ballot/me`), t),
  },
];

/** Private data that no refusal may contain. */
function expectNoLeak(f: LockedDeckFixture, body: unknown) {
  const text = JSON.stringify(body);
  expect(text).not.toContain(f.deck.id);
  for (const p of f.deck.places) expect(text).not.toContain(p.placeId);
  for (const key of ['places', 'choices', 'ballot', 'roster', 'superLikePlaceId']) {
    expect(body).not.toHaveProperty(key);
  }
}

interface Scenario {
  name: string;
  status: number;
  code: string;
  /** Prepare the room and return the token of the caller under test. */
  arrange: (f: LockedDeckFixture) => Promise<string | null>;
}

const scenarios: Scenario[] = [
  {
    name: 'no token',
    status: 401,
    code: 'INVALID_SESSION',
    arrange: async () => null,
  },
  {
    name: 'late joiner (not a round member)',
    status: 403,
    code: 'NOT_ROUND_PARTICIPANT',
    arrange: async (f) => {
      const token = `late-${Date.now()}-${Math.random()}`;
      await insertParticipant(f.room.id, 'LateJoiner', { role: 'GUEST' });
      await prisma.participant.updateMany({
        where: { roomId: f.room.id, nickname: 'LateJoiner' },
        data: { sessionTokenHash: hashToken(token) },
      });
      return token;
    },
  },
  {
    name: 'excluded participant',
    status: 403,
    code: 'NOT_ROUND_PARTICIPANT',
    arrange: async (f) => {
      await prisma.roundParticipant.update({
        where: {
          roundId_participantId: { roundId: f.round.id, participantId: f.guests[0]!.id },
        },
        data: { excluded: true },
      });
      return f.guests[0]!.token;
    },
  },
  {
    name: 'closed room',
    status: 410,
    code: 'ROOM_CLOSED',
    arrange: async (f) => {
      await prisma.room.update({
        where: { id: f.room.id },
        data: { status: 'CLOSED', closedAt: new Date() },
      });
      return f.host.token;
    },
  },
  {
    name: 'expired room',
    status: 410,
    code: 'ROOM_EXPIRED',
    arrange: async (f) => {
      await prisma.room.update({
        where: { id: f.room.id },
        data: { expiresAt: new Date(Date.now() - 1000) },
      });
      return f.host.token;
    },
  },
  {
    name: 'round still collecting (deck not ready)',
    status: 409,
    code: 'ROUND_NOT_READY',
    arrange: async (f) => {
      await prisma.round.update({ where: { id: f.round.id }, data: { phase: 'COLLECTING' } });
      return f.host.token;
    },
  },
];

describe('Epic 3 eligibility matrix (all voting endpoints agree)', () => {
  for (const scenario of scenarios) {
    describe(scenario.name, () => {
      for (const endpoint of endpoints) {
        it(`${endpoint.name} -> ${scenario.status} ${scenario.code}, no data leaked`, async () => {
          const f = await createTrackedLockedDeck({ cardCount: 12 });
          const token = await scenario.arrange(f);
          const res = await endpoint.call(f, token);
          expect([res.status, res.body.error?.code]).toEqual([scenario.status, scenario.code]);
          expectNoLeak(f, res.body);
          // A refusal never stores a ballot.
          expect(await prisma.ballot.count({ where: { roundId: f.round.id } })).toBe(0);
        });
      }
    });
  }

  it('an eligible member is accepted by every endpoint (control)', async () => {
    const f = await createTrackedLockedDeck({ cardCount: 12 });
    const guest = f.guests[0]!.token;
    expect((await endpoints[0]!.call(f, guest)).status).toBe(200);
    expect((await endpoints[1]!.call(f, guest)).status).toBe(200);
    expect((await endpoints[3]!.call(f, guest)).status).toBe(200);
    expect((await endpoints[2]!.call(f, guest)).status).toBe(201);
  });
});
