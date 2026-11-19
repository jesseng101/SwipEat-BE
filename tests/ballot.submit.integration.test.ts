// E3-T05: Submit Ballot API + My Submission Status. Real HTTP routes, real Postgres, real Socket.IO.

import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

import { io as connect, type Socket } from 'socket.io-client';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { createApp } from '../src/app.js';
import { hashToken } from '../src/lib/crypto.js';
import { prisma } from '../src/lib/prisma.js';
import { initSocket, stopExpiryJob } from '../src/modules/lobby/lobby.gateway.js';
import { insertParticipant, insertRoom } from './helpers/db.js';
import { cleanupEpic3Rooms, createdEpic3Rooms, createTrackedLockedDeck } from './helpers/epic3.js';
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
  vi.restoreAllMocks();
});

afterAll(async () => {
  stopExpiryJob();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await cleanupEpic3Rooms();
});

const base = (code: string) => `/api/v1/rooms/${encodeURIComponent(code)}/voting`;
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

type Decision = 'LIKE' | 'PASS';

function bodyFor(
  f: LockedDeckFixture,
  decide: (i: number) => Decision = (i) => (i % 2 === 0 ? 'LIKE' : 'PASS'),
  superLike: string | null | 'first' = 'first',
) {
  const choices = f.deck.places.map((p, i) => ({ placeId: p.placeId, decision: decide(i) }));
  return {
    roundId: f.round.id,
    deckId: f.deck.id,
    deckVersion: f.deck.version,
    choices,
    superLikePlaceId: superLike === 'first' ? f.deck.places[0]!.placeId : superLike,
  };
}

const post = (f: LockedDeckFixture, token: string, body: unknown) =>
  request(app)
    .post(`${base(f.room.roomCode)}/ballot`)
    .set(bearer(token))
    .send(body as object);

const countBallots = (roundId: string) => prisma.ballot.count({ where: { roundId } });

describe('POST /voting/ballot: accepting', () => {
  it('201 ACCEPTED, then GET /ballot/me, myStatus and roster agree', async () => {
    const f = await createTrackedLockedDeck({ cardCount: 12 });
    const body = bodyFor(f);

    const res = await post(f, f.host.token, body);
    expect(res.status).toBe(201);
    expect(res.body.outcome).toBe('ACCEPTED');
    expect(res.body.myStatus).toBe('SUBMITTED');
    expect(res.body.ballot.roundId).toBe(f.round.id);
    expect(res.body.ballot.deckVersion).toBe(f.deck.version);
    expect(res.body.ballot.superLikePlaceId).toBe(body.superLikePlaceId);
    expect(res.body.ballot.choices).toEqual(body.choices);
    expect(Object.keys(res.body.ballot).sort()).toEqual(
      [
        'acceptedAt',
        'ballotId',
        'choices',
        'deckId',
        'deckVersion',
        'roundId',
        'superLikePlaceId',
      ].sort(),
    );

    const me = await request(app)
      .get(`${base(f.room.roomCode)}/ballot/me`)
      .set(bearer(f.host.token));
    expect(me.status).toBe(200);
    expect(me.body).toEqual({
      roundId: f.round.id,
      myStatus: 'SUBMITTED',
      ballot: res.body.ballot,
    });

    const entry = await request(app).get(base(f.room.roomCode)).set(bearer(f.host.token));
    expect(entry.body.myStatus).toBe('SUBMITTED');
    const guest = f.guests[0]!;
    expect(
      entry.body.roster.find((r: { participantId: string }) => r.participantId === guest.id).status,
    ).toBe('PENDING');
  });

  it('GET /ballot/me is PENDING before submit and never shows another member ballot', async () => {
    const f = await createTrackedLockedDeck({ cardCount: 12 });
    await post(f, f.host.token, bodyFor(f)).expect(201);

    const guestMe = await request(app)
      .get(`${base(f.room.roomCode)}/ballot/me`)
      .set(bearer(f.guests[0]!.token));
    expect(guestMe.status).toBe(200);
    expect(guestMe.body).toEqual({ roundId: f.round.id, myStatus: 'PENDING', ballot: null });
  });

  it('accepts an all-PASS ballot with no Super Like and a 1-card deck', async () => {
    const f = await createTrackedLockedDeck({ cardCount: 12 });
    const res = await post(
      f,
      f.host.token,
      bodyFor(f, () => 'PASS', null),
    );
    expect(res.status).toBe(201);
    expect(res.body.ballot.superLikePlaceId).toBeNull();

    const one = await createTrackedLockedDeck({ cardCount: 1 });
    expect(
      (
        await post(
          one,
          one.host.token,
          bodyFor(one, () => 'LIKE'),
        )
      ).status,
    ).toBe(201);
  });

  it('takes participantId from the token: a body participantId is rejected', async () => {
    const f = await createTrackedLockedDeck({ cardCount: 12 });
    const res = await post(f, f.host.token, {
      ...bodyFor(f),
      participantId: f.guests[0]!.id,
    });
    expect(res.status).toBe(400);
    expect(res.body.error.details).toEqual([{ field: 'participantId', rule: 'unknown_field' }]);
    expect(await countBallots(f.round.id)).toBe(0);
  });

  it('stores the ballot for the caller only', async () => {
    const f = await createTrackedLockedDeck({ cardCount: 12 });
    await post(f, f.guests[0]!.token, bodyFor(f)).expect(201);
    const rows = await prisma.ballot.findMany({ where: { roundId: f.round.id } });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.participantId).toBe(f.guests[0]!.id);
  });
});

