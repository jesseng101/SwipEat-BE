// E4-T26: individual criteria copy opt-in (BR-25, AC-09.3, AC-09.6, VE-26) against real Postgres.

import request from 'supertest';
import { afterAll, describe, expect, it, vi } from 'vitest';

import { createApp } from '../src/app.js';
import { prisma } from '../src/lib/prisma.js';
import { startRematch } from '../src/modules/rematch/rematch.service.js';
import { cleanupEpic3Rooms, createTrackedLockedDeck } from './helpers/epic3.js';
import type { LockedDeckFixture } from './helpers/epic3.js';

const app = createApp();

afterAll(async () => {
  await cleanupEpic3Rooms();
});

const prev = {
  radiusKm: 3,
  budget: 'MODERATE',
  cuisines: ['VIETNAMESE', 'JAPANESE'],
  dietary: ['VEGETARIAN'],
  allergies: ['PEANUT'],
};

const url = (f: LockedDeckFixture, path: string) =>
  `/api/v1/rooms/${encodeURIComponent(f.room.roomCode)}/context/criteria/me${path}`;
const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

async function recordPrevious(
  f: LockedDeckFixture,
  participantId: string,
  status: 'SUBMITTED' | 'DRAFT',
) {
  await prisma.criteriaRecord.upsert({
    where: { roundId_participantId: { roundId: f.round.id, participantId } },
    create: {
      roundId: f.round.id,
      participantId,
      ...prev,
      status,
      submittedAt: status === 'SUBMITTED' ? new Date() : null,
    },
    update: { ...prev, status, submittedAt: status === 'SUBMITTED' ? new Date() : null },
  });
}

/** Finishes round 1 with a result and starts the rematch round as the Host. */
async function rematchRound(f: LockedDeckFixture) {
  await prisma.round.update({ where: { id: f.round.id }, data: { phase: 'RESOLVED' } });
  await prisma.roundResult.create({
    data: {
      roundId: f.round.id,
      deckId: f.deck.id,
      trigger: 'ALL_SUBMITTED',
      method: 'DIRECT_SCORE',
      cutoffAt: new Date(),
      includedVoterCount: 3,
      acceptedVoterCount: 3,
      countedBallotIds: [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()],
      scores: {},
      winnerPlaceId: f.deck.places[0]!.placeId,
    },
  });
  await startRematch(
    f.room.roomCode,
    f.host.token,
    { confirm: true },
    { emitContextStarted: vi.fn() },
  );
  return prisma.round.findFirstOrThrow({
    where: { roomId: f.room.id },
    orderBy: { roundNo: 'desc' },
  });
}

