// E3-T16: termination and write guard (E3-T07, BR-18, FR-34, VE-02, VE-22). Real Postgres,
// real HTTP and real Socket.IO.

import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

import { io as connect, type Socket } from 'socket.io-client';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { createApp } from '../src/app.js';
import { prisma } from '../src/lib/prisma.js';
import { registerParticipantChangeHook } from '../src/modules/lobby/lobby.events.js';
import { initSocket, stopExpiryJob } from '../src/modules/lobby/lobby.gateway.js';
import { assertBallotWriteAllowed } from '../src/modules/voting/ballot.submit.js';
import { notifyVotingEligibilityLost } from '../src/modules/voting/voting.events.js';
import { cleanupEpic3Rooms, createTrackedLockedDeck } from './helpers/epic3.js';
import type { LockedDeckFixture } from './helpers/epic3.js';

const app = createApp();
const server = createServer(app);
let baseUrl = '';
const sockets: Socket[] = [];

beforeAll(async () => {
  initSocket(server);
  // server.ts registers this in production; the test app does not load server.ts.
  registerParticipantChangeHook(notifyVotingEligibilityLost);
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

const base = (code: string) => `/api/v1/rooms/${encodeURIComponent(code)}`;
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

function ballotBody(f: LockedDeckFixture) {
  return {
    roundId: f.round.id,
    deckId: f.deck.id,
    deckVersion: f.deck.version,
    choices: f.deck.places.map((p) => ({ placeId: p.placeId, decision: 'LIKE' })),
    superLikePlaceId: f.deck.places[0]!.placeId,
  };
}

const submit = (f: LockedDeckFixture, token: string) =>
  request(app)
    .post(`${base(f.room.roomCode)}/voting/ballot`)
    .set(bearer(token))
    .send(ballotBody(f));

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

describe('voting:terminated (contract 5.2)', () => {
  it('delivers { roundId, reason } to the member only, over a real socket (timeout path)', async () => {
    const f = await createTrackedLockedDeck({ cardCount: 12, participantCount: 3 });
    const target = f.guests[0]!;
    const targetFeed = await listen(target.token);
    const otherFeed = await listen(f.guests[1]!.token);
    const hostFeed = await listen(f.host.token);

    await notifyVotingEligibilityLost(f.room.id, {
      type: 'PARTICIPANT_TIMED_OUT',
      participantId: target.id,
    });
    await new Promise((r) => setTimeout(r, 400));

    const terminated = (feed: typeof targetFeed) =>
      feed.filter((e) => e.event === 'voting:terminated');
    expect(terminated(targetFeed).map((e) => e.payload)).toEqual([
      { roundId: f.round.id, reason: 'ELIGIBILITY_LOST' },
    ]);
    expect(terminated(otherFeed)).toHaveLength(0);
    expect(terminated(hostFeed)).toHaveLength(0);
  });

  it('a voluntary leave tells the leaver with session:ended and tells nobody else', async () => {
    // Finding: the leave route disconnects every socket of the leaver and sends session:ended
    // first, so ELIGIBILITY_LOST is not what the leaver's tabs receive on a voluntary leave.
    const f = await createTrackedLockedDeck({ cardCount: 12, participantCount: 3 });
    const leaverFeed = await listen(f.guests[0]!.token);
    const staysFeed = await listen(f.guests[1]!.token);
    const hostFeed = await listen(f.host.token);

    await request(app)
      .delete(`${base(f.room.roomCode)}/participants/me`)
      .set(bearer(f.guests[0]!.token))
      .expect(204);
    await new Promise((r) => setTimeout(r, 500));

    expect(leaverFeed.some((e) => e.event === 'session:ended')).toBe(true);
    for (const feed of [staysFeed, hostFeed]) {
      expect(feed.filter((e) => e.event === 'voting:terminated')).toHaveLength(0);
    }
  });

  it('is not sent when the round is not in a voting phase, or for non-leave events', async () => {
    const f = await createTrackedLockedDeck({ cardCount: 12, participantCount: 3 });
    const feed = await listen(f.guests[0]!.token);
    await notifyVotingEligibilityLost(f.room.id, {
      type: 'PARTICIPANT_DISCONNECTED',
      participantId: f.guests[0]!.id,
    });
    await prisma.round.update({ where: { id: f.round.id }, data: { phase: 'COLLECTING' } });
    await notifyVotingEligibilityLost(f.room.id, {
      type: 'PARTICIPANT_LEFT',
      participantId: f.guests[0]!.id,
    });
    await new Promise((r) => setTimeout(r, 400));
    expect(feed.filter((e) => e.event === 'voting:terminated')).toHaveLength(0);
  });
});

describe('ballot write guard (assertBallotWriteAllowed)', () => {
  const run = (f: LockedDeckFixture, participantId: string, now?: Date) =>
    prisma.$transaction((tx) =>
      assertBallotWriteAllowed(tx, f.room.id, f.round.id, participantId, now),
    );

  it('passes for an eligible member of a DECK_READY round', async () => {
    const f = await createTrackedLockedDeck({ cardCount: 12 });
    await expect(run(f, f.host.id)).resolves.toBeUndefined();
  });

  it('refuses a closed room (ROOM_CLOSED), an expired room (ROOM_EXPIRED)', async () => {
    const closed = await createTrackedLockedDeck({ cardCount: 12 });
    await prisma.room.update({
      where: { id: closed.room.id },
      data: { status: 'CLOSED', closedAt: new Date() },
    });
    await expect(run(closed, closed.host.id)).rejects.toMatchObject({ code: 'ROOM_CLOSED' });

    const expired = await createTrackedLockedDeck({ cardCount: 12 });
    await expect(
      run(expired, expired.host.id, new Date(expired.room.expiresAt.getTime() + 1000)),
    ).rejects.toMatchObject({ code: 'ROOM_EXPIRED' });
  });

  it('refuses a round that is not in voting phase (ROUND_NOT_VOTING for terminal, ROUND_NOT_READY for pre-voting)', async () => {
    const f = await createTrackedLockedDeck({ cardCount: 12 });
    await prisma.round.update({ where: { id: f.round.id }, data: { phase: 'CANCELLED' } });
    await expect(run(f, f.host.id)).rejects.toMatchObject({ code: 'ROUND_NOT_VOTING' });

    await prisma.round.update({ where: { id: f.round.id }, data: { phase: 'COLLECTING' } });
    await expect(run(f, f.host.id)).rejects.toMatchObject({ code: 'ROUND_NOT_READY' });
  });

  it('refuses a participant who is gone (INVALID_SESSION) or excluded (NOT_ROUND_PARTICIPANT)', async () => {
    const f = await createTrackedLockedDeck({ cardCount: 12, participantCount: 3 });
    await prisma.roundParticipant.update({
      where: { roundId_participantId: { roundId: f.round.id, participantId: f.guests[0]!.id } },
      data: { excluded: true },
    });
    await expect(run(f, f.guests[0]!.id)).rejects.toMatchObject({ code: 'NOT_ROUND_PARTICIPANT' });

    await prisma.participant.delete({ where: { id: f.guests[1]!.id } });
    await expect(run(f, f.guests[1]!.id)).rejects.toMatchObject({ code: 'INVALID_SESSION' });
  });

  it('is serialised with Close: a close that commits first is never followed by a ballot', async () => {
    const f = await createTrackedLockedDeck({ cardCount: 12 });
    let release!: () => void;
    const closing = new Promise<void>((resolve) => (release = resolve));
    let locked!: () => void;
    const hasLock = new Promise<void>((resolve) => (locked = resolve));

    // A "Close" transaction takes the room row lock and has not committed yet.
    const closer = prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT room_id FROM rooms WHERE room_id = ${f.room.id}::uuid FOR UPDATE`;
      await tx.room.update({
        where: { id: f.room.id },
        data: { status: 'CLOSED', closedAt: new Date() },
      });
      locked();
      await closing;
    });
    await hasLock;

    // The submit passes the middleware (the room still looks open) and waits on the lock.
    let settled = false;
    const pending = submit(f, f.host.token).then((res) => {
      settled = true;
      return res;
    });
    await new Promise((r) => setTimeout(r, 300));
    // The submit is really blocked on the lock, not just slow or already refused.
    expect(settled).toBe(false);
    release();
    await closer;
    const res = await pending;

    expect([res.status, res.body.error?.code]).toEqual([410, 'ROOM_CLOSED']);
    expect(await prisma.ballot.count({ where: { roundId: f.round.id } })).toBe(0);
  });

  it('20 submits racing a close: every answer is 201 or 410, and the rows match', async () => {
    for (let i = 0; i < 5; i++) {
      const f = await createTrackedLockedDeck({ cardCount: 12, participantCount: 4 });
      const closeIt = prisma.room.update({
        where: { id: f.room.id },
        data: { status: 'CLOSED', closedAt: new Date() },
      });
      const results = await Promise.all([
        ...f.participants.map((p) => submit(f, p.token)),
        closeIt,
      ]);
      const responses = results.slice(0, f.participants.length) as Array<{ status: number }>;
      for (const r of responses) expect([201, 410]).toContain(r.status);
      const accepted = responses.filter((r) => r.status === 201).length;
      expect(await prisma.ballot.count({ where: { roundId: f.round.id } })).toBe(accepted);
    }
  });
});