describe('POST /voting/ballot: idempotency and lock', () => {
  it('200 ALREADY_ACCEPTED for a reordered resend with another submissionIdentity', async () => {
    const f = await createTrackedLockedDeck({ cardCount: 12 });
    const body = { ...bodyFor(f), submissionIdentity: 'first' };
    const first = await post(f, f.host.token, body);
    expect(first.status).toBe(201);

    const again = await post(f, f.host.token, {
      ...body,
      choices: [...body.choices].reverse(),
      submissionIdentity: 'second',
    });
    expect(again.status).toBe(200);
    expect(again.body.outcome).toBe('ALREADY_ACCEPTED');
    expect(again.body.ballot.ballotId).toBe(first.body.ballot.ballotId);
    expect(again.body.ballot.acceptedAt).toBe(first.body.ballot.acceptedAt);
    expect(await countBallots(f.round.id)).toBe(1);
  });

  it('409 ALREADY_SUBMITTED_CONFLICT with the original ballot for a different ballot', async () => {
    const f = await createTrackedLockedDeck({ cardCount: 12 });
    const first = await post(f, f.host.token, bodyFor(f));
    const different = bodyFor(f, () => 'PASS', null);

    const res = await post(f, f.host.token, different);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('ALREADY_SUBMITTED_CONFLICT');
    expect(res.body.error.details).toEqual([{ field: 'ballot', rule: 'ALREADY_ACCEPTED' }]);
    expect(res.body.error.acceptedBallot).toEqual(first.body.ballot);

    // Same choices but another Super Like is also different.
    const other = bodyFor(f, undefined, f.deck.places[2]!.placeId);
    expect((await post(f, f.host.token, other)).status).toBe(409);
    expect(await countBallots(f.round.id)).toBe(1);
  });

  it('a locked participant gets 409 even for an invalid payload (TD-2) and nothing changes', async () => {
    const f = await createTrackedLockedDeck({ cardCount: 12 });
    const first = await post(f, f.host.token, bodyFor(f));
    const broken = { ...bodyFor(f), choices: bodyFor(f).choices.slice(1) };
    const res = await post(f, f.host.token, broken);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('ALREADY_SUBMITTED_CONFLICT');

    const stored = await prisma.ballot.findFirstOrThrow({
      where: { roundId: f.round.id },
      include: { choices: true },
    });
    expect(stored.id).toBe(first.body.ballot.ballotId);
    expect(stored.choices).toHaveLength(12);
  });

  it('10 parallel equal submits: one 201, nine 200, one row', async () => {
    const f = await createTrackedLockedDeck({ cardCount: 12 });
    const results = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        post(f, f.host.token, { ...bodyFor(f), submissionIdentity: `try-${i}` }),
      ),
    );
    const statuses = results.map((r) => r.status).sort();
    expect(statuses.filter((s) => s === 201)).toHaveLength(1);
    expect(statuses.filter((s) => s === 200)).toHaveLength(9);
    expect(new Set(results.map((r) => r.body.ballot.ballotId)).size).toBe(1);
    expect(await countBallots(f.round.id)).toBe(1);
    expect(await prisma.ballotChoice.count({ where: { ballot: { roundId: f.round.id } } })).toBe(
      12,
    );
  });

  it('10 parallel different submits: exactly one wins, the rest get 409, one row', async () => {
    const f = await createTrackedLockedDeck({ cardCount: 12 });
    const results = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        post(
          f,
          f.host.token,
          bodyFor(f, (n) => (n === i ? 'LIKE' : 'PASS'), null),
        ),
      ),
    );
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    const losers = results.filter((r) => r.status === 409);
    expect(losers).toHaveLength(9);
    const winner = results.find((r) => r.status === 201)!;
    for (const l of losers) {
      expect(l.body.error.code).toBe('ALREADY_SUBMITTED_CONFLICT');
      expect(l.body.error.acceptedBallot.ballotId).toBe(winner.body.ballot.ballotId);
    }
    expect(await countBallots(f.round.id)).toBe(1);
  });
});

