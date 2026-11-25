// E4-T06 (auto-finalize in Submit Ballot) and E4-T10 (Force Finish): real HTTP routes, real Postgres.

import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';

import { createApp } from '../src/app.js';
import { prisma } from '../src/lib/prisma.js';
import { cleanupEpic3Rooms, createTrackedLockedDeck } from './helpers/epic3.js';
import type { LockedDeckFixture } from './helpers/epic3.js';

const app = createApp();
afterAll(cleanupEpic3Rooms);

const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
const roomPath = (f: LockedDeckFixture, tail: string) =>
  `/api/v1/rooms/${encodeURIComponent(f.room.roomCode)}${tail}`;

async function votingFixture(participantCount = 3) {
  const f = await createTrackedLockedDeck({ cardCount: 12, participantCount });
  await prisma.round.update({ where: { id: f.round.id }, data: { phase: 'VOTING' } });
  return f;
}
const members = (f: LockedDeckFixture) => [f.host, ...f.guests];

/** Likes the places at the given indexes, passes the rest. */
function ballot(f: LockedDeckFixture, likes: number[], superLike: number | null = null) {
  return {
    roundId: f.round.id,
    deckId: f.deck.id,
    deckVersion: f.deck.version,
    choices: f.deck.places.map((p, i) => ({
      placeId: p.placeId,
      decision: likes.includes(i) ? 'LIKE' : 'PASS',
    })),
    superLikePlaceId: superLike === null ? null : f.deck.places[superLike]!.placeId,
  };
}
const submit = (f: LockedDeckFixture, who: number, body: object) =>
  request(app)
    .post(roomPath(f, '/voting/ballot'))
    .set(bearer(members(f)[who]!.token))
    .send(body);
const forceFinish = (
  f: LockedDeckFixture,
  who: number,
  body: object | undefined = { confirm: true },
) =>
  request(app)
    .post(roomPath(f, '/round/force-finish'))
    .set(bearer(members(f)[who]!.token))
    .send(body);
const phase = async (f: LockedDeckFixture) =>
  (await prisma.round.findUniqueOrThrow({ where: { id: f.round.id } })).phase;
const resultCount = (f: LockedDeckFixture) =>
  prisma.roundResult.count({ where: { roundId: f.round.id } });