describe('copy previous criteria (E4-T26)', () => {
  it('copies only my SUBMITTED criteria into a DRAFT that I still have to submit', async () => {
    const f = await createTrackedLockedDeck({ cardCount: 12, participantCount: 3 });
    const me = f.guests[0]!;
    await recordPrevious(f, me.id, 'SUBMITTED');
    const next = await rematchRound(f);

    const before = await request(app).get(url(f, '')).set(auth(me.token));
    expect(before.status).toBe(200);
    expect(before.body).toMatchObject({ criteria: null, canCopyPreviousCriteria: true });

    const res = await request(app).post(url(f, '/copy-previous')).set(auth(me.token));
    expect(res.status).toBe(200);
    expect(res.body.criteria).toMatchObject({
      ...prev,
      status: 'DRAFT',
      version: 1,
      submittedAt: null,
    });

    const row = await prisma.criteriaRecord.findUniqueOrThrow({
      where: { roundId_participantId: { roundId: next.id, participantId: me.id } },
    });
    expect(row.status).toBe('DRAFT');
    // The previous record is untouched.
    const old = await prisma.criteriaRecord.findUniqueOrThrow({
      where: { roundId_participantId: { roundId: f.round.id, participantId: me.id } },
    });
    expect(old.status).toBe('SUBMITTED');
  });

  it('never copies for somebody else: only the caller gets a record', async () => {
    const f = await createTrackedLockedDeck({ cardCount: 12, participantCount: 3 });
    const [a, b] = [f.guests[0]!, f.guests[1]!];
    await recordPrevious(f, a.id, 'SUBMITTED');
    await recordPrevious(f, b.id, 'SUBMITTED');
    const next = await rematchRound(f);

    await request(app).post(url(f, '/copy-previous')).set(auth(a.token)).expect(200);
    const rows = await prisma.criteriaRecord.findMany({ where: { roundId: next.id } });
    expect(rows.map((r) => r.participantId)).toEqual([a.id]);
    // The Host token is just another caller: it has no SUBMITTED record, so nothing is copied.
    await request(app).post(url(f, '/copy-previous')).set(auth(f.host.token)).expect(409);
    expect(await prisma.criteriaRecord.count({ where: { roundId: next.id } })).toBe(1);
  });

  it('answers 409 NO_PREVIOUS_CRITERIA and leaves NOT_STARTED when there is nothing SUBMITTED', async () => {
    const f = await createTrackedLockedDeck({ cardCount: 12, participantCount: 3 });
    const draftOnly = f.guests[0]!;
    const never = f.guests[1]!;
    await recordPrevious(f, draftOnly.id, 'DRAFT');
    await prisma.criteriaRecord.deleteMany({
      where: { roundId: f.round.id, participantId: never.id },
    });
    const next = await rematchRound(f);

    for (const who of [draftOnly, never]) {
      const res = await request(app).post(url(f, '/copy-previous')).set(auth(who.token));
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('NO_PREVIOUS_CRITERIA');
      const got = await request(app).get(url(f, '')).set(auth(who.token));
      expect(got.body).toMatchObject({ criteria: null, canCopyPreviousCriteria: false });
    }
    expect(await prisma.criteriaRecord.count({ where: { roundId: next.id } })).toBe(0);
  });

  it('is only for a COLLECTING rematch round: INVALID_PHASE otherwise', async () => {
    const f = await createTrackedLockedDeck({ cardCount: 12, participantCount: 3 });
    const me = f.guests[0]!;
    await recordPrevious(f, me.id, 'SUBMITTED');

    // Round 1 has no previousRoundId.
    const first = await request(app).post(url(f, '/copy-previous')).set(auth(me.token));
    expect(first.status).toBe(409);
    expect(first.body.error.code).toBe('INVALID_PHASE');
    expect(first.body.error.round).toMatchObject({ roundId: f.round.id });
    const got = await request(app).get(url(f, '')).set(auth(me.token));
    expect(got.body.canCopyPreviousCriteria).toBe(false);

    // A rematch round that is no longer COLLECTING.
    const next = await rematchRound(f);
    await prisma.round.update({ where: { id: next.id }, data: { phase: 'GENERATING' } });
    const later = await request(app).post(url(f, '/copy-previous')).set(auth(me.token));
    expect(later.status).toBe(409);
    expect(later.body.error.code).toBe('INVALID_PHASE');
  });

  it('refuses a member who is not part of the current round', async () => {
    const f = await createTrackedLockedDeck({ cardCount: 12, participantCount: 3 });
    const me = f.guests[0]!;
    await recordPrevious(f, me.id, 'SUBMITTED');
    const next = await rematchRound(f);
    await prisma.roundParticipant.updateMany({
      where: { roundId: next.id, participantId: me.id },
      data: { excluded: true },
    });
    const res = await request(app).post(url(f, '/copy-previous')).set(auth(me.token));
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('NOT_IN_CURRENT_ROUND');
  });

  it('copying again over my own draft overwrites it as a normal save and bumps the version', async () => {
    const f = await createTrackedLockedDeck({ cardCount: 12, participantCount: 3 });
    const me = f.guests[0]!;
    await recordPrevious(f, me.id, 'SUBMITTED');
    await rematchRound(f);

    await request(app).post(url(f, '/copy-previous')).set(auth(me.token)).expect(200);
    await request(app)
      .put(url(f, ''))
      .set(auth(me.token))
      .send({ radiusKm: 1, budget: 'BUDGET', cuisines: ['KOREAN'], dietary: [], allergies: [] })
      .expect(200);
    const again = await request(app).post(url(f, '/copy-previous')).set(auth(me.token));
    expect(again.status).toBe(200);
    expect(again.body.criteria).toMatchObject({ ...prev, status: 'DRAFT', version: 3 });
  });

  it('never overwrites criteria already SUBMITTED in this round (409), and GET says so', async () => {
    const f = await createTrackedLockedDeck({ cardCount: 12, participantCount: 3 });
    const me = f.guests[0]!;
    await recordPrevious(f, me.id, 'SUBMITTED');
    const next = await rematchRound(f);
    await prisma.criteriaRecord.create({
      data: {
        roundId: next.id,
        participantId: me.id,
        ...prev,
        radiusKm: 7,
        status: 'SUBMITTED',
        submittedAt: new Date(),
        version: 2,
      },
    });

    const res = await request(app).post(url(f, '/copy-previous')).set(auth(me.token));
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('CRITERIA_ALREADY_SUBMITTED');

    const row = await prisma.criteriaRecord.findUniqueOrThrow({
      where: { roundId_participantId: { roundId: next.id, participantId: me.id } },
    });
    expect(row).toMatchObject({ status: 'SUBMITTED', radiusKm: 7, version: 2 });
    expect(row.submittedAt).not.toBeNull();

    const get = await request(app).get(url(f, '')).set(auth(me.token));
    expect(get.body.canCopyPreviousCriteria).toBe(false);
  });

  it('refuses a closed room and a missing token', async () => {
    const f = await createTrackedLockedDeck({ cardCount: 12, participantCount: 3 });
    const me = f.guests[0]!;
    await recordPrevious(f, me.id, 'SUBMITTED');
    await rematchRound(f);
    await request(app).post(url(f, '/copy-previous')).expect(401);
    await prisma.room.update({ where: { id: f.room.id }, data: { status: 'CLOSED' } });
    const res = await request(app).post(url(f, '/copy-previous')).set(auth(me.token));
    expect(res.status).toBe(410);
  });
});
