// E4-T13: concurrency and integration scenarios for auto-finalize, Force Finish and Abandon.
// Real HTTP routes and real Postgres. The invariant in every case: at most one RoundResult.

import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';

import { createApp } from '../src/app.js';
import { prisma } from '../src/lib/prisma.js';
import { cleanupEpic3Rooms, createTrackedLockedDeck } from './helpers/epic3.js';
import type { LockedDeckFixture } from './helpers/epic3.js';

const app = createApp();
afterAll(cleanupEpic3Rooms);

const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
const path = (f: LockedDeckFixture, tail: string) =>
  `/api/v1/rooms/${encodeURIComponent(f.room.roomCode)}${tail}`;
const members = (f: LockedDeckFixture) => [f.host, ...f.guests];

async function votingFixture(participantCount: number) {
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
const roundOf = (f: LockedDeckFixture) =>
  prisma.round.findUniqueOrThrow({ where: { id: f.round.id } });

describe('E4-T13 concurrency', () => {
  it('5 voters submitting at the same time produce one result with 5 counted ballots', async () => {
    const f = await votingFixture(5);
    const res = await Promise.all([0, 1, 2, 3, 4].map((i) => submit(f, i, [i % 3])));
    expect(res.map((r) => r.status)).toEqual([201, 201, 201, 201, 201]);
    expect(await results(f)).toBe(1);
    const result = await prisma.roundResult.findUniqueOrThrow({ where: { roundId: f.round.id } });
    expect(result.acceptedVoterCount).toBe(5);
    expect(result.countedBallotIds).toHaveLength(5);
    expect(result.trigger).toBe('ALL_SUBMITTED');
    expect((await prisma.room.findUniqueOrThrow({ where: { id: f.room.id } })).stateVersion).toBe(
      1,
    );
  });

  it('the same voter double-posting the same ballot creates one ballot', async () => {
    const f = await votingFixture(3);
    const [a, b] = await Promise.all([submit(f, 0, [1]), submit(f, 0, [1])]);
    expect([a.status, b.status].sort()).toEqual([200, 201]);
    expect(await prisma.ballot.count({ where: { roundId: f.round.id } })).toBe(1);
  });

  it('duplicate of the final ballot, overlap controlled: one 201, one 200 ALREADY_ACCEPTED, one ballot, one result', async () => {
    const f = await votingFixture(3);
    await submit(f, 0, [0]);
    await submit(f, 1, [0]);

    // Hold the room lock so both requests pass the pre-transaction lookup before either commits.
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
    const a = submit(f, 2, [0]).then((r) => r);
    const b = submit(f, 2, [0]).then((r) => r);
    await new Promise((r) => setTimeout(r, 500));
    release();
    await locked;
    const res = await Promise.all([a, b]);

    expect(res.map((r) => r.status).sort()).toEqual([200, 201]);
    expect(res.find((r) => r.status === 200)!.body.outcome).toBe('ALREADY_ACCEPTED');
    expect(
      await prisma.ballot.count({ where: { roundId: f.round.id, participantId: f.guests[1]!.id } }),
    ).toBe(1);
    expect(await results(f)).toBe(1);
  });

  it('two Force Finish calls at once create one result, one 201 and one 200', async () => {
    const f = await votingFixture(3);
    await submit(f, 1, [0]);
    await submit(f, 2, [0]);
    const [a, b] = await Promise.all([
      hostPost(f, '/round/force-finish'),
      hostPost(f, '/round/force-finish'),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 201]);
    expect(a.body.resultId).toBe(b.body.resultId);
    expect(await results(f)).toBe(1);
  });

  it('Force Finish vs Abandon with 1 accepted ballot: Abandon wins, no result ever exists', async () => {
    const f = await votingFixture(3);
    await submit(f, 1, [0]);
    const [ff, ab] = await Promise.all([
      hostPost(f, '/round/force-finish'),
      hostPost(f, '/round/abandon'),
    ]);
    expect(ff.status).toBe(409);
    expect(ab.status).toBe(200);
    expect((await roundOf(f)).phase).toBe('CANCELLED');
    expect(await results(f)).toBe(0);
  });

  it('Abandon vs the 2nd ballot: either Abandon wins and the ballot is refused, or the ballot wins and Abandon is refused', async () => {
    const f = await votingFixture(3);
    await submit(f, 1, [0]);
    const [ab, bl] = await Promise.all([hostPost(f, '/round/abandon'), submit(f, 2, [0])]);
    if (ab.status === 200) {
      expect(bl.status).toBe(409);
      expect((await roundOf(f)).phase).toBe('CANCELLED');
      expect(await prisma.ballot.count({ where: { roundId: f.round.id } })).toBe(1);
    } else {
      expect(ab.status).toBe(409);
      expect(bl.status).toBe(201);
      expect((await roundOf(f)).phase).toBe('VOTING');
      expect(await prisma.ballot.count({ where: { roundId: f.round.id } })).toBe(2);
    }
    expect(await results(f)).toBe(0);
  });
});

describe('E4-T13 integration', () => {
  it('Force Finish after a voter left keeps that voter ballot counted (BR-37)', async () => {
    const f = await votingFixture(4);
    await submit(f, 1, [0]);
    await submit(f, 2, [0]);
    await prisma.participant.delete({ where: { id: f.guests[1]!.id } });
    const res = await hostPost(f, '/round/force-finish');
    expect(res.status).toBe(201);
    expect(res.body.acceptedVoterCount).toBe(2);
    expect(res.body.winnerPlaceId).toBe(f.deck.places[0]!.placeId);
  });

  it('a voter who leaves without a ballot lets the last remaining ballot finalize the round', async () => {
    const f = await votingFixture(3);
    await submit(f, 0, [2]);
    await prisma.participant.delete({ where: { id: f.guests[1]!.id } });
    const last = await submit(f, 1, [2]);
    expect(last.status).toBe(201);
    expect((await roundOf(f)).phase).toBe('RESOLVED');
    expect(await results(f)).toBe(1);
  });

  it('an excluded member cannot vote and never delays the cutoff', async () => {
    const f = await votingFixture(3);
    await prisma.roundParticipant.update({
      where: { roundId_participantId: { roundId: f.round.id, participantId: f.guests[1]!.id } },
      data: { excluded: true },
    });
    expect((await submit(f, 2, [0])).status).toBe(403);
    await submit(f, 0, [0]);
    await submit(f, 1, [0]);
    const r = await roundOf(f);
    expect(r.phase).toBe('RESOLVED');
    const result = await prisma.roundResult.findUniqueOrThrow({ where: { roundId: f.round.id } });
    expect(result.includedVoterCount).toBe(2);
  });

  it('a Host outside the roster can still Force Finish (D-09)', async () => {
    const f = await votingFixture(3);
    await prisma.roundParticipant.delete({
      where: { roundId_participantId: { roundId: f.round.id, participantId: f.host.id } },
    });
    await submit(f, 1, [0]);
    await submit(f, 2, [0]);
    // Both remaining roster members have submitted, so the result already exists: 200.
    const res = await hostPost(f, '/round/force-finish');
    expect(res.status).toBe(200);
    expect(res.body.trigger).toBe('ALL_SUBMITTED');
  });

  it('peer result payload has exactly the 12 public keys and no internal fields', async () => {
    const f = await votingFixture(2);
    await submit(f, 0, [1]);
    await submit(f, 1, [1]);
    const res = await request(app).get(path(f, '/round/result')).set(bearer(f.guests[0]!.token));
    expect(Object.keys(res.body).sort()).toEqual(
      [
        'acceptedVoterCount',
        'deckId',
        'includedVoterCount',
        'method',
        'phase',
        'resultId',
        'roomStateVersion',
        'roundId',
        'tiedTopPlaceIds',
        'trigger',
        'winnerPlaceId',
        'winnerPlaceSnapshotRef',
      ].sort(),
    );
    const text = JSON.stringify(res.body);
    for (const banned of ['scores', 'drawIndex', 'countedBallotIds']) {
      expect(text).not.toContain(banned);
    }
  });
});

describe('E4-T13 Host transfer during voting (AC-10.2)', () => {
  async function transferHostTo(f: LockedDeckFixture, guest: number) {
    await prisma.$transaction([
      prisma.participant.update({ where: { id: f.host.id }, data: { role: 'GUEST' } }),
      prisma.participant.update({ where: { id: f.guests[guest]!.id }, data: { role: 'HOST' } }),
    ]);
  }
  const asOldHost = (f: LockedDeckFixture, tail: string) =>
    request(app).post(path(f, tail)).set(bearer(f.host.token)).send({ confirm: true });
  const asNewHost = (f: LockedDeckFixture, guest: number, tail: string) =>
    request(app).post(path(f, tail)).set(bearer(f.guests[guest]!.token)).send({ confirm: true });

  it('the former Host gets NOT_HOST on Force Finish and Abandon and nothing changes', async () => {
    const f = await votingFixture(3);
    await submit(f, 1, [0]);
    await submit(f, 2, [0]);
    await transferHostTo(f, 0);

    const finish = await asOldHost(f, '/round/force-finish');
    const abandon = await asOldHost(f, '/round/abandon');
    expect(finish.status).toBe(403);
    expect(finish.body.error.code).toBe('NOT_HOST');
    expect(abandon.status).toBe(403);
    expect(abandon.body.error.code).toBe('NOT_HOST');
    expect((await roundOf(f)).phase).toBe('VOTING');
    expect(await results(f)).toBe(0);
  });

  it('the new Host can Force Finish the same round, exactly once', async () => {
    const f = await votingFixture(3);
    await submit(f, 1, [0]);
    await submit(f, 2, [0]);
    await transferHostTo(f, 0);

    const [oldHost, newHost] = await Promise.all([
      asOldHost(f, '/round/force-finish'),
      asNewHost(f, 0, '/round/force-finish'),
    ]);
    expect(oldHost.status).toBe(403);
    expect(newHost.status).toBe(201);
    expect(await results(f)).toBe(1);
    expect((await roundOf(f)).phase).toBe('RESOLVED');
  });

  it('the new Host can Abandon a stuck round the former Host can no longer touch', async () => {
    const f = await votingFixture(3);
    await submit(f, 1, [0]);
    await transferHostTo(f, 1);

    expect((await asOldHost(f, '/round/abandon')).status).toBe(403);
    const abandon = await asNewHost(f, 1, '/round/abandon');
    expect(abandon.status).toBe(200);
    expect((await roundOf(f)).phase).toBe('CANCELLED');
    expect(await results(f)).toBe(0);
  });
});