describe('E4-T06 auto-finalize in Submit Ballot', () => {
  it('keeps the round VOTING until the last included voter submits, then resolves', async () => {
    const f = await votingFixture(3);
    expect((await submit(f, 0, ballot(f, [0, 1]))).status).toBe(201);
    expect((await submit(f, 1, ballot(f, [0]))).status).toBe(201);
    expect(await phase(f)).toBe('VOTING');
    expect(await resultCount(f)).toBe(0);

    const last = await submit(f, 2, ballot(f, [0, 2]));
    expect(last.status).toBe(201);
    expect(last.body.outcome).toBe('ACCEPTED');
    expect(await phase(f)).toBe('RESOLVED');

    const result = await prisma.roundResult.findUniqueOrThrow({ where: { roundId: f.round.id } });
    expect(result).toMatchObject({
      trigger: 'ALL_SUBMITTED',
      method: 'DIRECT_SCORE',
      winnerPlaceId: f.deck.places[0]!.placeId,
      acceptedVoterCount: 3,
      includedVoterCount: 3,
    });

    const peer = await request(app).get(roomPath(f, '/round/result')).set(bearer(f.host.token));
    expect(peer.status).toBe(200);
    expect(Object.keys(peer.body)).toHaveLength(12);
  });

  it('rolls a tie through the roulette and stays inside the tied places', async () => {
    const f = await votingFixture(2);
    await submit(f, 0, ballot(f, [1]));
    await submit(f, 1, ballot(f, [2]));
    const result = await prisma.roundResult.findUniqueOrThrow({ where: { roundId: f.round.id } });
    const ids = f.deck.places.map((p) => p.placeId);
    expect(result.method).toBe('ROULETTE');
    expect(result.tiedTopPlaceIds).toEqual([ids[1], ids[2]]);
    expect(result.tiedTopPlaceIds).toContain(result.winnerPlaceId);
    expect(result.tiedTopPlaceIds[result.drawIndex!]).toBe(result.winnerPlaceId);
  });

  it('ends in NO_POSITIVE when nobody liked anything', async () => {
    const f = await votingFixture(2);
    await submit(f, 0, ballot(f, []));
    await submit(f, 1, ballot(f, []));
    expect(await phase(f)).toBe('NO_POSITIVE');
    const result = await prisma.roundResult.findUniqueOrThrow({ where: { roundId: f.round.id } });
    expect(result).toMatchObject({ method: 'NONE', winnerPlaceId: null });
  });

  it('a submit after cutoff is refused, a same-content retry stays ALREADY_ACCEPTED', async () => {
    const f = await votingFixture(3);
    await submit(f, 0, ballot(f, [0]));
    await submit(f, 1, ballot(f, [0]));
    expect((await forceFinish(f, 0)).status).toBe(201);
    const before = await prisma.roundResult.findUniqueOrThrow({ where: { roundId: f.round.id } });

    const late = await submit(f, 2, ballot(f, [3]));
    expect(late.status).toBe(409);
    expect(late.body.error.code).toBe('ROUND_NOT_VOTING');

    const retry = await submit(f, 0, ballot(f, [0]));
    expect(retry.status).toBe(200);
    expect(retry.body.outcome).toBe('ALREADY_ACCEPTED');

    const after = await prisma.roundResult.findUniqueOrThrow({ where: { roundId: f.round.id } });
    expect(after.id).toBe(before.id);
    expect(await prisma.ballot.count({ where: { roundId: f.round.id } })).toBe(2);
  });

  it('the last two voters submitting at once create exactly one result', async () => {
    const f = await votingFixture(3);
    await submit(f, 0, ballot(f, [0]));
    const [a, b] = await Promise.all([submit(f, 1, ballot(f, [0])), submit(f, 2, ballot(f, [1]))]);
    expect([a.status, b.status]).toEqual([201, 201]);
    expect(await resultCount(f)).toBe(1);
    expect(await phase(f)).toBe('RESOLVED');
    expect((await prisma.room.findUniqueOrThrow({ where: { id: f.room.id } })).stateVersion).toBe(
      1,
    );
  });
});

