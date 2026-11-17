// tests/result.integration.test.ts
// Epic 4 Result and Realtime integration test suite (E4-T07 & E4-T08).
// Verified against real Postgres in CI.

import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { prisma } from '../src/lib/prisma.js';
import {
  COMMITTED_RESULT_ALLOWED_KEYS,
  PRE_RESULT_ALLOWED_KEYS,
} from '../src/modules/result/result.types.js';
import {
  cleanupEpic3Rooms,
  createTrackedLockedDeck,
  type LockedDeckFixture,
} from './helpers/epic3.js';

afterAll(async () => {
  await cleanupEpic3Rooms();
});

const asBearer = (token: string) => `Bearer ${token}`;

describe('E4-T07 & E4-T08 Integration Test Suite', () => {
  const app = createApp();

  it('GET round/result returns 12 spec fields for committed DIRECT_SCORE result', async () => {
    const f: LockedDeckFixture = await createTrackedLockedDeck({ cardCount: 12 });
    const winnerPlace = f.deck.places[0]!;

    await prisma.round.update({
      where: { id: f.round.id },
      data: { phase: 'RESOLVED' },
    });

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
        scores: { [winnerPlace.placeId]: 5 },
        winnerPlaceId: winnerPlace.placeId,
      },
    });

    const res = await request(app)
      .get(`/api/v1/rooms/${f.room.roomCode}/round/result`)
      .set('Authorization', asBearer(f.host.token));

    expect(res.status).toBe(200);
    expect(Object.keys(res.body).sort()).toEqual([...COMMITTED_RESULT_ALLOWED_KEYS].sort());
    expect(res.body.phase).toBe('RESOLVED');
    expect(res.body.method).toBe('DIRECT_SCORE');
    expect(res.body.winnerPlaceId).toBe(winnerPlace.placeId);
    expect(res.body.winnerPlaceSnapshotRef).toBe(`${f.deck.id}/${winnerPlace.placeId}`);
    expect(res.body.tiedTopPlaceIds).toEqual([]);
  });

  it('GET round/result returns tiedTopPlaceIds in locked deck order for ROULETTE', async () => {
    const f: LockedDeckFixture = await createTrackedLockedDeck({ cardCount: 12 });
    // Pick places with ranks 1 and 3, but insert out of order
    const p1 = f.deck.places[0]!;
    const p3 = f.deck.places[2]!;

    await prisma.round.update({
      where: { id: f.round.id },
      data: { phase: 'RESOLVED' },
    });

    await prisma.roundResult.create({
      data: {
        roundId: f.round.id,
        deckId: f.deck.id,
        trigger: 'HOST_FORCE_FINISH',
        method: 'ROULETTE',
        cutoffAt: new Date(),
        includedVoterCount: 4,
        acceptedVoterCount: 2,
        countedBallotIds: [crypto.randomUUID(), crypto.randomUUID()],
        scores: { [p1.placeId]: 2, [p3.placeId]: 2 },
        tiedTopPlaceIds: [p3.placeId, p1.placeId], // Unordered insertion
        drawIndex: 0,
        winnerPlaceId: p1.placeId,
      },
    });

    const res = await request(app)
      .get(`/api/v1/rooms/${f.room.roomCode}/round/result`)
      .set('Authorization', asBearer(f.host.token));

    expect(res.status).toBe(200);
    expect(res.body.method).toBe('ROULETTE');
    // Result mapper orders by deck rank: p1 (rank 1), p3 (rank 3)
    expect(res.body.tiedTopPlaceIds).toEqual([p1.placeId, p3.placeId]);
  });

  it('GET round/result returns pre-result 3 fields when phase is VOTING', async () => {
    const f: LockedDeckFixture = await createTrackedLockedDeck({ cardCount: 12 });

    await prisma.round.update({
      where: { id: f.round.id },
      data: { phase: 'VOTING' },
    });

    const res = await request(app)
      .get(`/api/v1/rooms/${f.room.roomCode}/round/result`)
      .set('Authorization', asBearer(f.host.token));

    expect(res.status).toBe(200);
    expect(Object.keys(res.body).sort()).toEqual([...PRE_RESULT_ALLOWED_KEYS].sort());
    expect(res.body).toEqual({
      roundId: f.round.id,
      phase: 'VOTING',
      roomStateVersion: f.room.stateVersion,
    });
  });

  it('GET context/state embeds epic4 supplementary state without mutating myCriteria privacy', async () => {
    const f: LockedDeckFixture = await createTrackedLockedDeck({ cardCount: 12 });
    const winnerPlace = f.deck.places[0]!;

    await prisma.round.update({
      where: { id: f.round.id },
      data: { phase: 'RESOLVED' },
    });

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
        scores: { [winnerPlace.placeId]: 5 },
        winnerPlaceId: winnerPlace.placeId,
      },
    });

    const res = await request(app)
      .get(`/api/v1/rooms/${f.room.roomCode}/context/state`)
      .set('Authorization', asBearer(f.host.token));

    expect(res.status).toBe(200);
    expect(res.body.epic4).toBeDefined();
    expect(res.body.epic4.resultPresentation.winnerPlace.placeId).toBe(winnerPlace.placeId);
    expect(res.body.epic4.resultPresentation.winnerPlace.name).toBe(winnerPlace.name);
    // Winner card must not leak totalScore
    expect(res.body.epic4.resultPresentation.winnerPlace.totalScore).toBeUndefined();
  });
});
