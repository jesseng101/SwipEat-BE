import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';

import { createApp } from '../src/app.js';
import { hashToken } from '../src/lib/crypto.js';
import { prisma } from '../src/lib/prisma.js';
import { createAcceptedBallot } from '../src/modules/ballot/ballot.repository.js';
import { emitVoteStatusChanged } from '../src/modules/voting/voting.events.js';
import { insertParticipant } from './helpers/db.js';
import { cleanupEpic3Rooms, createTrackedLockedDeck } from './helpers/epic3.js';

const app = createApp();

afterAll(async () => {
  await cleanupEpic3Rooms();
});

const urlVoting = (code: string) => `/api/v1/rooms/${encodeURIComponent(code)}/voting`;
const urlStatus = (code: string) => `/api/v1/rooms/${encodeURIComponent(code)}/voting/status`;
const asBearer = (token: string) => ({ Authorization: `Bearer ${token}` });

describe('E3-T04: Voting entry API & deck integrity check', () => {
  it('serves locked deck and snapshot fields to eligible participant (200)', async () => {
    const fixture = await createTrackedLockedDeck({ cardCount: 12 });
    const { room, host } = fixture;

    const res = await request(app).get(urlVoting(room.roomCode)).set(asBearer(host.token));

    expect(res.status).toBe(200);
    expect(res.body.roundId).toBe(fixture.round.id);
    expect(res.body.me).toEqual({ participantId: host.id });
    expect(res.body.deckId).toBe(fixture.deck.id);
    expect(res.body.deckVersion).toBe(1);
    expect(res.body.places).toHaveLength(12);
    expect(res.body.myStatus).toBe('PENDING');
    expect(res.body.roster).toHaveLength(2);

    const firstPlace = res.body.places[0];
    expect(firstPlace.rank).toBe(1);
    expect(firstPlace.placeId).toBeDefined();
    expect(firstPlace.name).toBeDefined();
    expect(firstPlace.photoUrl).toBeDefined();
    expect(firstPlace.image).toBeUndefined(); // redundant alias removed
    expect(firstPlace.menuPreview).toBeDefined();
    expect(firstPlace.address).toBeDefined();
    expect(firstPlace.distanceKm).toBeDefined();
    expect(firstPlace.estimatedDistance).toBeUndefined(); // redundant alias removed
  });

  it('DoD: two eligible clients receive identical placeId order and snapshot fields', async () => {
    const fixture = await createTrackedLockedDeck({ cardCount: 12 });
    const { room, host, guests } = fixture;
    const guest = guests[0]!;

    const resHost = await request(app).get(urlVoting(room.roomCode)).set(asBearer(host.token));
    const resGuest = await request(app).get(urlVoting(room.roomCode)).set(asBearer(guest.token));

    expect(resHost.status).toBe(200);
    expect(resGuest.status).toBe(200);

    const hostPlaceIds = resHost.body.places.map((p: { placeId: string }) => p.placeId);
    const guestPlaceIds = resGuest.body.places.map((p: { placeId: string }) => p.placeId);
    expect(hostPlaceIds).toEqual(guestPlaceIds);
    expect(resHost.body.places).toEqual(resGuest.body.places);
  });

  it('DoD: late joiner receives 403 NOT_ROUND_PARTICIPANT without leaking deck data', async () => {
    const fixture = await createTrackedLockedDeck({ cardCount: 12 });
    const { room } = fixture;

    // Late joiner joins room after round creation (not in RoundParticipant)
    const lateToken = `late-token-${Date.now()}`;
    await insertParticipant(room.id, 'LateJoiner', { role: 'GUEST' });
    await prisma.participant.updateMany({
      where: { roomId: room.id, nickname: 'LateJoiner' },
      data: { sessionTokenHash: hashToken(lateToken) },
    });

    const res = await request(app).get(urlVoting(room.roomCode)).set(asBearer(lateToken));

    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('NOT_ROUND_PARTICIPANT');
    expect(res.body.places).toBeUndefined();
    expect(res.body.deckId).toBeUndefined();
  });

  it('DoD: excluded participant receives 403 NOT_ROUND_PARTICIPANT', async () => {
    const fixture = await createTrackedLockedDeck({ cardCount: 12 });
    const { room, guests, round } = fixture;
    const guest = guests[0]!;

    // Mark guest excluded
    await prisma.roundParticipant.update({
      where: { roundId_participantId: { roundId: round.id, participantId: guest.id } },
      data: { excluded: true },
    });

    const res = await request(app).get(urlVoting(room.roomCode)).set(asBearer(guest.token));

    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('NOT_ROUND_PARTICIPANT');
  });

  it('DoD: closed room returns 410 ROOM_CLOSED', async () => {
    const fixture = await createTrackedLockedDeck({ cardCount: 12 });
    const { room, host } = fixture;

    await prisma.room.update({
      where: { id: room.id },
      data: { status: 'CLOSED', closedAt: new Date() },
    });

    const res = await request(app).get(urlVoting(room.roomCode)).set(asBearer(host.token));
    expect(res.status).toBe(410);
    expect(res.body.error.code).toBe('ROOM_CLOSED');
  });

  it('DoD: expired room returns 410 ROOM_EXPIRED', async () => {
    const fixture = await createTrackedLockedDeck({ cardCount: 12 });
    const { room, host } = fixture;

    await prisma.room.update({
      where: { id: room.id },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });

    const res = await request(app).get(urlVoting(room.roomCode)).set(asBearer(host.token));
    expect(res.status).toBe(410);
    expect(res.body.error.code).toBe('ROOM_EXPIRED');
  });

  it('DoD: invalid deck with 0 places returns 409 DECK_INVALID', async () => {
    const fixture = await createTrackedLockedDeck({ cardCount: 1 });
    const { room, host, deck } = fixture;

    // Remove places
    await prisma.deckPlace.deleteMany({ where: { deckId: deck.id } });
    await prisma.masterDeck.update({ where: { id: deck.id }, data: { size: 0 } });

    const res = await request(app).get(urlVoting(room.roomCode)).set(asBearer(host.token));
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('DECK_INVALID');
  });

  it('DoD: invalid deck with > 20 places (21) returns 409 DECK_INVALID', async () => {
    const fixture = await createTrackedLockedDeck({ cardCount: 20 });
    const { room, host, deck } = fixture;

    // Add 21st place
    await prisma.deckPlace.create({
      data: {
        deckId: deck.id,
        rank: 21,
        placeId: 'extra-place-21',
        name: 'Extra 21',
        photoUrl: '/p.jpg',
        address: 'Addr',
        latitude: 10.7,
        longitude: 106.6,
        cuisineTags: [],
        distanceKm: 1.0,
        metadataSource: 'TEAM_SEED',
        menuPreview: 'Menu',
      },
    });
    await prisma.masterDeck.update({ where: { id: deck.id }, data: { size: 21 } });

    const res = await request(app).get(urlVoting(room.roomCode)).set(asBearer(host.token));
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('DECK_INVALID');
  });
});

