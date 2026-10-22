import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { createApp } from '../src/app.js';
import { hashToken } from '../src/lib/crypto.js';
import { prisma } from '../src/lib/prisma.js';
import { prismaDeckStore } from '../src/modules/deck/deck.store.prisma.js';
import { ensureSeedPlaces } from '../src/modules/place/place.seed.js';
import { deleteRooms, insertParticipant, insertRoom } from './helpers/db.js';

const app = createApp();
const created = new Set<string>();

const OPEN = {
  radiusKm: 5,
  budget: 'NO_PREFERENCE',
  cuisines: ['NO_PREFERENCE'],
  dietary: [],
  allergies: [],
};
/** Nine allergies at once: no seeded place verifiably serves all of them. */
const IMPOSSIBLE = {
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

interface Member {
  id: string;
  token: string;
}

async function roomWith(size: number) {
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

const url = (code: string, path: string) => `/api/v1/rooms/${encodeURIComponent(code)}${path}`;
const as = (m: Member) => ({ Authorization: `Bearer ${m.token}` });
const start = (code: string, host: Member) =>
  request(app).post(url(code, '/context/start')).set(as(host));
const submit = (code: string, m: Member, body: object) =>
  request(app).post(url(code, '/context/criteria/me/submit')).set(as(m)).send(body);
const generate = (code: string, m: Member, body: object = {}) =>
  request(app).post(url(code, '/deck/generate')).set(as(m)).send(body);
const getDeck = (code: string, m: Member) => request(app).get(url(code, '/deck')).set(as(m));

async function readyRoom(size = 3, criteria: object = OPEN) {
  const ctx = await roomWith(size);
  expect((await start(ctx.room.roomCode, ctx.host)).status).toBe(201);
  for (const m of ctx.members) {
    expect((await submit(ctx.room.roomCode, m, criteria)).status).toBe(200);
  }
  return ctx;
}

beforeAll(async () => {
  await ensureSeedPlaces();
});
afterEach(() => {
  vi.restoreAllMocks();
});
afterAll(async () => {
  await deleteRooms(created);
});

describe('POST /rooms/:roomCode/deck/generate (T08)', () => {
  it('creates the deck once, then returns the same deck with 200', async () => {
    const { room, host, guests } = await readyRoom();
    const first = await generate(room.roomCode, host);
    expect(first.status).toBe(201);
    expect(first.body.deck.size).toBeGreaterThan(0);
    expect(first.body.deck.size).toBeLessThanOrEqual(20);
    expect(first.body.deck.places.map((p: { rank: number }) => p.rank)).toEqual(
      first.body.deck.places.map((_: unknown, i: number) => i + 1),
    );

    const again = await generate(room.roomCode, host);
    expect(again.status).toBe(200);
    expect(again.body).toEqual(first.body);

    // Every round participant reads the same bytes (BR-20, NFR-06).
    for (const m of [host, ...guests]) {
      const res = await getDeck(room.roomCode, m);
      expect(res.status).toBe(200);
      expect(res.body).toEqual(first.body);
    }
    const round = await prisma.round.findFirstOrThrow({ where: { roomId: room.id } });
    expect(round.phase).toBe('DECK_READY');
    expect(await prisma.masterDeck.count({ where: { roundId: round.id } })).toBe(1);
  });

  it('two simultaneous generates give one deck and no 500 (BR-21)', async () => {
    const { room, host } = await readyRoom();
    const [a, b] = await Promise.all([
      generate(room.roomCode, host),
      generate(room.roomCode, host),
    ]);
    const outcomes = [a, b].map((r) => `${r.status}${r.body.error?.code ?? ''}`).sort();
    expect(['200201', '201409GENERATION_IN_PROGRESS']).toContain(outcomes.join(''));
    const round = await prisma.round.findFirstOrThrow({ where: { roomId: room.id } });
    expect(await prisma.masterDeck.count({ where: { roundId: round.id } })).toBe(1);
  });

  it('refuses a guest with NOT_HOST and an idle room with CONTEXT_NOT_STARTED', async () => {
    const idle = await roomWith(3);
    const noRound = await generate(idle.room.roomCode, idle.host);
    expect(noRound.status).toBe(409);
    expect(noRound.body.error.code).toBe('CONTEXT_NOT_STARTED');

    const { room, guests } = await readyRoom();
    const res = await generate(room.roomCode, guests[0]!);
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('NOT_HOST');
  });

  it('asks for confirmation, then excludes the pending participant for good', async () => {
    const ctx = await roomWith(4);
    const { room, host, guests } = ctx;
    await start(room.roomCode, host);
    for (const m of [host, guests[0]!, guests[1]!]) await submit(room.roomCode, m, OPEN);

    const blocked = await generate(room.roomCode, host);
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.code).toBe('CONFIRMATION_REQUIRED');

    const ok = await generate(room.roomCode, host, { proceedWithSubmittedOnly: true });
    expect(ok.status).toBe(201);

    const pending = guests[2]!;
    const denied = await getDeck(room.roomCode, pending);
    expect(denied.status).toBe(403);
    expect(denied.body.error.code).toBe('NOT_IN_CURRENT_ROUND');
    const state = await request(app).get(url(room.roomCode, '/context/state')).set(as(pending));
    expect(state.body.me).toMatchObject({
      inRound: false,
      waitingReason: 'NOT_SUBMITTED_WHEN_PROCEEDED',
    });
    expect(state.body.deck).toBeNull();
  });

  it('enforces the minimum of three submissions', async () => {
    const { room, host, guests } = await roomWith(3);
    await start(room.roomCode, host);
    await submit(room.roomCode, host, OPEN);
    await submit(room.roomCode, guests[0]!, OPEN);
    const res = await generate(room.roomCode, host, { proceedWithSubmittedOnly: true });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('NOT_ENOUGH_SUBMISSIONS');
  });

  it('no match: 422, no deck row, identical retry blocked, edit reopens', async () => {
    const { room, host, guests } = await readyRoom(3, IMPOSSIBLE);
    const res = await generate(room.roomCode, host);
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('NO_MATCHING_PLACES');

    const round = await prisma.round.findFirstOrThrow({ where: { roomId: room.id } });
    expect(round.phase).toBe('NO_MATCH');
    expect(await prisma.masterDeck.count({ where: { roundId: round.id } })).toBe(0);

    const retry = await generate(room.roomCode, host);
    expect(retry.status).toBe(409);
    expect(retry.body.error.code).toBe('CRITERIA_UNCHANGED');

    // A guest relaxes the criteria: the round reopens and generate works again.
    expect((await submit(room.roomCode, guests[0]!, OPEN)).status).toBe(200);
    for (const m of [host, guests[1]!]) await submit(room.roomCode, m, OPEN);
    const after = await generate(room.roomCode, host);
    expect(after.status).toBe(201);
  });

  it('a closed room answers 410 before any state check', async () => {
    const { room, host } = await readyRoom();
    await prisma.room.update({ where: { id: room.id }, data: { status: 'CLOSED' } });
    const res = await generate(room.roomCode, host);
    expect(res.status).toBe(410);
    expect(res.body.error.code).toBe('ROOM_CLOSED');
  });

  it('a Host who is not in the round can generate but never receives the deck', async () => {
    const ctx = await roomWith(4);
    const { room, host, guests } = ctx;
    await start(room.roomCode, host);
    for (const m of [guests[0]!, guests[1]!, guests[2]!]) await submit(room.roomCode, m, OPEN);
    // Host did not submit and proceeds: excluded, but still the room Host.
    const res = await generate(room.roomCode, host, { proceedWithSubmittedOnly: true });
    expect(res.status).toBe(201);
    expect(res.body.deck).toBeNull();
    const again = await generate(room.roomCode, host, { proceedWithSubmittedOnly: true });
    expect(again.status).toBe(200);
    expect(again.body.deck).toBeNull();
  });
});

describe('generate under failure and races (T16)', () => {
  /** Runs `hook` once, right after the criteria were read and before the engine runs (step 2). */
  function duringCompute(hook: () => Promise<void>) {
    const original = prismaDeckStore.loadCandidates.bind(prismaDeckStore);
    vi.spyOn(prismaDeckStore, 'loadCandidates').mockImplementationOnce(async (area) => {
      await hook();
      return original(area);
    });
  }

  it('room expiring mid generation: 410, no deck saved', async () => {
    const { room, host } = await readyRoom();
    duringCompute(async () => {
      await prisma.room.update({
        where: { id: room.id },
        data: { expiresAt: new Date(Date.now() - 1000) },
      });
    });
    const res = await generate(room.roomCode, host);
    expect(res.status).toBe(410);
    expect(res.body.error.code).toBe('ROOM_EXPIRED');
    const round = await prisma.round.findFirstOrThrow({ where: { roomId: room.id } });
    expect(await prisma.masterDeck.count({ where: { roundId: round.id } })).toBe(0);
  });

  it('technical failure: 503, round back to COLLECTING, exclusions kept, retry works', async () => {
    const ctx = await roomWith(4);
    const { room, host, guests } = ctx;
    await start(room.roomCode, host);
    for (const m of [host, guests[0]!, guests[1]!]) await submit(room.roomCode, m, OPEN);

    vi.spyOn(prismaDeckStore, 'loadCandidates').mockRejectedValueOnce(new Error('db down'));
    const failed = await generate(room.roomCode, host, { proceedWithSubmittedOnly: true });
    expect(failed.status).toBe(503);
    expect(failed.body.error.code).toBe('GENERATION_FAILED');

    const round = await prisma.round.findFirstOrThrow({ where: { roomId: room.id } });
    expect(round.phase).toBe('COLLECTING');
    expect(await prisma.masterDeck.count({ where: { roundId: round.id } })).toBe(0);
    const pending = await prisma.roundParticipant.findFirstOrThrow({
      where: { roundId: round.id, participantId: guests[2]!.id },
    });
    expect(pending.excluded).toBe(true);

    const retry = await generate(room.roomCode, host);
    expect(retry.status).toBe(201);
  });

  it('a participant leaving between the read and the save does not block the deck', async () => {
    const { room, host, guests } = await readyRoom(4);
    duringCompute(async () => {
      await prisma.participant.delete({ where: { id: guests[2]!.id } });
    });
    const res = await generate(room.roomCode, host);
    expect(res.status).toBe(201);
    const round = await prisma.round.findFirstOrThrow({ where: { roomId: room.id } });
    expect(await prisma.masterDeck.count({ where: { roundId: round.id } })).toBe(1);
  });

  it('two Host tabs pressing Proceed at once exclude the pending guest once and save one deck', async () => {
    const ctx = await roomWith(4);
    const { room, host, guests } = ctx;
    await start(room.roomCode, host);
    for (const m of [host, guests[0]!, guests[1]!]) await submit(room.roomCode, m, OPEN);

    const body = { proceedWithSubmittedOnly: true };
    const [a, b] = await Promise.all([
      generate(room.roomCode, host, body),
      generate(room.roomCode, host, body),
    ]);
    for (const r of [a, b]) {
      expect([200, 201, 409]).toContain(r.status);
      if (r.status === 409) expect(r.body.error.code).toBe('GENERATION_IN_PROGRESS');
    }
    expect([a, b].some((r) => r.status === 201)).toBe(true);
    const round = await prisma.round.findFirstOrThrow({ where: { roomId: room.id } });
    expect(await prisma.masterDeck.count({ where: { roundId: round.id } })).toBe(1);
    const excluded = await prisma.roundParticipant.count({
      where: { roundId: round.id, excluded: true },
    });
    expect(excluded).toBe(1);
  });
});

describe('GET /rooms/:roomCode/deck (6.10)', () => {
  it('404 DECK_NOT_FOUND before generation, 409 CONTEXT_NOT_STARTED without a round', async () => {
    const { room, host } = await readyRoom();
    const early = await getDeck(room.roomCode, host);
    expect(early.status).toBe(404);
    expect(early.body.error.code).toBe('DECK_NOT_FOUND');

    const idle = await roomWith(3);
    const none = await getDeck(idle.room.roomCode, idle.host);
    expect(none.status).toBe(409);
    expect(none.body.error.code).toBe('CONTEXT_NOT_STARTED');
  });

  it('recovery returns the deck inside /context/state for a round participant', async () => {
    const { room, host, guests } = await readyRoom();
    const made = await generate(room.roomCode, host);
    const state = await request(app).get(url(room.roomCode, '/context/state')).set(as(guests[0]!));
    expect(state.status).toBe(200);
    expect(state.body.round.phase).toBe('DECK_READY');
    expect(state.body.deck).toEqual(made.body.deck);
  });
});
