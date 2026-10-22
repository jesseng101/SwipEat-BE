import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';

import { createApp } from '../src/app.js';
import { hashToken } from '../src/lib/crypto.js';
import { prisma } from '../src/lib/prisma.js';
import { deleteRooms, insertParticipant, insertRoom } from './helpers/db.js';

const app = createApp();
const created = new Set<string>();

async function setupRoomWithParticipants(count = 3) {
  const room = await insertRoom();
  created.add(room.roomCode);

  const hostToken = `host-token-${room.roomCode}`;
  const host = await insertParticipant(room.id, 'HostUser', { role: 'HOST' });
  await prisma.participant.update({
    where: { id: host.id },
    data: { sessionTokenHash: hashToken(hostToken) },
  });

  const guests = [];
  for (let i = 1; i < count; i++) {
    const guestToken = `guest-token-${i}-${room.roomCode}`;
    const guest = await insertParticipant(room.id, `GuestUser${i}`, { role: 'GUEST' });
    await prisma.participant.update({
      where: { id: guest.id },
      data: { sessionTokenHash: hashToken(guestToken) },
    });
    guests.push({ ...guest, token: guestToken });
  }

  return { room, host: { ...host, token: hostToken }, guests };
}

afterAll(async () => {
  await deleteRooms(created);
});

describe('Use Case Concurrency: Epic 2 Context Collection', () => {
  it('handles concurrent Start from two Host tabs (serializes to one round: 201 and 200, no 500)', async () => {
    const { room, host } = await setupRoomWithParticipants(3);

    const [res1, res2] = await Promise.all([
      request(app)
        .post(`/api/v1/rooms/${encodeURIComponent(room.roomCode)}/context/start`)
        .set('Authorization', `Bearer ${host.token}`),
      request(app)
        .post(`/api/v1/rooms/${encodeURIComponent(room.roomCode)}/context/start`)
        .set('Authorization', `Bearer ${host.token}`),
    ]);

    const statuses = [res1.status, res2.status].sort();
    expect(statuses).toEqual([200, 201]);

    const round201 = (res1.status === 201 ? res1 : res2).body;
    const round200 = (res1.status === 200 ? res1 : res2).body;

    expect(round201.round.roundNo).toBe(1);
    expect(round200.round.roundNo).toBe(1);
    expect(round201.round.phase).toBe('COLLECTING');
    expect(round200.round.phase).toBe('COLLECTING');

    const rounds = await prisma.round.findMany({ where: { roomId: room.id } });
    expect(rounds).toHaveLength(1);
    expect(rounds[0]!.roundNo).toBe(1);
  });

  it('rejects save during GENERATING with 409 CRITERIA_LOCKED', async () => {
    const { room, host, guests } = await setupRoomWithParticipants(3);

    // Start round
    await request(app)
      .post(`/api/v1/rooms/${encodeURIComponent(room.roomCode)}/context/start`)
      .set('Authorization', `Bearer ${host.token}`);

    // Update round phase to GENERATING in DB
    const round = await prisma.round.findFirstOrThrow({ where: { roomId: room.id } });
    await prisma.round.update({
      where: { id: round.id },
      data: { phase: 'GENERATING' },
    });

    const guest = guests[0]!;

    // Save draft during GENERATING
    const resDraft = await request(app)
      .put(`/api/v1/rooms/${encodeURIComponent(room.roomCode)}/context/criteria/me`)
      .set('Authorization', `Bearer ${guest.token}`)
      .send({
        radiusKm: 5,
        budget: 'MODERATE',
        cuisines: ['VIETNAMESE'],
        dietary: [],
        allergies: [],
      });

    expect(resDraft.status).toBe(409);
    expect(resDraft.body.error.code).toBe('CRITERIA_LOCKED');

    // Submit during GENERATING
    const resSubmit = await request(app)
      .post(`/api/v1/rooms/${encodeURIComponent(room.roomCode)}/context/criteria/me/submit`)
      .set('Authorization', `Bearer ${guest.token}`)
      .send({
        radiusKm: 5,
        budget: 'MODERATE',
        cuisines: ['VIETNAMESE'],
        dietary: [],
        allergies: [],
      });

    expect(resSubmit.status).toBe(409);
    expect(resSubmit.body.error.code).toBe('CRITERIA_LOCKED');
  });

  it('handles two tabs saving draft at once without version collision or 500 error', async () => {
    const { room, host, guests } = await setupRoomWithParticipants(3);

    // Start round
    await request(app)
      .post(`/api/v1/rooms/${encodeURIComponent(room.roomCode)}/context/start`)
      .set('Authorization', `Bearer ${host.token}`);

    const guest = guests[0]!;

    // Two concurrent saves from the same participant
    const [save1, save2] = await Promise.all([
      request(app)
        .put(`/api/v1/rooms/${encodeURIComponent(room.roomCode)}/context/criteria/me`)
        .set('Authorization', `Bearer ${guest.token}`)
        .send({
          radiusKm: 3,
          budget: 'BUDGET',
          cuisines: ['NO_PREFERENCE'],
          dietary: [],
          allergies: [],
        }),
      request(app)
        .put(`/api/v1/rooms/${encodeURIComponent(room.roomCode)}/context/criteria/me`)
        .set('Authorization', `Bearer ${guest.token}`)
        .send({
          radiusKm: 5,
          budget: 'PREMIUM',
          cuisines: ['JAPANESE'],
          dietary: [],
          allergies: [],
        }),
    ]);

    expect(save1.status).toBe(200);
    expect(save2.status).toBe(200);

    const round = await prisma.round.findFirstOrThrow({ where: { roomId: room.id } });
    const records = await prisma.criteriaRecord.findMany({
      where: { roundId: round.id, participantId: guest.id },
    });

    expect(records).toHaveLength(1);
    expect(records[0]!.version).toBe(2);
  });
});
