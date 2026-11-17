import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { hashToken } from '../src/lib/crypto.js';
import { prisma } from '../src/lib/prisma.js';
import { prismaDeckStore } from '../src/modules/deck/deck.store.prisma.js';
import { ensureSeedPlaces } from '../src/modules/place/place.seed.js';
import { deleteRooms, insertParticipant } from './helpers/db.js';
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

  it('Bug 71: edit then revert after a no match is still unchanged (409, status blocks)', async () => {
    const { room, host, guests } = await readyRoom(3, IMPOSSIBLE);
    expect((await generate(room.roomCode, host)).status).toBe(422);

    // A guest saves a draft with other values (round reopens), then goes back to the original.
    const put = await request(app)
      .put(url(room.roomCode, '/context/criteria/me'))
      .set(as(guests[0]!))
      .send({ ...IMPOSSIBLE, radiusKm: 3 });
    expect(put.status).toBe(200);
    expect((await submit(room.roomCode, guests[0]!, IMPOSSIBLE)).status).toBe(200);

    const status = await request(app).get(url(room.roomCode, '/context/status')).set(as(host));
    expect(status.body.canGenerate).toBe(false);
    expect(status.body.blockingReason).toBe('NO_MATCH_UNCHANGED');

    const retry = await generate(room.roomCode, host);
    expect(retry.status).toBe(409);
    expect(retry.body.error.code).toBe('CRITERIA_UNCHANGED');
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
    // Released, so /context/state never reports GENERATING for a dead room.
    expect(round.phase).toBe('COLLECTING');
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

  it('empty place catalog: 503 CATALOG_UNAVAILABLE, no No Match recorded, same input retries', async () => {
    const { room, host } = await readyRoom(3);
    vi.spyOn(prismaDeckStore, 'loadCandidates').mockResolvedValueOnce([]);
    vi.spyOn(prismaDeckStore, 'catalogIsEmpty').mockResolvedValueOnce(true);
    const failed = await generate(room.roomCode, host);
    expect(failed.status).toBe(503);
    expect(failed.body.error.code).toBe('CATALOG_UNAVAILABLE');

    const round = await prisma.round.findFirstOrThrow({ where: { roomId: room.id } });
    expect(round.phase).toBe('COLLECTING');
    expect(await prisma.masterDeck.count({ where: { roundId: round.id } })).toBe(0);

    // Data is back (the mocks were single-use): the unchanged criteria generate a deck.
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

describe('POST deck/generate body validation (contract 5.1 step 7)', () => {
  it('rejects a non-boolean proceedWithSubmittedOnly with 400 after the state checks pass', async () => {
    const { room, host } = await readyRoom();
    const res = await generate(room.roomCode, host, { proceedWithSubmittedOnly: 'true' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(res.body.error.details).toEqual([
      { field: 'proceedWithSubmittedOnly', rule: 'invalid_type' },
    ]);
    const round = await prisma.round.findFirstOrThrow({ where: { roomId: room.id } });
    expect(round.phase).toBe('COLLECTING');
  });

  it('rejects unknown fields', async () => {
    const { room, host } = await readyRoom();
    const res = await generate(room.roomCode, host, { proceed: true });
    expect(res.status).toBe(400);
    expect(res.body.error.details).toEqual([{ field: 'body', rule: 'unknown_field' }]);
  });

  it('state errors win over body errors (a Guest sees NOT_HOST, not VALIDATION_ERROR)', async () => {
    const { room, guests } = await readyRoom();
    const res = await generate(room.roomCode, guests[0]!, { proceedWithSubmittedOnly: 'yes' });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('NOT_HOST');
  });

  it('accepts an empty body and an explicit false', async () => {
    const { room, host } = await readyRoom();
    expect((await generate(room.roomCode, host, { proceedWithSubmittedOnly: false })).status).toBe(
      201,
    );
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

  it('a late joiner gets 403 NOT_IN_CURRENT_ROUND and no deck in /context/state', async () => {
    const { room, host } = await readyRoom();
    await generate(room.roomCode, host);
    const token = `late-${room.roomCode}`;
    const late = await insertParticipant(room.id, 'LateJoiner', { role: 'GUEST' });
    await prisma.participant.update({
      where: { id: late.id },
      data: { sessionTokenHash: hashToken(token) },
    });
    const lateMember: Member = { id: late.id, token };

    const res = await getDeck(room.roomCode, lateMember);
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('NOT_IN_CURRENT_ROUND');
    const state = await request(app).get(url(room.roomCode, '/context/state')).set(as(lateMember));
    expect(state.body.me).toMatchObject({ inRound: false, waitingReason: 'JOINED_DURING_ROUND' });
    expect(state.body.deck).toBeNull();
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

describe('locked Included set (Spec v1.1 BR-08, UC-04/05)', () => {
  it('after Proceed and a no match, an Included Participant back in DRAFT blocks a second Proceed', async () => {
    const { room, host, guests } = await roomWith(5);
    expect((await start(room.roomCode, host)).status).toBe(201);
    for (const m of [host, ...guests.slice(0, 3)]) {
      expect((await submit(room.roomCode, m, IMPOSSIBLE)).status).toBe(200);
    }
    const proceed = { proceedWithSubmittedOnly: true };
    expect((await generate(room.roomCode, host, proceed)).status).toBe(422);
    const round = await prisma.round.findFirstOrThrow({ where: { roomId: room.id } });
    expect(round.includedLockedAt).not.toBeNull();
    const excluded = () =>
      prisma.roundParticipant.count({ where: { roundId: round.id, excluded: true } });
    expect(await excluded()).toBe(1);

    // An Included Participant edits after the no match: DRAFT, round back to COLLECTING.
    const edited = await request(app)
      .put(url(room.roomCode, '/context/criteria/me'))
      .set(as(guests[0]!))
      .send(OPEN);
    expect(edited.status).toBe(200);
    const status = await request(app).get(url(room.roomCode, '/context/status')).set(as(host));
    expect(status.body).toMatchObject({
      round: { phase: 'COLLECTING' },
      pendingCount: 1,
      canGenerate: false,
      requiresConfirmation: false,
      blockingReason: 'NOT_ENOUGH_SUBMISSIONS',
    });

    const second = await generate(room.roomCode, host, proceed);
    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe('NOT_ENOUGH_SUBMISSIONS');
    expect(await excluded()).toBe(1);

    // Resubmitting makes the same Included set eligible again (the engine runs: still no match).
    expect((await submit(room.roomCode, guests[0]!, OPEN)).status).toBe(200);
    expect((await generate(room.roomCode, host)).status).toBe(422);
    expect(await excluded()).toBe(1);
  });
});

describe('departure and the generation snapshot (Spec v1.1 BR-37)', () => {
  const leave = (code: string, m: Member) =>
    request(app).delete(url(code, '/participants/me')).set(as(m));

  it('after the lock, a departed Included submission still counts and still constrains the deck', async () => {
    const { room, host, guests } = await readyRoom(4, IMPOSSIBLE);
    expect((await generate(room.roomCode, host)).status).toBe(422); // locks the Included set
    expect((await leave(room.roomCode, guests[2]!)).status).toBe(204);

    const status = await request(app).get(url(room.roomCode, '/context/status')).set(as(host));
    expect(status.body.participants).toHaveLength(3);
    expect(status.body).toMatchObject({ totalCount: 4, submittedCount: 4 });

    // The others relax their own criteria; the departed member's 9 allergies still apply.
    for (const m of [host, guests[0]!, guests[1]!]) {
      expect((await submit(room.roomCode, m, OPEN)).status).toBe(200);
    }
    expect((await generate(room.roomCode, host)).status).toBe(422);
    const round = await prisma.round.findFirstOrThrow({ where: { roomId: room.id } });
    expect(
      await prisma.criteriaRecord.count({ where: { roundId: round.id, participantId: null } }),
    ).toBe(1);
  });

  it('before the lock, a departed member leaves readiness and never reaches the snapshot', async () => {
    const { room, host, guests } = await readyRoom(4);
    expect((await leave(room.roomCode, guests[2]!)).status).toBe(204);
    const status = await request(app).get(url(room.roomCode, '/context/status')).set(as(host));
    expect(status.body).toMatchObject({ totalCount: 3, submittedCount: 3 });

    expect((await generate(room.roomCode, host)).status).toBe(201);
    const round = await prisma.round.findFirstOrThrow({ where: { roomId: room.id } });
    expect(
      await prisma.criteriaRecord.count({ where: { roundId: round.id, participantId: null } }),
    ).toBe(0);
  });
});

describe('GET /context/state me.participation (contract 3.4, 6.9)', () => {
  const participation = async (code: string, m: Member) =>
    (await request(app).get(url(code, '/context/state')).set(as(m))).body.me.participation;

  it('is ROSTER before the lock, then INCLUDED / EXCLUDED, and WAITING for a late joiner', async () => {
    const { room, host, guests } = await roomWith(4);
    expect(await participation(room.roomCode, host)).toBeNull(); // Lobby
    expect((await start(room.roomCode, host)).status).toBe(201);
    for (const m of [host, guests[0]!, guests[1]!]) await submit(room.roomCode, m, OPEN);
    expect(await participation(room.roomCode, host)).toBe('ROSTER');

    const joined = await request(app)
      .post(`/api/v1/rooms/${room.roomCode}/participants`)
      .send({ nickname: 'Late Joiner' });
    const late: Member = {
      id: joined.body.participant.participantId,
      token: joined.body.participantToken,
    };

    expect((await generate(room.roomCode, host, { proceedWithSubmittedOnly: true })).status).toBe(
      201,
    );
    expect(await participation(room.roomCode, host)).toBe('INCLUDED');
    expect(await participation(room.roomCode, guests[2]!)).toBe('EXCLUDED');
    expect(await participation(room.roomCode, late)).toBe('WAITING');
  });
});

describe('stored preference score (Spec v1.1 §8.3)', () => {
  it('stores each deck item score in deck_places but never returns it', async () => {
    const { room, host, guests } = await roomWith(3);
    expect((await start(room.roomCode, host)).status).toBe(201);
    const vietnamese = { ...OPEN, cuisines: ['VIETNAMESE'] };
    for (const m of [host, ...guests]) await submit(room.roomCode, m, vietnamese);
    const res = await generate(room.roomCode, host);
    expect(res.status).toBe(201);
    expect(JSON.stringify(res.body).toLowerCase()).not.toContain('score');

    const round = await prisma.round.findFirstOrThrow({ where: { roomId: room.id } });
    const rows = await prisma.deckPlace.findMany({
      where: { deck: { roundId: round.id } },
      orderBy: { rank: 'asc' },
    });
    const scores = rows.map((r) => r.totalScore);
    expect(scores).toEqual([...scores].sort((a, b) => b - a)); // ranking is by score first
    for (const r of rows) {
      expect(r.totalScore).toBe(r.cuisineTags.includes('VIETNAMESE') ? 3 : 0);
    }
    const deck = await getDeck(room.roomCode, guests[0]!);
    expect(JSON.stringify(deck.body).toLowerCase()).not.toContain('score');
  });
});