describe('E3-T06: Vote Status service & real-time status', () => {
  it('GET /rooms/:roomCode/voting/status returns PENDING initially, then SUBMITTED after ballot acceptance', async () => {
    const fixture = await createTrackedLockedDeck({ cardCount: 12, participantCount: 2 });
    const { room, round, host, guests, deck } = fixture;
    const guest = guests[0]!;

    // Initial status: both PENDING, deterministic initial updatedAt = round.startedAt
    const initialRes = await request(app).get(urlStatus(room.roomCode)).set(asBearer(host.token));
    expect(initialRes.status).toBe(200);
    expect(initialRes.body.roundId).toBe(round.id);
    expect(Array.isArray(initialRes.body.roster)).toBe(true);
    expect(initialRes.body.roster).toHaveLength(2);
    expect(new Date(initialRes.body.updatedAt).toISOString()).toBe(round.startedAt.toISOString());
    expect(
      initialRes.body.roster.find((p: { participantId: string }) => p.participantId === host.id)
        .status,
    ).toBe('PENDING');
    expect(
      initialRes.body.roster.find((p: { participantId: string }) => p.participantId === guest.id)
        .status,
    ).toBe('PENDING');

    // Host submits ballot
    const accepted = await createAcceptedBallot({
      roundId: round.id,
      participantId: host.id,
      deckId: deck.id,
      deckVersion: deck.version,
      superLikePlaceId: deck.places[0]!.placeId,
      normalizedHash: 'status-test-hash',
      choices: [{ placeId: deck.places[0]!.placeId, decision: 'LIKE' }],
    });

    // Updated status: Host is SUBMITTED, Guest is PENDING, updatedAt derived from acceptedAt
    const updatedRes = await request(app).get(urlStatus(room.roomCode)).set(asBearer(guest.token));
    expect(updatedRes.status).toBe(200);
    expect(updatedRes.body.roundId).toBe(round.id);
    expect(new Date(updatedRes.body.updatedAt).toISOString()).toBe(
      accepted.acceptedAt.toISOString(),
    );
    const hostEntry = updatedRes.body.roster.find(
      (p: { participantId: string }) => p.participantId === host.id,
    );
    const guestEntry = updatedRes.body.roster.find(
      (p: { participantId: string }) => p.participantId === guest.id,
    );
    expect(hostEntry.status).toBe('SUBMITTED');
    expect(guestEntry.status).toBe('PENDING');
  });

  it('DoD: payload snapshot test strictly proves no choice/progress/Super Like/totals fields', async () => {
    const fixture = await createTrackedLockedDeck({ cardCount: 12 });
    const { room, round, host, deck } = fixture;

    await createAcceptedBallot({
      roundId: round.id,
      participantId: host.id,
      deckId: deck.id,
      deckVersion: deck.version,
      superLikePlaceId: deck.places[0]!.placeId,
      normalizedHash: 'privacy-test-hash',
      choices: [
        { placeId: deck.places[0]!.placeId, decision: 'LIKE' },
        { placeId: deck.places[1]!.placeId, decision: 'PASS' },
      ],
    });

    const res = await request(app).get(urlStatus(room.roomCode)).set(asBearer(host.token));
    expect(res.status).toBe(200);
    expect(res.body.roundId).toBe(round.id);
    expect(res.body.updatedAt).toBeDefined();

    for (const entry of res.body.roster) {
      // Must only contain safe public fields
      const keys = Object.keys(entry);
      expect(keys.sort()).toEqual(['displayName', 'isHost', 'participantId', 'status'].sort());

      // Explicit privacy assertions
      expect(entry).not.toHaveProperty('choices');
      expect(entry).not.toHaveProperty('choice');
      expect(entry).not.toHaveProperty('progress');
      expect(entry).not.toHaveProperty('superLike');
      expect(entry).not.toHaveProperty('superLikePlaceId');
      expect(entry).not.toHaveProperty('total');
      expect(entry).not.toHaveProperty('totals');
      expect(entry).not.toHaveProperty('score');
    }
  });

  it('emitVoteStatusChanged broadcasts vote:status-changed without error and resolves within 2 s', async () => {
    const fixture = await createTrackedLockedDeck({ cardCount: 12 });
    const { room, round } = fixture;

    const start = Date.now();
    const payload = await emitVoteStatusChanged(room.id, round.id);
    const duration = Date.now() - start;

    expect(duration).toBeLessThan(2000); // < 2 s DoD requirement
    expect(payload.roundId).toBe(round.id);
    expect(payload.roster).toBeDefined();
    expect(payload.roster).toHaveLength(2);
    expect(payload.updatedAt).toBeDefined();
  });
});