describe('E4-T06 duplicate of the last ballot', () => {
  it('two identical final submits: one 201, one 200 ALREADY_ACCEPTED, one ballot, one result', async () => {
    const f = await votingFixture(3);
    await submit(f, 0, ballot(f, [0]));
    await submit(f, 1, ballot(f, [0]));
    const body = ballot(f, [0]);

    // Hold the room row lock so both requests pass the pre-transaction lookup before either commits.
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const locked = prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT room_id FROM rooms WHERE room_id = ${f.room.id}::uuid FOR UPDATE`;
        await gate;
      },
      { timeout: 20000 },
    );
    await new Promise((r) => setTimeout(r, 200));
    const a = submit(f, 2, body).then((r) => r);
    const b = submit(f, 2, body).then((r) => r);
    await new Promise((r) => setTimeout(r, 500));
    release();
    await locked;
    const res = await Promise.all([a, b]);

    expect(res.map((r) => r.status).sort()).toEqual([200, 201]);
    expect(res.find((r) => r.status === 200)!.body.outcome).toBe('ALREADY_ACCEPTED');
    expect(await prisma.ballot.count({ where: { roundId: f.round.id } })).toBe(3);
    expect(await resultCount(f)).toBe(1);
  });
});

describe('E4-T10 Force Finish', () => {
  it('finishes with 2 of 3 ballots (201), pending voter never counts as Pass', async () => {
    const f = await votingFixture(3);
    await submit(f, 0, ballot(f, [0, 1]));
    await submit(f, 1, ballot(f, [0]));

    const res = await forceFinish(f, 0);
    expect(res.status).toBe(201);
    expect(Object.keys(res.body)).toHaveLength(12);
    expect(res.body).toMatchObject({
      phase: 'RESOLVED',
      trigger: 'HOST_FORCE_FINISH',
      method: 'DIRECT_SCORE',
      includedVoterCount: 3,
      acceptedVoterCount: 2,
      winnerPlaceId: f.deck.places[0]!.placeId,
    });
    expect(await phase(f)).toBe('RESOLVED');
  });

  it('is idempotent: a second call returns 200 with the same result and no new row', async () => {
    const f = await votingFixture(3);
    await submit(f, 0, ballot(f, [0]));
    await submit(f, 1, ballot(f, [0]));
    const first = await forceFinish(f, 0);
    const second = await forceFinish(f, 0);
    expect(second.status).toBe(200);
    expect(second.body.resultId).toBe(first.body.resultId);
    expect(second.body.trigger).toBe('HOST_FORCE_FINISH');
    expect(await resultCount(f)).toBe(1);
  });

  it('returns the AUTO result (200, ALL_SUBMITTED) when the last ballot already won', async () => {
    const f = await votingFixture(2);
    await submit(f, 0, ballot(f, [0]));
    await submit(f, 1, ballot(f, [0]));
    const res = await forceFinish(f, 0);
    expect(res.status).toBe(200);
    expect(res.body.trigger).toBe('ALL_SUBMITTED');
  });

  it('refuses a non-Host with 403 NOT_HOST', async () => {
    const f = await votingFixture(3);
    await submit(f, 0, ballot(f, [0]));
    await submit(f, 1, ballot(f, [0]));
    const res = await forceFinish(f, 1);
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('NOT_HOST');
    expect(await resultCount(f)).toBe(0);
  });

  it('needs at least 2 accepted ballots (409 INSUFFICIENT_ACCEPTED_BALLOTS)', async () => {
    const f = await votingFixture(3);
    await submit(f, 0, ballot(f, [0]));
    const res = await forceFinish(f, 0);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('INSUFFICIENT_ACCEPTED_BALLOTS');
    expect(await phase(f)).toBe('VOTING');
  });

  it('needs confirm: missing is 409, false or wrong type is 400', async () => {
    const f = await votingFixture(3);
    await submit(f, 0, ballot(f, [0]));
    await submit(f, 1, ballot(f, [0]));
    const missing = await forceFinish(f, 0, {});
    expect(missing.status).toBe(409);
    expect(missing.body.error.code).toBe('CONFIRMATION_REQUIRED');
    expect((await forceFinish(f, 0, { confirm: false })).status).toBe(400);
    expect((await forceFinish(f, 0, { confirm: 'yes' })).status).toBe(400);
    expect(await phase(f)).toBe('VOTING');
  });

  it('refuses a cancelled round with 409 ROUND_ALREADY_TERMINAL', async () => {
    const f = await votingFixture(3);
    await submit(f, 0, ballot(f, [0]));
    await submit(f, 1, ballot(f, [0]));
    await prisma.round.update({ where: { id: f.round.id }, data: { phase: 'CANCELLED' } });
    const res = await forceFinish(f, 0);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('ROUND_ALREADY_TERMINAL');
  });

  it('Force Finish racing the last ballot creates exactly one result', async () => {
    const f = await votingFixture(3);
    await submit(f, 0, ballot(f, [0]));
    await submit(f, 1, ballot(f, [0]));
    const [ff, last] = await Promise.all([forceFinish(f, 0), submit(f, 2, ballot(f, [0]))]);
    expect([200, 201]).toContain(ff.status);
    expect(await resultCount(f)).toBe(1);
    expect(await phase(f)).toBe('RESOLVED');
    // The loser of the race never leaves a ballot behind a closed round.
    expect([201, 409]).toContain(last.status);
  });
});