describe('POST /voting/ballot: rejections store nothing', () => {
  it('400 VALIDATION_ERROR for malformed JSON and bad shapes', async () => {
    const f = await createTrackedLockedDeck({ cardCount: 12 });
    const raw = await request(app)
      .post(`${base(f.room.roomCode)}/ballot`)
      .set(bearer(f.host.token))
      .set('Content-Type', 'application/json')
      .send('{not json');
    expect(raw.status).toBe(400);
    expect(raw.body.error.code).toBe('VALIDATION_ERROR');

    const missing = await post(f, f.host.token, {});
    expect(missing.status).toBe(400);
    expect(missing.body.error.code).toBe('VALIDATION_ERROR');

    const bad = await post(f, f.host.token, {
      ...bodyFor(f),
      choices: [{ placeId: f.deck.places[0]!.placeId, decision: 'MAYBE' }],
    });
    expect(bad.body.error.details).toEqual([
      { field: 'choices.0.decision', rule: 'unsupported_value' },
    ]);

    const noSuperLikeKey = bodyFor(f) as Record<string, unknown>;
    delete noSuperLikeKey.superLikePlaceId;
    const omitted = await post(f, f.host.token, noSuperLikeKey);
    expect(omitted.body.error.details).toEqual([{ field: 'superLikePlaceId', rule: 'required' }]);
    expect(await countBallots(f.round.id)).toBe(0);
  });

  it('409 DECK_MISMATCH per field (stale round, deck and version)', async () => {
    const f = await createTrackedLockedDeck({ cardCount: 12 });
    const stale = '11111111-1111-4111-8111-111111111111';
    for (const [field, patch] of [
      ['roundId', { roundId: stale }],
      ['deckId', { deckId: stale }],
      ['deckVersion', { deckVersion: f.deck.version + 1 }],
    ] as const) {
      const res = await post(f, f.host.token, { ...bodyFor(f), ...patch });
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('DECK_MISMATCH');
      expect(res.body.error.details).toEqual([{ field, rule: 'MISMATCH' }]);
    }
    expect(await countBallots(f.round.id)).toBe(0);
  });

  it('422 INVALID_BALLOT for INCOMPLETE, DUPLICATE_PLACE, EXTRA_PLACE, INVALID_SUPER_LIKE', async () => {
    const f = await createTrackedLockedDeck({ cardCount: 12 });
    const full = bodyFor(f);
    const ids = f.deck.places.map((p) => p.placeId);

    const incomplete = await post(f, f.host.token, { ...full, choices: full.choices.slice(0, 11) });
    expect(incomplete.status).toBe(422);
    expect(incomplete.body.error.code).toBe('INVALID_BALLOT');
    expect(incomplete.body.error.details).toEqual([
      { field: 'choices', rule: 'INCOMPLETE', placeIds: [ids[11]] },
    ]);

    const dup = await post(f, f.host.token, {
      ...full,
      choices: [...full.choices.slice(0, 11), { placeId: ids[0], decision: 'PASS' }],
    });
    expect(dup.status).toBe(422);
    expect(dup.body.error.details.map((d: { rule: string }) => d.rule)).toEqual([
      'INCOMPLETE',
      'DUPLICATE_PLACE',
    ]);

    const extra = await post(f, f.host.token, {
      ...full,
      choices: [...full.choices.slice(0, 11), { placeId: 'not-in-deck', decision: 'LIKE' }],
    });
    expect(extra.status).toBe(422);
    expect(extra.body.error.details.map((d: { rule: string }) => d.rule)).toEqual([
      'INCOMPLETE',
      'EXTRA_PLACE',
    ]);

    const onPass = await post(f, f.host.token, { ...full, superLikePlaceId: ids[1] });
    expect(onPass.status).toBe(422);
    expect(onPass.body.error.details).toEqual([
      { field: 'superLikePlaceId', rule: 'INVALID_SUPER_LIKE', placeIds: [ids[1]] },
    ]);

    const unknown = await post(f, f.host.token, { ...full, superLikePlaceId: 'not-in-deck' });
    expect(unknown.body.error.details[0].rule).toBe('INVALID_SUPER_LIKE');

    expect(await countBallots(f.round.id)).toBe(0);
    expect(await prisma.ballotChoice.count({ where: { deckId: f.deck.id } })).toBe(0);
  });
});

