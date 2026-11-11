// Shared helpers for the EPIC 2 deck integration tests (real Postgres, real routes).

import request from 'supertest';
import { expect } from 'vitest';

import { createApp } from '../../src/app.js';
import { hashToken } from '../../src/lib/crypto.js';
import { prisma } from '../../src/lib/prisma.js';
import { insertParticipant, insertRoom } from './db.js';

export const app = createApp();
export const created = new Set<string>();

export const OPEN = {
  radiusKm: 5,
  budget: 'NO_PREFERENCE',
  cuisines: ['NO_PREFERENCE'],
  dietary: [],
  allergies: [],
};
/** Nine allergies at once: no seeded place verifiably serves all of them. */
export const IMPOSSIBLE = {
  ...OPEN,
  radiusKm: 1,
  allergies: [
    'MILK',
    'EGGS',
    'FISH',
    'CRUSTACEAN_SHELLFISH',
    'TREE_NUTS',
    'PEANUTS',
    'WHEAT',
    'SOY',
    'SESAME',
  ],
};

export interface Member {
  id: string;
  token: string;
}

export async function roomWith(size: number) {
  const room = await insertRoom();
  created.add(room.roomCode);
  const members: Member[] = [];
  for (let i = 0; i < size; i++) {
    const token = `deck-${i}-${room.roomCode}`;
    const p = await insertParticipant(room.id, `Member${i}`, { role: i === 0 ? 'HOST' : 'GUEST' });
    await prisma.participant.update({
      where: { id: p.id },
      data: { sessionTokenHash: hashToken(token) },
    });
    members.push({ id: p.id, token });
  }
  return { room, host: members[0]!, guests: members.slice(1), members };
}

export const url = (code: string, path: string) =>
  `/api/v1/rooms/${encodeURIComponent(code)}${path}`;
export const as = (m: Member) => ({ Authorization: `Bearer ${m.token}` });
export const start = (code: string, host: Member) =>
  request(app).post(url(code, '/context/start')).set(as(host));
export const submit = (code: string, m: Member, body: object) =>
  request(app).post(url(code, '/context/criteria/me/submit')).set(as(m)).send(body);
export const generate = (code: string, m: Member, body: object = {}) =>
  request(app).post(url(code, '/deck/generate')).set(as(m)).send(body);
export const getDeck = (code: string, m: Member) => request(app).get(url(code, '/deck')).set(as(m));

export async function readyRoom(size = 3, criteria: object = OPEN) {
  const ctx = await roomWith(size);
  expect((await start(ctx.room.roomCode, ctx.host)).status).toBe(201);
  for (const m of ctx.members) {
    expect((await submit(ctx.room.roomCode, m, criteria)).status).toBe(200);
  }
  return ctx;
}
