// T16: end-to-end scenarios with real Socket.IO clients, real HTTP routes and real Postgres.
// Covers happy path, no match then revise, leaving below 3, parallel actions, privacy and
// allergy safety. Nothing is mocked.

import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

import request from 'supertest';
import { io as connect, type Socket } from 'socket.io-client';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { prisma } from '../src/lib/prisma.js';
import { syncContextOnParticipantChange } from '../src/modules/context/context.service.js';
import { registerParticipantChangeHook } from '../src/modules/lobby/lobby.events.js';
import { initSocket, runExpiryJob, stopExpiryJob } from '../src/modules/lobby/lobby.gateway.js';
import { ensureSeedPlaces } from '../src/modules/place/place.seed.js';
import { deleteRooms } from './helpers/db.js';
import {
  IMPOSSIBLE,
  OPEN,
  app,
  as,
  created,
  generate,
  getDeck,
  readyRoom,
  roomWith,
  start,
  submit,
  url,
  type Member,
} from './helpers/epic2.js';

const server = createServer(app);
let baseUrl = '';
const sockets: Socket[] = [];

interface Client {
  member: Member;
  socket: Socket;
  events: { event: string; payload: unknown }[];
  names: () => string[];
}

beforeAll(async () => {
  await ensureSeedPlaces();
  // Same wiring as src/server.ts: membership changes feed the EPIC 2 status.
  registerParticipantChangeHook(syncContextOnParticipantChange);
  initSocket(server);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  baseUrl = `http://localhost:${(server.address() as AddressInfo).port}`;
});

afterEach(() => {
  for (const s of sockets.splice(0)) s.disconnect();
});

afterAll(async () => {
  stopExpiryJob();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await deleteRooms(created);
});

async function open(member: Member): Promise<Client> {
  const socket = connect(baseUrl, { auth: { token: member.token }, transports: ['websocket'] });
  sockets.push(socket);
  const events: Client['events'] = [];
  socket.onAny((event: string, payload: unknown) => events.push({ event, payload }));
  await new Promise<void>((resolve, reject) => {
    socket.once('connect', resolve);
    socket.once('connect_error', reject);
  });
  // The server joins the channels asynchronously: wait for its first message.
  await vi.waitFor(() => expect(events.some((e) => e.event === 'lobby:state')).toBe(true));
  return { member, socket, events, names: () => events.map((e) => e.event) };
}

const count = (c: Client, event: string) => c.names().filter((n) => n === event).length;
const CRITERIA_KEYS = ['allergies', 'dietary', 'radiusKm', 'budget', 'cuisines'];

/** True when any object in `value` has a key that only a criteria record carries. */
function leaksCriteria(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(leaksCriteria);
  if (value && typeof value === 'object') {
    return Object.entries(value).some(([k, v]) => CRITERIA_KEYS.includes(k) || leaksCriteria(v));
  }
  return false;
}

describe('happy path with real sockets', () => {
  it('3 participants: start, submit, generate; each client gets one deck on its own channel', async () => {
    const { room, host, guests, members } = await roomWith(3);
    const clients = await Promise.all(members.map(open));

    expect((await start(room.roomCode, host)).status).toBe(201);
    for (const m of members) expect((await submit(room.roomCode, m, OPEN)).status).toBe(200);

    const res = await generate(room.roomCode, host);
    expect(res.status).toBe(201);

    for (const c of clients) {
      await vi.waitFor(() => expect(count(c, 'deck:ready')).toBe(1));
      const ready = c.events.find((e) => e.event === 'deck:ready')!;
      expect((ready.payload as { deck: unknown }).deck).toEqual(res.body.deck);
      expect(count(c, 'deck:generating')).toBe(1);
    }
    // Same recovery afterwards, as a refreshing guest would do.
    const again = await getDeck(room.roomCode, guests[0]!);
    expect(again.body.deck).toEqual(res.body.deck);
  });

  it('privacy: nothing a client receives (events or API) carries another participant criteria', async () => {
    const { room, host, guests, members } = await roomWith(3);
    const clients = await Promise.all(members.map(open));
    await start(room.roomCode, host);
    const distinct = [
      { ...OPEN, allergies: ['MILK'] },
      { ...OPEN, allergies: ['EGGS'] },
      { ...OPEN, allergies: ['SOY'] },
    ];
    for (const [i, m] of members.entries()) await submit(room.roomCode, m, distinct[i]!);
    const res = await generate(room.roomCode, host);
    expect(res.status).toBe(201);
    for (const c of clients) await vi.waitFor(() => expect(count(c, 'deck:ready')).toBe(1));

    for (const [i, c] of clients.entries()) {
      for (const e of c.events) {
        if (e.event === 'criteria:updated') {
          // Own criteria only, and only ever on the owner's channel (contract 8.1).
          const got = (e.payload as { criteria: { allergies: string[] } }).criteria;
          expect(got.allergies).toEqual(distinct[i]!.allergies);
        } else {
          expect(leaksCriteria(e.payload), e.event).toBe(false);
        }
      }
    }
    // API: the group status never carries anyone's criteria values.
    for (const m of [host, ...guests]) {
      const status = await request(app).get(url(room.roomCode, '/context/status')).set(as(m));
      expect(leaksCriteria(status.body)).toBe(false);
    }
    // The state endpoint shows only the caller's own criteria, nothing else of the kind.
    for (const [i, m] of members.entries()) {
      const state = await request(app).get(url(room.roomCode, '/context/state')).set(as(m));
      expect(state.body.myCriteria.allergies).toEqual(distinct[i]!.allergies);
      const rest: Record<string, unknown> = { ...state.body };
      delete rest.myCriteria; // the caller's own, asserted above
      expect(leaksCriteria(rest)).toBe(false);
    }
  });
});