describe('POST /voting/ballot: guard order (contract 3.1)', () => {
  it('400 INVALID_ROOM_CODE, 401 INVALID_SESSION, 403 NOT_A_PARTICIPANT', async () => {
    const f = await createTrackedLockedDeck({ cardCount: 12 });
    const body = bodyFor(f);

    const badCode = await request(app)
      .post(`${base('bad')}/ballot`)
      .set(bearer(f.host.token))
      .send(body);
    expect(badCode.status).toBe(400);
    expect(badCode.body.error.code).toBe('INVALID_ROOM_CODE');

    const noToken = await request(app)
      .post(`${base(f.room.roomCode)}/ballot`)
      .send(body);
    expect(noToken.status).toBe(401);
    expect(noToken.body.error.code).toBe('INVALID_SESSION');

    const other = await createTrackedLockedDeck({ cardCount: 12 });
    const wrongRoom = await post(f, other.host.token, body);
    expect(wrongRoom.status).toBe(403);
    expect(wrongRoom.body.error.code).toBe('NOT_A_PARTICIPANT');
  });

  it('410 ROOM_CLOSED, 409 CONTEXT_NOT_STARTED, 409 ROUND_NOT_READY, 403 NOT_ROUND_PARTICIPANT', async () => {
    const closed = await createTrackedLockedDeck({ cardCount: 12 });
    await prisma.room.update({
      where: { id: closed.room.id },
      data: { status: 'CLOSED', closedAt: new Date() },
    });
    const c = await post(closed, closed.host.token, bodyFor(closed));
    expect([c.status, c.body.error.code]).toEqual([410, 'ROOM_CLOSED']);

    const noneRoom = await insertRoom();
    createdEpic3Rooms.add(noneRoom.roomCode);
    const noneHostToken = `none-${Date.now()}`;
    const noneHost = await insertParticipant(noneRoom.id, 'Host', { role: 'HOST' });
    await prisma.participant.update({
      where: { id: noneHost.id },
      data: { sessionTokenHash: hashToken(noneHostToken) },
    });
    const n = await request(app)
      .post(`${base(noneRoom.roomCode)}/ballot`)
      .set(bearer(noneHostToken))
      .send(bodyFor(closed));
    expect([n.status, n.body.error.code]).toEqual([409, 'CONTEXT_NOT_STARTED']);

    const cancelled = await createTrackedLockedDeck({ cardCount: 12 });
    const cancelledHostBody = bodyFor(cancelled);
    const firstAccepted = await post(cancelled, cancelled.host.token, cancelledHostBody);
    expect(firstAccepted.status).toBe(201);
    await prisma.round.update({ where: { id: cancelled.round.id }, data: { phase: 'CANCELLED' } });
    const retryAfterCancel = await post(cancelled, cancelled.host.token, cancelledHostBody);
    expect(retryAfterCancel.status).toBe(200);
    expect(retryAfterCancel.body.outcome).toBe('ALREADY_ACCEPTED');
    const cancelledNewRes = await post(cancelled, cancelled.guests[0]!.token, bodyFor(cancelled));
    expect([cancelledNewRes.status, cancelledNewRes.body.error.code]).toEqual([
      409,
      'ROUND_NOT_VOTING',
    ]);
    expect(cancelledNewRes.body.error.round).toMatchObject({
      roundId: cancelled.round.id,
      phase: 'CANCELLED',
    });

    const notReady = await createTrackedLockedDeck({ cardCount: 12 });
    await prisma.round.update({ where: { id: notReady.round.id }, data: { phase: 'COLLECTING' } });
    const r = await post(notReady, notReady.host.token, bodyFor(notReady));
    expect([r.status, r.body.error.code]).toEqual([409, 'ROUND_NOT_READY']);

    const late = await createTrackedLockedDeck({ cardCount: 12 });
    const token = `late-${Date.now()}`;
    await insertParticipant(late.room.id, 'LateJoiner', { role: 'GUEST' });
    await prisma.participant.updateMany({
      where: { roomId: late.room.id, nickname: 'LateJoiner' },
      data: { sessionTokenHash: hashToken(token) },
    });
    const l = await post(late, token, bodyFor(late));
    expect([l.status, l.body.error.code]).toEqual([403, 'NOT_ROUND_PARTICIPANT']);

    const excluded = await createTrackedLockedDeck({ cardCount: 12 });
    await prisma.roundParticipant.update({
      where: {
        roundId_participantId: {
          roundId: excluded.round.id,
          participantId: excluded.guests[0]!.id,
        },
      },
      data: { excluded: true },
    });
    const e = await post(excluded, excluded.guests[0]!.token, bodyFor(excluded));
    expect([e.status, e.body.error.code]).toEqual([403, 'NOT_ROUND_PARTICIPANT']);
    expect(await countBallots(excluded.round.id)).toBe(0);
  });

  it('409 DECK_INVALID for a corrupted deck, before any ballot rule', async () => {
    const f = await createTrackedLockedDeck({ cardCount: 12 });
    await prisma.masterDeck.update({ where: { id: f.deck.id }, data: { size: 5 } });
    const res = await post(f, f.host.token, bodyFor(f));
    expect([res.status, res.body.error.code]).toEqual([409, 'DECK_INVALID']);
  });

  it('GET /ballot/me applies the same guard', async () => {
    const f = await createTrackedLockedDeck({ cardCount: 12 });
    const noToken = await request(app).get(`${base(f.room.roomCode)}/ballot/me`);
    expect(noToken.status).toBe(401);
  });
});

