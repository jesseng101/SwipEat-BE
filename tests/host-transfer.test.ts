import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';

import { createApp } from '../src/app.js';
import { hashToken } from '../src/lib/crypto.js';
import { prisma } from '../src/lib/prisma.js';
import { onHostTimeout } from '../src/modules/lobby/lobby.service.js';
import { deleteRooms, insertParticipant, insertRoom } from './helpers/db.js';

const app = createApp();
const created = new Set<string>();

async function roomWithHostAndGuest() {
  const room = await insertRoom();
  created.add(room.roomCode);

  const host = await insertParticipant(room.id, 'Host', {
    role: 'HOST',
    connectionStatus: 'CONNECTED',
  });
  const guest = await insertParticipant(room.id, 'Guest', {
    role: 'GUEST',
    connectionStatus: 'CONNECTED',
  });

  return { room, host, guest };
}

afterAll(async () => {
  await deleteRooms(created);
});

describe('Host transfer tests', () => {
  it('host leave with new host -> 204 + new host has role = HOST', async () => {
    const { room, host, guest } = await roomWithHostAndGuest();

    const hostToken = 'dummy-host-token-for-leave';
    await prisma.participant.update({
      where: { id: host.id },
      data: { sessionTokenHash: hashToken(hostToken) },
    });

    const res = await request(app)
      .delete(`/api/v1/rooms/${encodeURIComponent(room.roomCode)}/participants/me`)
      .set('Authorization', `Bearer ${hostToken}`)
      .send({ newHostParticipantId: guest.id });

    expect(res.status).toBe(204);

    const updatedGuest = await prisma.participant.findUniqueOrThrow({
      where: { id: guest.id },
    });
    expect(updatedGuest.role).toBe('HOST');

    const deletedHost = await prisma.participant.findUnique({
      where: { id: host.id },
    });
    expect(deletedHost).toBeNull();
  });

  it('host timeout -> new host has role = HOST', async () => {
    const { host, guest } = await roomWithHostAndGuest();

    await prisma.participant.update({
      where: { id: host.id },
      data: { connectionStatus: 'GRACE_PERIOD' },
    });

    const result = await onHostTimeout(host.id);
    expect(result).not.toBeNull();
    expect(result?.newHostId).toBe(guest.id);

    const updatedGuest = await prisma.participant.findUniqueOrThrow({
      where: { id: guest.id },
    });
    expect(updatedGuest.role).toBe('HOST');

    const deletedHost = await prisma.participant.findUnique({
      where: { id: host.id },
    });
    expect(deletedHost).toBeNull();
  });
});