describe('people outside the round never get the deck (contract 8.1, AC-10.2)', () => {
  it('a late joiner and a participant excluded at Proceed get status events but no deck:ready', async () => {
    const { room, host, guests } = await roomWith(4);
    await start(room.roomCode, host);
    const pending = guests[2]!; // never submits: excluded at Proceed
    for (const m of [host, guests[0]!, guests[1]!]) await submit(room.roomCode, m, OPEN);

    // Late joiner through the real join route while the round is already running.
    const joined = await request(app)
      .post(`/api/v1/rooms/${room.roomCode}/participants`)
      .send({ nickname: 'Late Joiner' });
    expect(joined.status).toBe(201);
    const late: Member = {
      id: joined.body.participant.participantId,
      token: joined.body.participantToken,
    };

    const [inRound, pendingClient, lateClient] = await Promise.all([
      open(host),
      open(pending),
      open(late),
    ]);
    const res = await generate(room.roomCode, host, { proceedWithSubmittedOnly: true });
    expect(res.status).toBe(201);

    await vi.waitFor(() => expect(count(inRound, 'deck:ready')).toBe(1));
    for (const outsider of [pendingClient, lateClient]) {
      await vi.waitFor(() => expect(count(outsider, 'context:status-changed')).toBeGreaterThan(0));
      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(count(outsider, 'deck:ready')).toBe(0);
      expect(JSON.stringify(outsider.events)).not.toContain(res.body.deck.generatedAt);
    }
  });
});

describe('no match, revise, retry', () => {
  it('no match notifies everyone; identical retry is refused; a revised set succeeds', async () => {
    const { room, host, members } = await readyRoom(3, IMPOSSIBLE);
    const clients = await Promise.all(members.map(open));

    const first = await generate(room.roomCode, host);
    expect(first.status).toBe(422);
    for (const c of clients) await vi.waitFor(() => expect(count(c, 'deck:no-match')).toBe(1));

    const same = await generate(room.roomCode, host);
    expect(same.status).toBe(409);
    expect(same.body.error.code).toBe('CRITERIA_UNCHANGED');

    // One participant revises (contract 6.6: differing values reopen the round); the set changed.
    const revised = await submit(room.roomCode, members[0]!, OPEN);
    expect(revised.status).toBe(200);
    const reopened = await prisma.round.findFirstOrThrow({ where: { roomId: room.id } });
    expect(reopened.phase).toBe('COLLECTING');
    for (const m of members.slice(1))
      expect((await submit(room.roomCode, m, OPEN)).status).toBe(200);
    const retry = await generate(room.roomCode, host);
    expect(retry.status).toBe(201);
    for (const c of clients) await vi.waitFor(() => expect(count(c, 'deck:ready')).toBe(1));
  });
});

describe('leaving below the minimum', () => {
  it('a participant leaves, 2 remain: generate is blocked and nothing is generated', async () => {
    const { room, host, guests } = await readyRoom(3);
    const leaver = guests[1]!;
    const hostClient = await open(host);
    const left = await request(app).delete(url(room.roomCode, '/participants/me')).set(as(leaver));
    expect(left.status).toBe(204);
    await vi.waitFor(() => {
      const left = hostClient.events.filter((e) => e.event === 'context:status-changed');
      const last = left.at(-1)?.payload as {
        status: { blockingReason: string | null };
        lastEvent: { type: string };
      };
      expect(last.lastEvent.type).toBe('PARTICIPANT_LEFT');
      expect(last.status.blockingReason).toBe('TOO_FEW_PARTICIPANTS');
    });

    const res = await generate(room.roomCode, host);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('NOT_ENOUGH_PARTICIPANTS');
    const round = await prisma.round.findFirstOrThrow({ where: { roomId: room.id } });
    expect(await prisma.masterDeck.count({ where: { roundId: round.id } })).toBe(0);
  });
});

