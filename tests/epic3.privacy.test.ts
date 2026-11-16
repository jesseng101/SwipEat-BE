// E3-T16: privacy of votes (NFR-02, FR-14). Choices and Super Like are private to their owner:
// no other endpoint, roster entry or socket event may carry them, and events stay inside the room.

import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

import { io as connect, type Socket } from 'socket.io-client';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { createApp } from '../src/app.js';
import { initSocket, stopExpiryJob } from '../src/modules/lobby/lobby.gateway.js';
import { cleanupEpic3Rooms, createTrackedLockedDeck } from './helpers/epic3.js';
import type { LockedDeckFixture } from './helpers/epic3.js';

const app = createApp();
const server = createServer(app);
let baseUrl = '';
const sockets: Socket[] = [];

beforeAll(async () => {
  initSocket(server);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  baseUrl = `http://localhost:${(server.address() as AddressInfo).port}`;
});

afterEach(() => {
  for (const s of sockets.splice(0)) s.disconnect();
});

afterAll(async () => {
  stopExpiryJob();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await cleanupEpic3Rooms();
});

const base = (code: string) => `/api/v1/rooms/${encodeURIComponent(code)}/voting`;
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

type Decision = 'LIKE' | 'PASS';

function bodyFor(f: LockedDeckFixture, decide: (i: number) => Decision, superLike: number | null) {
  return {
    roundId: f.round.id,
    deckId: f.deck.id,
    deckVersion: f.deck.version,
    choices: f.deck.places.map((p, i) => ({ placeId: p.placeId, decision: decide(i) })),
    superLikePlaceId: superLike === null ? null : f.deck.places[superLike]!.placeId,
  };
}

async function listen(token: string) {
  const socket = connect(baseUrl, { auth: { token }, transports: ['websocket'] });
  sockets.push(socket);
  const received: Array<{ event: string; payload: unknown }> = [];
  socket.onAny((event: string, payload: unknown) => received.push({ event, payload }));
  await new Promise<void>((resolve, reject) => {
    socket.once('connect', resolve);
    socket.once('connect_error', reject);
  });
  await new Promise((r) => setTimeout(r, 150));
  return received;
}

const ROSTER_KEYS = ['displayName', 'isHost', 'participantId', 'status'];

function expectStatusOnly(payload: unknown) {
  const p = payload as { roster: Array<Record<string, unknown>> };
  expect(Object.keys(p).sort()).toEqual(['roster', 'roundId', 'updatedAt']);
  for (const entry of p.roster) expect(Object.keys(entry).sort()).toEqual(ROSTER_KEYS);
}

