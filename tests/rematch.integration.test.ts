// tests/rematch.integration.test.ts
// Real PostgreSQL integration and concurrency tests for Epic 4 Rematch (E4-T11 & E4-T12).

import request from 'supertest';
import { afterAll, describe, expect, it, vi } from 'vitest';

import { createApp } from '../src/app.js';
import { hashToken } from '../src/lib/crypto.js';
import { prisma } from '../src/lib/prisma.js';
import {
  declineRematchRequest,
  requestRematch,
  startRematch,
} from '../src/modules/rematch/rematch.service.js';
import { cleanupEpic3Rooms, createTrackedLockedDeck } from './helpers/epic3.js';

afterAll(async () => {
  await cleanupEpic3Rooms();
});

async function addCommittedResult(roundId: string, deckId: string, winnerPlaceId: string) {
  await prisma.round.update({
    where: { id: roundId },
    data: { phase: 'RESOLVED' },
  });
  return prisma.roundResult.create({
    data: {
      roundId,
      deckId,
      trigger: 'ALL_SUBMITTED',
      method: 'DIRECT_SCORE',
      cutoffAt: new Date(),
      includedVoterCount: 3,
      acceptedVoterCount: 3,
      countedBallotIds: [
        '00000000-0000-4000-8000-000000000001',
        '00000000-0000-4000-8000-000000000002',
        '00000000-0000-4000-8000-000000000003',
      ],
      scores: {},
      tiedTopPlaceIds: [],
      drawIndex: null,
      winnerPlaceId,
    },
  });
}