describe('concurrency over the real server', () => {
  it('parallel generate from three Host tabs: one deck, one deck:ready per client', async () => {
    const { room, host, members } = await readyRoom(3);
    const clients = await Promise.all(members.map(open));

    const results = await Promise.all([1, 2, 3].map(() => generate(room.roomCode, host)));
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    for (const r of results.filter((r) => r.status !== 201)) {
      // Either it waited for the winner (the existing deck) or it saw the round generating.
      if (r.status === 409) expect(r.body.error.code).toBe('GENERATION_IN_PROGRESS');
      else expect(r.status).toBe(200);
    }

    for (const c of clients) await vi.waitFor(() => expect(count(c, 'deck:ready')).toBe(1));
    await new Promise((resolve) => setTimeout(resolve, 150));
    for (const c of clients) expect(count(c, 'deck:ready')).toBe(1);
    const round = await prisma.round.findFirstOrThrow({ where: { roomId: room.id } });
    expect(await prisma.masterDeck.count({ where: { roundId: round.id } })).toBe(1);
  });

  it('the same participant submitting from three tabs leaves exactly one criteria record', async () => {
    const { room, host } = await roomWith(3);
    await start(room.roomCode, host);
    const results = await Promise.all([1, 2, 3].map(() => submit(room.roomCode, host, OPEN)));
    for (const r of results) expect(r.status).toBe(200);
    const round = await prisma.round.findFirstOrThrow({ where: { roomId: room.id } });
    expect(
      await prisma.criteriaRecord.count({ where: { roundId: round.id, participantId: host.id } }),
    ).toBe(1);
  });
});

describe('allergy safety', () => {
  it('every place in the deck verifiably serves each submitted allergy', async () => {
    const { room, host, members } = await roomWith(3);
    await start(room.roomCode, host);
    const allergies = ['CRUSTACEAN_SHELLFISH', 'FISH'];
    for (const m of members) await submit(room.roomCode, m, { ...OPEN, allergies });
    const res = await generate(room.roomCode, host);

    // The scenario must really produce a deck, otherwise the loop below proves nothing.
    expect(res.status).toBe(201);
    const deckIds = (res.body.deck.places as { placeId: string }[]).map((p) => p.placeId);
    expect(deckIds.length).toBeGreaterThan(0);
    for (const id of deckIds) {
      const row = await prisma.place.findUniqueOrThrow({ where: { id } });
      for (const a of allergies) expect(row.allergenAccommodationTags).toContain(a);
    }
    // And the exclusion is real: places that do not verifiably serve both exist, yet none is in the deck.
    const unsafe = await prisma.place.findMany({
      where: { NOT: { allergenAccommodationTags: { hasEvery: allergies } } },
      select: { id: true },
    });
    expect(unsafe.length).toBeGreaterThan(0);
    const unsafeIds = new Set(unsafe.map((p) => p.id));
    expect(deckIds.some((id) => unsafeIds.has(id))).toBe(false);
  });
});

// runExpiryJob() is global: it also flips any other past-due ACTIVE room in the shared test DB.
// That is harmless today (other files only expect ROOM_EXPIRED for past-due rooms), but keep it in
// mind when adding tests that depend on a past-due room staying ACTIVE.
describe('room expiry (T09)', () => {
  it('the expiry job ends every Epic 2 screen, and old rooms take criteria and deck with them', async () => {
    const { room, host, members } = await readyRoom(3);
    expect((await generate(room.roomCode, host)).status).toBe(201);
    const clients = await Promise.all(members.map(open));
    const round = await prisma.round.findFirstOrThrow({ where: { roomId: room.id } });

    await prisma.room.update({
      where: { id: room.id },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    await runExpiryJob();
    for (const c of clients) await vi.waitFor(() => expect(count(c, 'room:expired')).toBe(1));

    // Still within the retention window: data stays, but every read endpoint answers 410.
    expect(
      (await request(app).get(url(room.roomCode, '/context/state')).set(as(host))).status,
    ).toBe(410);
    expect(await prisma.masterDeck.count({ where: { roundId: round.id } })).toBe(1);

    // After the retention window the cleanup removes the room and everything scoped to it.
    const longAgo = new Date(Date.now() - 400 * 24 * 60 * 60 * 1000);
    await prisma.room.update({ where: { id: room.id }, data: { expiresAt: longAgo } });
    await runExpiryJob();
    expect(await prisma.room.count({ where: { id: room.id } })).toBe(0);
    expect(await prisma.criteriaRecord.count({ where: { roundId: round.id } })).toBe(0);
    expect(await prisma.masterDeck.count({ where: { roundId: round.id } })).toBe(0);
    expect(await prisma.round.count({ where: { id: round.id } })).toBe(0);
  });
});