describe('Epic 3 vote privacy', () => {
  it('a member never sees another member choices, Super Like or progress anywhere', async () => {
    const f = await createTrackedLockedDeck({ cardCount: 12, participantCount: 3 });
    const [host, guestA, guestB] = [f.host, f.guests[0]!, f.guests[1]!];

    await request(app)
      .post(`${base(f.room.roomCode)}/ballot`)
      .set(bearer(guestA.token))
      .send(bodyFor(f, (i) => (i % 2 === 0 ? 'LIKE' : 'PASS'), 2))
      .expect(201);

    const forbiddenKeys = [
      'choices',
      'decision',
      'superLikePlaceId',
      'superLike',
      'progress',
      'cursor',
      'ballot',
      'likes',
      'passes',
      'tally',
    ];
    const superLikedPlace = f.deck.places[2]!.placeId;

    for (const viewer of [host, guestB]) {
      const entry = await request(app).get(base(f.room.roomCode)).set(bearer(viewer.token));
      const status = await request(app)
        .get(`${base(f.room.roomCode)}/status`)
        .set(bearer(viewer.token));
      const mine = await request(app)
        .get(`${base(f.room.roomCode)}/ballot/me`)
        .set(bearer(viewer.token));
      expect(entry.status).toBe(200);
      expect(status.status).toBe(200);
      expect(mine.status).toBe(200);
      // Other members are visible only as status-only roster rows.
      for (const row of [...entry.body.roster, ...status.body.roster]) {
        expect(Object.keys(row).sort()).toEqual(ROSTER_KEYS);
      }
      // The viewer's own submission state is PENDING and carries no one else's ballot.
      expect(mine.body.myStatus ?? mine.body.status).toBe('PENDING');
      expect(JSON.stringify(mine.body)).not.toContain(superLikedPlace);
      for (const key of forbiddenKeys) {
        expect(status.body).not.toHaveProperty(key);
        expect(entry.body).not.toHaveProperty(key);
      }
      expect(JSON.stringify(status.body)).not.toContain('"decision"');
    }
  });

  it('realtime events are status-only and every member gets the same payload', async () => {
    const f = await createTrackedLockedDeck({ cardCount: 12, participantCount: 3 });
    const feeds = await Promise.all(f.participants.map((p) => listen(p.token)));

    await request(app)
      .post(`${base(f.room.roomCode)}/ballot`)
      .set(bearer(f.guests[0]!.token))
      .send(bodyFor(f, () => 'LIKE', 0))
      .expect(201);
    await request(app)
      .post(`${base(f.room.roomCode)}/ballot`)
      .set(bearer(f.guests[1]!.token))
      .send(bodyFor(f, () => 'PASS', null))
      .expect(201);

    await new Promise((r) => setTimeout(r, 400));
    const statusEvents = feeds.map((feed) => feed.filter((e) => e.event === 'vote:status-changed'));
    for (const events of statusEvents) {
      expect(events).toHaveLength(2);
      for (const e of events) expectStatusOnly(e.payload);
    }
    // Same final snapshot for every member (no per-recipient private data).
    const last = statusEvents.map((events) => JSON.stringify(events.at(-1)!.payload));
    expect(new Set(last).size).toBe(1);

    const everything = JSON.stringify(feeds.flat());
    for (const p of f.deck.places) expect(everything).not.toContain(p.placeId);
    expect(everything).not.toContain('"decision"');
  });

  it('events stay inside the room: another room hears nothing about this vote', async () => {
    const a = await createTrackedLockedDeck({ cardCount: 12 });
    const b = await createTrackedLockedDeck({ cardCount: 12 });
    const bystander = await listen(b.host.token);
    const own = await listen(a.host.token);

    await request(app)
      .post(`${base(a.room.roomCode)}/ballot`)
      .set(bearer(a.host.token))
      .send(bodyFor(a, () => 'LIKE', 0))
      .expect(201);
    await new Promise((r) => setTimeout(r, 400));

    expect(own.some((e) => e.event === 'vote:status-changed')).toBe(true);
    expect(bystander.filter((e) => e.event === 'vote:status-changed')).toHaveLength(0);
  });

  it('a rejected submit emits nothing and leaks nothing', async () => {
    const f = await createTrackedLockedDeck({ cardCount: 12 });
    const feed = await listen(f.guests[0]!.token);
    const bad = bodyFor(f, () => 'LIKE', 0);
    bad.choices = bad.choices.slice(1); // INCOMPLETE
    const res = await request(app)
      .post(`${base(f.room.roomCode)}/ballot`)
      .set(bearer(f.host.token))
      .send(bad);
    expect(res.status).toBe(422);
    // The 422 may name the offending place ids (contract) but never roster or ballot data.
    for (const key of ['roster', 'choices', 'ballot', 'acceptedBallot']) {
      expect(res.body).not.toHaveProperty(key);
      expect(res.body.error).not.toHaveProperty(key);
    }
    await new Promise((r) => setTimeout(r, 300));
    expect(feed.filter((e) => e.event === 'vote:status-changed')).toHaveLength(0);
  });

  it('a repeated identical submit returns 200 and emits no second status event', async () => {
    const f = await createTrackedLockedDeck({ cardCount: 12, participantCount: 3 });
    const feed = await listen(f.host.token);
    const body = bodyFor(f, () => 'LIKE', 0);
    const send = () =>
      request(app)
        .post(`${base(f.room.roomCode)}/ballot`)
        .set(bearer(f.guests[0]!.token))
        .send(body);
    await send().expect(201);
    await new Promise((r) => setTimeout(r, 400));
    const before = feed.filter((e) => e.event === 'vote:status-changed').length;
    expect(before).toBe(1);

    await send().expect(200);
    await new Promise((r) => setTimeout(r, 400));
    expect(feed.filter((e) => e.event === 'vote:status-changed')).toHaveLength(before);
  });
});