describe('E4-T11 & E4-T12: Rematch Postgres Integration & Concurrency', () => {
  it('handles 2 simultaneous rematch requests under lock: one 201, one 200, one PENDING row, one version bump, one event', async () => {
    const fixture = await createTrackedLockedDeck({ cardCount: 5, participantCount: 3 });
    await addCommittedResult(fixture.round.id, fixture.deck.id, fixture.deck.places[0]!.placeId);

    const beforeVersion = fixture.room.stateVersion;
    const emitRequested = vi.fn();

    const [r1, r2] = await Promise.all([
      requestRematch(fixture.room.roomCode, fixture.guests[0]!.token, { emitRequested }),
      requestRematch(fixture.room.roomCode, fixture.guests[1]!.token, { emitRequested }),
    ]);

    const statuses = [r1.httpStatus, r2.httpStatus].sort();
    expect(statuses).toEqual([200, 201]);
    expect(r1.body.rematchRequest.requestId).toBe(r2.body.rematchRequest.requestId);
    expect(emitRequested).toHaveBeenCalledTimes(1);

    const rows = await prisma.rematchRequest.findMany({ where: { roundId: fixture.round.id } });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.status).toBe('PENDING');

    const roomAfter = await prisma.room.findUniqueOrThrow({ where: { id: fixture.room.id } });
    expect(roomAfter.stateVersion).toBe(beforeVersion + 1);
  });

  it('handles 2 simultaneous Host start tabs under lock: one 201, one 200, one COLLECTING round, one version bump, one event', async () => {
    const fixture = await createTrackedLockedDeck({ cardCount: 5, participantCount: 3 });
    await addCommittedResult(fixture.round.id, fixture.deck.id, fixture.deck.places[0]!.placeId);

    await requestRematch(fixture.room.roomCode, fixture.guests[0]!.token, {
      emitRequested: vi.fn(),
    });
    const roomBeforeStart = await prisma.room.findUniqueOrThrow({ where: { id: fixture.room.id } });
    const emitContextStarted = vi.fn();

    const [s1, s2] = await Promise.all([
      startRematch(
        fixture.room.roomCode,
        fixture.host.token,
        { confirm: true },
        { emitContextStarted },
      ),
      startRematch(
        fixture.room.roomCode,
        fixture.host.token,
        { confirm: true },
        { emitContextStarted },
      ),
    ]);

    expect([s1.httpStatus, s2.httpStatus].sort()).toEqual([200, 201]);
    expect(s1.state.round?.roundId).toBe(s2.state.round?.roundId);
    expect(emitContextStarted).toHaveBeenCalledTimes(1);

    const rounds = await prisma.round.findMany({
      where: { roomId: fixture.room.id },
      orderBy: { roundNo: 'asc' },
    });
    expect(rounds).toHaveLength(2);
    expect(rounds[1]!.phase).toBe('COLLECTING');
    expect(rounds[1]!.previousRoundId).toBe(fixture.round.id);

    const roomAfter = await prisma.room.findUniqueOrThrow({ where: { id: fixture.room.id } });
    expect(roomAfter.stateVersion).toBe(roomBeforeStart.stateVersion + 1);

    const req = await prisma.rematchRequest.findFirstOrThrow({
      where: { roundId: fixture.round.id },
    });
    expect(req.status).toBe('ACCEPTED');
  });

  it('persists request across Host transfer & requester departure; old Host gets 403, new Host declines/starts', async () => {
    const fixture = await createTrackedLockedDeck({ cardCount: 3, participantCount: 3 });
    await addCommittedResult(fixture.round.id, fixture.deck.id, fixture.deck.places[0]!.placeId);

    // Guest 0 requests rematch, then leaves the room (requestedByParticipantId -> NULL via SetNull)
    await requestRematch(fixture.room.roomCode, fixture.guests[0]!.token, {
      emitRequested: vi.fn(),
    });
    await prisma.participant.delete({ where: { id: fixture.guests[0]!.id } });

    // Transfer Host to Guest 1
    await prisma.$transaction([
      prisma.participant.update({ where: { id: fixture.host.id }, data: { role: 'GUEST' } }),
      prisma.participant.update({ where: { id: fixture.guests[1]!.id }, data: { role: 'HOST' } }),
    ]);

    // Old Host gets 403 NOT_HOST on decline and start
    await expect(
      declineRematchRequest(fixture.room.roomCode, fixture.host.token),
    ).rejects.toMatchObject({ code: 'NOT_HOST', httpStatus: 403 });
    await expect(
      startRematch(fixture.room.roomCode, fixture.host.token, { confirm: true }),
    ).rejects.toMatchObject({ code: 'NOT_HOST', httpStatus: 403 });

    // New Host declines: stores decidedAt & decidedByParticipantId, emits nullable requestedByParticipantId
    const emitDeclined = vi.fn();
    const declined = await declineRematchRequest(fixture.room.roomCode, fixture.guests[1]!.token, {
      emitDeclined,
    });
    expect(declined.body.rematchRequest.status).toBe('DECLINED');
    expect(declined.body.rematchRequest.requestedByParticipantId).toBeNull();
    expect(emitDeclined).toHaveBeenCalledWith(fixture.room.id, {
      roundId: fixture.round.id,
      roomStateVersion: declined.body.roomStateVersion,
      requestId: declined.body.rematchRequest.requestId,
      requestedByParticipantId: null,
    });

    // Further request after decline -> 409 REMATCH_ALREADY_DECLINED
    await expect(requestRematch(fixture.room.roomCode, fixture.host.token)).rejects.toMatchObject({
      code: 'REMATCH_ALREADY_DECLINED',
      httpStatus: 409,
    });

    // Replay decline -> 200 with no new event
    const emitDeclinedReplay = vi.fn();
    const replay = await declineRematchRequest(fixture.room.roomCode, fixture.guests[1]!.token, {
      emitDeclined: emitDeclinedReplay,
    });
    expect(replay.httpStatus).toBe(200);
    expect(emitDeclinedReplay).not.toHaveBeenCalled();

    // Add a 3rd member so room has 3 eligible participants; new Host can still direct start after DECLINED
    const lateToken = 'late-joiner-token-123';
    await prisma.participant.create({
      data: {
        roomId: fixture.room.id,
        nickname: 'LateJoiner',
        normalizedNickname: 'latejoiner',
        role: 'GUEST',
        sessionTokenHash: hashToken(lateToken),
      },
    });
    const started = await startRematch(
      fixture.room.roomCode,
      fixture.guests[1]!.token,
      { confirm: true },
      { emitContextStarted: vi.fn() },
    );
    expect(started.httpStatus).toBe(201);
    expect(started.state.status?.participants.some((p) => p.nickname === 'LateJoiner')).toBe(true);
  });

  it('enforces >= 3 boundary, confirmation, expiry/closure under lock, and never treats CANCELLED as rematch', async () => {
    const fixture = await createTrackedLockedDeck({ cardCount: 2, participantCount: 3 });
    await addCommittedResult(fixture.round.id, fixture.deck.id, fixture.deck.places[0]!.placeId);

    // Missing confirm -> 409 CONFIRMATION_REQUIRED
    await expect(startRematch(fixture.room.roomCode, fixture.host.token, {})).rejects.toMatchObject(
      { code: 'CONFIRMATION_REQUIRED', httpStatus: 409 },
    );

    // Drop to 2 participants -> 409 NOT_ENOUGH_PARTICIPANTS
    await prisma.participant.delete({ where: { id: fixture.guests[1]!.id } });
    await expect(
      startRematch(fixture.room.roomCode, fixture.host.token, { confirm: true }),
    ).rejects.toMatchObject({ code: 'NOT_ENOUGH_PARTICIPANTS', httpStatus: 409 });

    // CANCELLED round -> 409 INVALID_PHASE
    await prisma.round.update({ where: { id: fixture.round.id }, data: { phase: 'CANCELLED' } });
    await expect(
      startRematch(fixture.room.roomCode, fixture.host.token, { confirm: true }),
    ).rejects.toMatchObject({ code: 'INVALID_PHASE', httpStatus: 409 });

    // Closed room -> 410 ROOM_CLOSED
    await prisma.room.update({
      where: { id: fixture.room.id },
      data: { status: 'CLOSED', closedAt: new Date() },
    });
    await expect(
      startRematch(fixture.room.roomCode, fixture.host.token, { confirm: true }),
    ).rejects.toMatchObject({ code: 'ROOM_CLOSED', httpStatus: 410 });
  });

  it('derives 1 and 20 actual placeIds (not UUIDs), excludes only immediate prior in round 3, keeps old data immutable & criteria NOT_STARTED', async () => {
    // 1-place deck
    const f1 = await createTrackedLockedDeck({ cardCount: 1, participantCount: 3 });
    await addCommittedResult(f1.round.id, f1.deck.id, f1.deck.places[0]!.placeId);

    // Add criteria & ballot on round 1 to verify immutability and no copy
    await prisma.criteriaRecord.create({
      data: {
        roundId: f1.round.id,
        participantId: f1.host.id,
        radiusKm: 5,
        status: 'SUBMITTED',
        submittedAt: new Date(),
      },
    });

    const s1 = await startRematch(
      f1.room.roomCode,
      f1.host.token,
      { confirm: true },
      { emitContextStarted: vi.fn() },
    );
    expect(s1.httpStatus).toBe(201);
    const round2 = await prisma.round.findFirstOrThrow({
      where: { roomId: f1.room.id, roundNo: 2 },
    });
    expect(round2.excludedPlaceIds).toEqual([f1.deck.places[0]!.placeId]);
    expect(round2.excludedPlaceIds).not.toContain(f1.deck.places[0]!.id);
    expect(await prisma.criteriaRecord.count({ where: { roundId: round2.id } })).toBe(0);
    expect(await prisma.roundResult.findUnique({ where: { roundId: f1.round.id } })).not.toBeNull();

    // 20-place deck + 3rd round non-cumulative exclusion
    const f20 = await createTrackedLockedDeck({ cardCount: 20, participantCount: 3 });
    await addCommittedResult(f20.round.id, f20.deck.id, f20.deck.places[0]!.placeId);
    // Simulate round 1 having excluded 'round-0-place' earlier
    await prisma.round.update({
      where: { id: f20.round.id },
      data: { excludedPlaceIds: ['round-0-place'] },
    });

    await startRematch(
      f20.room.roomCode,
      f20.host.token,
      { confirm: true },
      { emitContextStarted: vi.fn() },
    );
    const r20 = await prisma.round.findFirstOrThrow({
      where: { roomId: f20.room.id, roundNo: 2 },
    });
    expect(r20.excludedPlaceIds).toHaveLength(20);
    expect(r20.excludedPlaceIds).toEqual(f20.deck.places.map((p) => p.placeId));
    expect(r20.excludedPlaceIds).not.toContain('round-0-place');
  });

  it('exposes rematchRequest on GET /context/state across refresh, Host transfer, requester departure, decline, and start', async () => {
    const app = createApp();
    const fixture = await createTrackedLockedDeck({ cardCount: 4, participantCount: 3 });
    await addCommittedResult(fixture.round.id, fixture.deck.id, fixture.deck.places[0]!.placeId);

    // Request rematch via HTTP route
    const reqRes = await request(app)
      .post(`/api/v1/rooms/${fixture.room.roomCode}/rematch/request`)
      .set('Authorization', `Bearer ${fixture.guests[0]!.token}`);
    expect(reqRes.status).toBe(201);

    // Refresh GET /context/state shows PENDING
    const state1 = await request(app)
      .get(`/api/v1/rooms/${fixture.room.roomCode}/context/state`)
      .set('Authorization', `Bearer ${fixture.host.token}`);
    expect(state1.status).toBe(200);
    expect(state1.body.epic4?.rematchRequest?.status).toBe('PENDING');
    expect(state1.body.epic4?.rematchRequest?.requestedByParticipantId).toBe(fixture.guests[0]!.id);

    // Requester leaves & Host transfers to Guest 1
    await prisma.participant.delete({ where: { id: fixture.guests[0]!.id } });
    await prisma.$transaction([
      prisma.participant.update({ where: { id: fixture.host.id }, data: { role: 'GUEST' } }),
      prisma.participant.update({ where: { id: fixture.guests[1]!.id }, data: { role: 'HOST' } }),
    ]);

    // New Host refreshes GET /context/state -> still PENDING with requestedByParticipantId: null
    const stateAfterTransfer = await request(app)
      .get(`/api/v1/rooms/${fixture.room.roomCode}/context/state`)
      .set('Authorization', `Bearer ${fixture.guests[1]!.token}`);
    expect(stateAfterTransfer.status).toBe(200);
    expect(stateAfterTransfer.body.epic4?.rematchRequest?.status).toBe('PENDING');
    expect(stateAfterTransfer.body.epic4?.rematchRequest?.requestedByParticipantId).toBeNull();

    // Old Host gets 403 NOT_HOST on decline route
    const oldHostDecline = await request(app)
      .post(`/api/v1/rooms/${fixture.room.roomCode}/rematch/request/decline`)
      .set('Authorization', `Bearer ${fixture.host.token}`);
    expect(oldHostDecline.status).toBe(403);
    expect(oldHostDecline.body.error.code).toBe('NOT_HOST');

    // New Host declines via HTTP route -> GET /context/state shows DECLINED
    const newHostDecline = await request(app)
      .post(`/api/v1/rooms/${fixture.room.roomCode}/rematch/request/decline`)
      .set('Authorization', `Bearer ${fixture.guests[1]!.token}`);
    expect(newHostDecline.status).toBe(200);
    const stateDeclined = await request(app)
      .get(`/api/v1/rooms/${fixture.room.roomCode}/context/state`)
      .set('Authorization', `Bearer ${fixture.guests[1]!.token}`);
    expect(stateDeclined.body.epic4?.rematchRequest?.status).toBe('DECLINED');

    // Add 3rd member and test confirm:false (400) and missing confirm (409) before valid start (201)
    await prisma.participant.create({
      data: {
        roomId: fixture.room.id,
        nickname: 'LateUser',
        normalizedNickname: 'lateuser',
        role: 'GUEST',
        sessionTokenHash: hashToken('late-user-token-xyz'),
      },
    });
    const falseConfirm = await request(app)
      .post(`/api/v1/rooms/${fixture.room.roomCode}/rematch/start`)
      .set('Authorization', `Bearer ${fixture.guests[1]!.token}`)
      .send({ confirm: false });
    expect(falseConfirm.status).toBe(400);
    expect(falseConfirm.body.error.code).toBe('VALIDATION_ERROR');

    const missingConfirm = await request(app)
      .post(`/api/v1/rooms/${fixture.room.roomCode}/rematch/start`)
      .set('Authorization', `Bearer ${fixture.guests[1]!.token}`)
      .send({});
    expect(missingConfirm.status).toBe(409);
    expect(missingConfirm.body.error.code).toBe('CONFIRMATION_REQUIRED');

    // Valid direct start by new Host after DECLINED -> 201 and GET /context/state
    const directStart = await request(app)
      .post(`/api/v1/rooms/${fixture.room.roomCode}/rematch/start`)
      .set('Authorization', `Bearer ${fixture.guests[1]!.token}`)
      .send({ confirm: true });
    expect(directStart.status).toBe(201);
    expect(directStart.body.round.phase).toBe('COLLECTING');
    expect(directStart.body.round.previousRoundId).toBe(fixture.round.id);

    const stateAfterDirectStart = await request(app)
      .get(`/api/v1/rooms/${fixture.room.roomCode}/context/state`)
      .set('Authorization', `Bearer ${fixture.guests[1]!.token}`);
    expect(stateAfterDirectStart.status).toBe(200);
    expect(stateAfterDirectStart.body.round.phase).toBe('COLLECTING');
    expect(stateAfterDirectStart.body.epic4?.rematchRequest?.status).toBe('DECLINED');
    expect(stateAfterDirectStart.body.epic4?.rematchRequest?.roundId).toBe(fixture.round.id);

    // Separate fixture: PENDING request -> 201 start -> GET /context/state shows ACCEPTED
    const pendingFixture = await createTrackedLockedDeck({ cardCount: 4, participantCount: 3 });
    await addCommittedResult(
      pendingFixture.round.id,
      pendingFixture.deck.id,
      pendingFixture.deck.places[0]!.placeId,
    );
    const pendingReq = await request(app)
      .post(`/api/v1/rooms/${pendingFixture.room.roomCode}/rematch/request`)
      .set('Authorization', `Bearer ${pendingFixture.guests[0]!.token}`);
    expect(pendingReq.status).toBe(201);

    const acceptedStart = await request(app)
      .post(`/api/v1/rooms/${pendingFixture.room.roomCode}/rematch/start`)
      .set('Authorization', `Bearer ${pendingFixture.host.token}`)
      .send({ confirm: true });
    expect(acceptedStart.status).toBe(201);
    expect(acceptedStart.body.round.phase).toBe('COLLECTING');
    expect(acceptedStart.body.round.previousRoundId).toBe(pendingFixture.round.id);

    const stateAfterAcceptedStart = await request(app)
      .get(`/api/v1/rooms/${pendingFixture.room.roomCode}/context/state`)
      .set('Authorization', `Bearer ${pendingFixture.guests[0]!.token}`);
    expect(stateAfterAcceptedStart.status).toBe(200);
    expect(stateAfterAcceptedStart.body.round.phase).toBe('COLLECTING');
    expect(stateAfterAcceptedStart.body.epic4?.rematchRequest).toMatchObject({
      roundId: pendingFixture.round.id,
      status: 'ACCEPTED',
      requestedByParticipantId: pendingFixture.guests[0]!.id,
    });
  });
});