describe('POST /voting/ballot: events and privacy', () => {
  async function listen(f: LockedDeckFixture, token: string) {
    const socket = connect(baseUrl, { auth: { token }, transports: ['websocket'] });
    sockets.push(socket);
    const events: unknown[] = [];
    socket.on('vote:status-changed', (p: unknown) => events.push(p));
    await new Promise<void>((resolve, reject) => {
      socket.once('connect', resolve);
      socket.once('connect_error', reject);
    });
    // Let the gateway finish joining the participant room.
    await new Promise((r) => setTimeout(r, 150));
    void f;
    return events;
  }

  it('emits status-only vote:status-changed once on 201, never on 200 or 409', async () => {
    const f = await createTrackedLockedDeck({ cardCount: 12 });
    const hostEvents = await listen(f, f.host.token);
    const guestEvents = await listen(f, f.guests[0]!.token);

    await post(f, f.host.token, bodyFor(f)).expect(201);
    await vi.waitFor(() => expect(guestEvents).toHaveLength(1));
    expect(hostEvents).toHaveLength(1);

    const payload = guestEvents[0] as { roundId: string; roster: Array<Record<string, unknown>> };
    expect(payload.roundId).toBe(f.round.id);
    expect(Object.keys(payload).sort()).toEqual(['roster', 'roundId', 'updatedAt']);
    const hostEntry = payload.roster.find((r) => r.participantId === f.host.id)!;
    expect(hostEntry.status).toBe('SUBMITTED');
    for (const entry of payload.roster) {
      expect(Object.keys(entry).sort()).toEqual([
        'displayName',
        'isHost',
        'participantId',
        'status',
      ]);
    }
    const text = JSON.stringify(payload);
    expect(text).not.toContain(f.deck.places[0]!.placeId);

    await post(f, f.host.token, bodyFor(f)).expect(200);
    await post(
      f,
      f.host.token,
      bodyFor(f, () => 'PASS', null),
    ).expect(409);
    await new Promise((r) => setTimeout(r, 300));
    expect(guestEvents).toHaveLength(1);
  });

  it('does not log choices or Super Like', async () => {
    const f = await createTrackedLockedDeck({ cardCount: 12 });
    const spies = (['log', 'info', 'warn', 'error'] as const).map((m) =>
      vi.spyOn(console, m).mockImplementation(() => undefined),
    );
    await post(f, f.host.token, bodyFor(f)).expect(201);
    await post(
      f,
      f.host.token,
      bodyFor(f, () => 'PASS', null),
    ).expect(409);
    await new Promise((r) => setTimeout(r, 200));
    const logged = JSON.stringify(spies.flatMap((s) => s.mock.calls));
    for (const p of f.deck.places) expect(logged).not.toContain(p.placeId);
  });
});

describe('POST /voting/ballot: foreign key failures', () => {
  it('a participant that vanished before the insert is INVALID_SESSION and nothing is stored', async () => {
    const { submitBallot } = await import('../src/modules/voting/ballot.submit.js');
    const f = await createTrackedLockedDeck({ cardCount: 12 });
    const input = {
      ...bodyFor(f),
      superLikePlaceId: null,
      submissionIdentity: null,
    } as Parameters<typeof submitBallot>[1];
    const ctx = (participantId: string, roundId = f.round.id) =>
      ({
        room: f.room,
        round: { ...f.round, id: roundId },
        participant: { id: participantId },
        roundParticipant: {},
      }) as unknown as Parameters<typeof submitBallot>[0];

    const ghost = '22222222-2222-4222-8222-222222222222';
    await expect(submitBallot(ctx(ghost), input)).rejects.toMatchObject({
      code: 'INVALID_SESSION',
      httpStatus: 401,
    });

    expect(await countBallots(f.round.id)).toBe(0);
  });
});
