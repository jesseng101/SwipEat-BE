// E2-T19 (AB#79): evidence for the QA cases that need database access or a forced failure
// (TC_EP2_DB_01..10, 12, 111..117, 132, 135..137, 141). Real routes and real Postgres. Each
// test names the case it covers. Custom places live far from every seeded cluster, so they never
// change what the other test files see.

import { createServer } from 'node:http';

import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { prisma } from '../src/lib/prisma.js';
import { syncContextOnParticipantChange } from '../src/modules/context/context.service.js';
import { prismaDeckStore } from '../src/modules/deck/deck.store.prisma.js';
import { registerParticipantChangeHook } from '../src/modules/lobby/lobby.events.js';
import { initSocket, stopExpiryJob } from '../src/modules/lobby/lobby.gateway.js';
import { buildSeedPlaces } from '../src/modules/place/place.seed-data.js';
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

const REMOTE = { lat: 21.0285, lng: 105.8542 }; // Hanoi: 1,100 km from every seeded cluster
const qaPlaces: string[] = [];

// The membership hook only runs after the lobby broadcast, which needs a Socket.IO server, so the
// app is served the same way as src/server.ts does (without opening any client connection).
const server = createServer(app);

beforeAll(async () => {
  registerParticipantChangeHook(syncContextOnParticipantChange);
  initSocket(server);
  await ensureSeedPlaces();
});
afterEach(async () => {
  vi.restoreAllMocks();
  // Custom places are removed after every test so one test never ranks another's places.
  await prisma.place.deleteMany({ where: { id: { in: qaPlaces.splice(0) } } });
});
afterAll(async () => {
  stopExpiryJob();
  await prisma.place.deleteMany({ where: { id: { in: qaPlaces } } });
  await deleteRooms(created);
});

async function remotePlace(
  id: string,
  over: Partial<{
    cuisineTags: string[];
    priceLevel: 'BUDGET' | 'MODERATE' | 'PREMIUM' | null;
    rating: number | null;
    name: string;
  }> = {},
) {
  qaPlaces.push(id);
  return prisma.place.create({
    data: {
      id,
      name: over.name ?? `QA ${id}`,
      photoUrl: '/places/placeholder-qa.jpg',
      address: 'QA street, Hanoi',
      latitude: REMOTE.lat,
      longitude: REMOTE.lng,
      cuisineTags: over.cuisineTags ?? ['VIETNAMESE'],
      priceLevel: over.priceLevel ?? null,
      rating: over.rating === undefined ? 4.0 : over.rating,
      menuPreview: 'QA menu',
      dietarySupportTags: [],
      allergenAccommodationTags: [],
      metadataSource: 'TEAM_SEED',
    },
  });
}

async function moveRoom(roomId: string, point: { lat: number; lng: number }) {
  await prisma.room.update({
    where: { id: roomId },
    data: { refLat: point.lat, refLng: point.lng },
  });
}

const activeRound = (roomId: string) =>
  prisma.round.findFirstOrThrow({ where: { roomId }, orderBy: { roundNo: 'desc' } });

describe('DB constraints (TC_EP2_DB_01..07, 09)', () => {
  it('DB_01: one criteria row per round and participant; a duplicate insert is rejected', async () => {
    const { room, host, members } = await roomWith(3);
    await start(room.roomCode, host);
    const put = (m: Member) =>
      request(app).put(url(room.roomCode, '/context/criteria/me')).set(as(m)).send(OPEN);
    await Promise.all([
      submit(room.roomCode, host, OPEN),
      put(host),
      submit(room.roomCode, host, OPEN),
    ]);
    const round = await activeRound(room.id);
    expect(
      await prisma.criteriaRecord.count({ where: { roundId: round.id, participantId: host.id } }),
    ).toBe(1);
    await expect(
      prisma.criteriaRecord.create({
        data: {
          roundId: round.id,
          participantId: host.id,
          status: 'DRAFT',
          cuisines: [],
          dietary: [],
          allergies: [],
        },
      }),
    ).rejects.toMatchObject({ code: 'P2002' }); // unique violation
    expect(members).toHaveLength(3);
  });

  it('DB_02: parallel generate gives one deck; a second deck for the round violates UNIQUE(round_id)', async () => {
    const { room, host } = await readyRoom(3);
    const results = await Promise.all([1, 2, 3, 4].map(() => generate(room.roomCode, host)));
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    const round = await activeRound(room.id);
    expect(await prisma.masterDeck.count({ where: { roundId: round.id } })).toBe(1);
    await expect(
      prisma.masterDeck.create({ data: { roundId: round.id, effectiveRadiusKm: 3, size: 1 } }),
    ).rejects.toMatchObject({ code: 'P2002' });
  });

  it('DB_03: at most 20 items, rank 1..n without gaps, every snapshot field filled', async () => {
    const { room, host } = await readyRoom(3, { ...OPEN, radiusKm: 3 });
    expect((await generate(room.roomCode, host)).status).toBe(201);
    const round = await activeRound(room.id);
    const deck = await prisma.masterDeck.findUniqueOrThrow({
      where: { roundId: round.id },
      include: { places: { orderBy: { rank: 'asc' } } },
    });
    expect(deck.places).toHaveLength(20);
    expect(deck.places.map((p) => p.rank)).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
    for (const p of deck.places) {
      for (const field of [
        p.placeId,
        p.name,
        p.address,
        p.photoUrl,
        p.menuPreview,
        p.metadataSource,
      ]) {
        expect(field.length).toBeGreaterThan(0);
      }
      expect(p.cuisineTags.length).toBeGreaterThan(0);
      expect(p.distanceKm).toBeGreaterThanOrEqual(0);
    }
    await expect(
      prisma.deckPlace.create({
        data: { ...deck.places[0]!, id: undefined, rank: 1 } as never,
      }),
    ).rejects.toBeTruthy(); // (deck_id, rank) is unique
  });

  it('DB_04: the deck is a snapshot; editing the place afterwards changes nothing', async () => {
    await remotePlace('qa-db04-a', { name: 'Before', rating: 4.5 });
    const { room, host, guests } = await readyRoom(3);
    await moveRoom(room.id, REMOTE);
    expect((await generate(room.roomCode, host)).status).toBe(201);
    const before = await getDeck(room.roomCode, guests[0]!);
    const placeBefore = before.body.deck.places.find(
      (p: { placeId: string }) => p.placeId === 'qa-db04-a',
    );
    expect(placeBefore.name).toBe('Before');

    await prisma.place.update({ where: { id: 'qa-db04-a' }, data: { name: 'After', rating: 1.0 } });
    const after = await getDeck(room.roomCode, guests[0]!);
    expect(after.body.deck).toEqual(before.body.deck);
  });

  it('DB_05 and DB_06: Start, Cancel, Start keeps round history; Cancel removes the round criteria', async () => {
    const { room, host, members } = await roomWith(3);
    expect((await start(room.roomCode, host)).status).toBe(201);
    for (const m of members) await submit(room.roomCode, m, OPEN);
    const first = await activeRound(room.id);
    expect(await prisma.criteriaRecord.count({ where: { roundId: first.id } })).toBe(3);

    const cancel = await request(app).post(url(room.roomCode, '/context/cancel')).set(as(host));
    expect(cancel.status).toBeLessThan(300);
    expect(await prisma.criteriaRecord.count({ where: { roundId: first.id } })).toBe(0); // DB_06

    expect((await start(room.roomCode, host)).status).toBe(201);
    const rounds = await prisma.round.findMany({
      where: { roomId: room.id },
      orderBy: { roundNo: 'asc' },
      include: { participants: true },
    });
    expect(rounds.map((r) => [r.roundNo, r.phase])).toEqual([
      [1, 'CANCELLED'],
      [2, 'COLLECTING'],
    ]);
    expect(rounds.map((r) => r.participants.length)).toEqual([3, 3]); // DB_05: roster per round
  });

  it('DB_07: deleting the room removes its rounds, members, criteria and deck', async () => {
    const { room, host } = await readyRoom(3);
    await generate(room.roomCode, host);
    const round = await activeRound(room.id);
    await prisma.room.delete({ where: { id: room.id } });
    expect(await prisma.round.count({ where: { id: round.id } })).toBe(0);
    expect(await prisma.roundParticipant.count({ where: { roundId: round.id } })).toBe(0);
    expect(await prisma.criteriaRecord.count({ where: { roundId: round.id } })).toBe(0);
    expect(await prisma.masterDeck.count({ where: { roundId: round.id } })).toBe(0);
  });

  it('DB_09: total_score is stored per item (budget + at most 1 cuisine point per person) and never exposed', async () => {
    await remotePlace('qa-db09-a', { cuisineTags: ['KOREAN'], priceLevel: 'MODERATE' });
    await remotePlace('qa-db09-b', { cuisineTags: ['ITALIAN'], priceLevel: 'BUDGET' });
    const { room, host, members, guests } = await roomWith(3);
    await moveRoom(room.id, REMOTE);
    await start(room.roomCode, host);
    const base = { ...OPEN, radiusKm: 3 };
    await submit(room.roomCode, host, { ...base, budget: 'MODERATE', cuisines: ['KOREAN'] });
    await submit(room.roomCode, guests[0]!, { ...base, budget: 'MODERATE' });
    await submit(room.roomCode, guests[1]!, base);
    const res = await generate(room.roomCode, host);
    expect(res.status).toBe(201);

    const round = await activeRound(room.id);
    const items = await prisma.deckPlace.findMany({ where: { deck: { roundId: round.id } } });
    const score = (id: string) => items.find((i) => i.placeId === id)?.totalScore;
    expect(score('qa-db09-a')).toBe(3); // 2 budget points + 1 cuisine point
    expect(score('qa-db09-b')).toBe(0);

    const state = await request(app).get(url(room.roomCode, '/context/state')).set(as(members[0]!));
    for (const body of [res.body, (await getDeck(room.roomCode, host)).body, state.body]) {
      expect(JSON.stringify(body)).not.toMatch(/total_?score/i);
    }
  });
});

describe('seed scenarios (TC_EP2_DB_08)', () => {
  const HCMUT1 = { lat: 10.7733495, lng: 106.6596319 };
  const KTXB = (() => {
    const p = buildSeedPlaces().find((s) => s.placeId.startsWith('seed-ktxb-'))!;
    return { lat: p.latitude, lng: p.longitude };
  })();

  it('the seed has 164 places in five clusters (the sheet still says 160)', () => {
    const all = buildSeedPlaces();
    expect(all).toHaveLength(164);
    expect(new Set(all.map((p) => p.placeId.split('-')[1]))).toEqual(
      new Set(['hcmut1', 'hcmut2', 'ktxa', 'ktxb', 'nvh']),
    );
  });

  it('more than 20 eligible: HCMUT1, radius 3 km gives a deck of exactly 20', async () => {
    const { room, host } = await readyRoom(3, { ...OPEN, radiusKm: 3 });
    await moveRoom(room.id, HCMUT1);
    const res = await generate(room.roomCode, host);
    expect(res.status).toBe(201);
    expect(res.body.deck.places).toHaveLength(20);
  });

  it('1 to 19 eligible: HCMUT1, radius 3 km and HALAL gives the 4 documented places', async () => {
    const { room, host } = await readyRoom(3, { ...OPEN, radiusKm: 3, dietary: ['HALAL'] });
    await moveRoom(room.id, HCMUT1);
    const res = await generate(room.roomCode, host);
    expect(res.status).toBe(201);
    expect(res.body.deck.places.map((p: { placeId: string }) => p.placeId).sort()).toEqual([
      'seed-hcmut1-007',
      'seed-hcmut1-019',
      'seed-hcmut1-031',
      'seed-hcmut1-043',
    ]);
  });

  it('0 eligible: KTX Khu B, radius 1 km, VEGAN and CRUSTACEAN_SHELLFISH gives no match', async () => {
    const { room, host } = await readyRoom(3, {
      ...OPEN,
      radiusKm: 1,
      dietary: ['VEGAN'],
      allergies: ['CRUSTACEAN_SHELLFISH'],
    });
    await moveRoom(room.id, KTXB);
    const res = await generate(room.roomCode, host);
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('NO_MATCHING_PLACES');
  });
});

describe('engine hooks (TC_EP2_136, 137)', () => {
  it('136: a participant earns at most 1 cuisine point; ties fall to placeId', async () => {
    await remotePlace('qa-136-z', { cuisineTags: ['KOREAN', 'JAPANESE'], rating: 4.0 });
    await remotePlace('qa-136-a', { cuisineTags: ['KOREAN'], rating: 4.0 });
    const { room, host, guests } = await roomWith(3);
    await moveRoom(room.id, REMOTE);
    await start(room.roomCode, host);
    const base = { ...OPEN, radiusKm: 3 };
    await submit(room.roomCode, host, { ...base, cuisines: ['KOREAN', 'JAPANESE'] });
    await submit(room.roomCode, guests[0]!, base);
    await submit(room.roomCode, guests[1]!, base);
    const res = await generate(room.roomCode, host);
    expect(res.status).toBe(201);

    const round = await activeRound(room.id);
    const items = await prisma.deckPlace.findMany({ where: { deck: { roundId: round.id } } });
    expect(items.map((i) => [i.placeId, i.totalScore]).sort()).toEqual([
      ['qa-136-a', 1],
      ['qa-136-z', 1], // not 2
    ]);
    // Same score, rating and distance: placeId decides, so the 1-cuisine place is first.
    expect(res.body.deck.places.map((p: { placeId: string }) => p.placeId)).toEqual([
      'qa-136-a',
      'qa-136-z',
    ]);
  });

  it('137: places in rounds.excluded_place_ids never appear; the others rank as usual', async () => {
    await remotePlace('qa-137-a', { rating: 4.8 });
    await remotePlace('qa-137-b', { rating: 4.0 });
    const { room, host } = await readyRoom(3, { ...OPEN, radiusKm: 3 });
    await moveRoom(room.id, REMOTE);
    const round = await activeRound(room.id);
    await prisma.round.update({
      where: { id: round.id },
      data: { excludedPlaceIds: ['qa-137-a'] },
    });
    const res = await generate(room.roomCode, host);
    expect(res.status).toBe(201);
    expect(res.body.deck.places.map((p: { placeId: string }) => p.placeId)).toEqual(['qa-137-b']);
  });
});

describe('expired and closed rooms (TC_EP2_12, 112, 115, 135)', () => {
  it('12: Start on an expired or closed room gives 410 and creates no round', async () => {
    for (const [data, code] of [
      [{ expiresAt: new Date(Date.now() - 1000) }, 'ROOM_EXPIRED'],
      [{ status: 'CLOSED' as const }, 'ROOM_CLOSED'],
    ] as const) {
      const { room, host } = await roomWith(3);
      await prisma.room.update({ where: { id: room.id }, data });
      const res = await start(room.roomCode, host);
      expect(res.status).toBe(410);
      expect(res.body.error.code).toBe(code);
      expect(await prisma.round.count({ where: { roomId: room.id } })).toBe(0);
    }
  });

  it('112: submitting after the room expired gives 410 and saves nothing', async () => {
    const { room, host, guests } = await roomWith(3);
    await start(room.roomCode, host);
    await prisma.room.update({
      where: { id: room.id },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    const res = await submit(room.roomCode, guests[0]!, OPEN);
    expect(res.status).toBe(410);
    expect(res.body.error.code).toBe('ROOM_EXPIRED');
    const round = await activeRound(room.id);
    expect(
      await prisma.criteriaRecord.count({ where: { roundId: round.id, status: 'SUBMITTED' } }),
    ).toBe(0);
  });

  it('115: every Epic 2 endpoint answers 410 ROOM_EXPIRED, for the Host and for a Guest', async () => {
    const { room, host, guests } = await readyRoom(3);
    await generate(room.roomCode, host);
    await prisma.room.update({ where: { id: room.id }, data: { status: 'EXPIRED' } });
    const calls = (m: Member) => [
      request(app).post(url(room.roomCode, '/context/start')).set(as(m)),
      request(app).post(url(room.roomCode, '/context/cancel')).set(as(m)),
      request(app).get(url(room.roomCode, '/context/criteria/me')).set(as(m)),
      request(app).put(url(room.roomCode, '/context/criteria/me')).set(as(m)).send(OPEN),
      request(app).post(url(room.roomCode, '/context/criteria/me/submit')).set(as(m)).send(OPEN),
      request(app).get(url(room.roomCode, '/context/status')).set(as(m)),
      request(app).get(url(room.roomCode, '/context/state')).set(as(m)),
      request(app).post(url(room.roomCode, '/deck/generate')).set(as(m)).send({}),
      request(app).get(url(room.roomCode, '/deck')).set(as(m)),
    ];
    for (const res of await Promise.all([...calls(host), ...calls(guests[0]!)])) {
      expect(res.status).toBe(410);
      expect(res.body.error.code).toBe('ROOM_EXPIRED');
    }
  });

  it('135: a participant in the grace period gets 410 when the room expires; grace does not extend the room', async () => {
    const { room, guests } = await readyRoom(3);
    const minh = guests[1]!;
    await prisma.participant.update({
      where: { id: minh.id },
      data: { connectionStatus: 'GRACE_PERIOD', disconnectedAt: new Date() },
    });
    await prisma.room.update({
      where: { id: room.id },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    const res = await request(app).get(url(room.roomCode, '/context/state')).set(as(minh));
    expect(res.status).toBe(410);
    expect(res.body.error.code).toBe('ROOM_EXPIRED');
  });
});

describe('generation failure and retry (TC_EP2_111, 132, 141)', () => {
  /** Room R4: Minh never submits; the Host proceeds and the first attempt fails technically. */
  async function failedProceed() {
    const { room, host, guests } = await roomWith(4);
    await start(room.roomCode, host);
    const [bao, an, minh] = guests as [Member, Member, Member];
    for (const m of [host, bao, an]) await submit(room.roomCode, m, { ...OPEN, radiusKm: 3 });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(prismaDeckStore, 'loadCandidates').mockRejectedValueOnce(new Error('forced failure'));
    const failed = await generate(room.roomCode, host, { proceedWithSubmittedOnly: true });
    return { room, host, bao, an, minh, failed };
  }

  it('111: 503, no partial deck, round back to COLLECTING, Included set and criteria kept', async () => {
    const { room, minh, failed } = await failedProceed();
    expect(failed.status).toBe(503);
    expect(failed.body.error.code).toBe('GENERATION_FAILED');
    const round = await activeRound(room.id);
    expect(round.phase).toBe('COLLECTING');
    expect(await prisma.masterDeck.count({ where: { roundId: round.id } })).toBe(0);
    const members = await prisma.roundParticipant.findMany({ where: { roundId: round.id } });
    expect(members.filter((m) => !m.excluded)).toHaveLength(3);
    expect(members.find((m) => m.participantId === minh.id)?.excluded).toBe(true);
    expect(
      await prisma.criteriaRecord.count({ where: { roundId: round.id, status: 'SUBMITTED' } }),
    ).toBe(3);
  });

  it('132: retry right away with the same input is allowed (the failure left no fingerprint)', async () => {
    const { room, host, minh } = await failedProceed();
    const retry = await generate(room.roomCode, host);
    expect(retry.status).toBe(201);
    const gone = await getDeck(room.roomCode, minh);
    expect(gone.status).toBe(403); // Minh stays excluded
  });

  it('141: an Included participant edits and resubmits before the retry; the deck uses the new values', async () => {
    const { room, host, bao } = await failedProceed();
    expect((await submit(room.roomCode, bao, { ...OPEN, radiusKm: 1 })).status).toBe(200);
    const retry = await generate(room.roomCode, host);
    expect(retry.status).toBe(201);
    expect(retry.body.deck.effectiveRadiusKm).toBe(1); // Bao's new, smaller radius
  });

  it('141: a draft without resubmitting blocks the retry with 409 NOT_ENOUGH_SUBMISSIONS', async () => {
    const { room, host, bao } = await failedProceed();
    const draft = await request(app)
      .put(url(room.roomCode, '/context/criteria/me'))
      .set(as(bao))
      .send({ ...OPEN, radiusKm: 1 });
    expect(draft.status).toBe(200);
    const retry = await generate(room.roomCode, host);
    expect(retry.status).toBe(409);
    expect(retry.body.error.code).toBe('NOT_ENOUGH_SUBMISSIONS');
  });
});

describe('departed participant criteria (TC_EP2_DB_10)', () => {
  const leave = (code: string, m: Member) =>
    request(app).delete(url(code, '/participants/me')).set(as(m));
  const countFor = (roundId: string) => prisma.criteriaRecord.count({ where: { roundId } });

  it('before the lock the record of a Submitted participant who leaves is removed', async () => {
    const { room, guests } = await readyRoom(4);
    const round = await activeRound(room.id);
    expect(await countFor(round.id)).toBe(4);
    expect((await leave(room.roomCode, guests[2]!)).status).toBe(204);
    // The membership hook runs after the response, so wait for it.
    await vi.waitFor(async () => expect(await countFor(round.id)).toBe(3));
  });

  it('after the lock a Submitted Included participant who leaves keeps the record with participant_id NULL', async () => {
    const { room, host, guests } = await readyRoom(4);
    expect((await generate(room.roomCode, host)).status).toBe(201);
    const round = await activeRound(room.id);
    expect((await leave(room.roomCode, guests[2]!)).status).toBe(204);
    const orphans = () =>
      prisma.criteriaRecord.findMany({ where: { roundId: round.id, participantId: null } });
    await vi.waitFor(async () => expect(await orphans()).toHaveLength(1));
    expect((await orphans())[0]!.status).toBe('SUBMITTED');
    expect(await countFor(round.id)).toBe(4); // still counted
  });

  it('after the lock a DRAFT Included participant who leaves has the record removed', async () => {
    const { room, host, guests } = await readyRoom(4, IMPOSSIBLE);
    expect((await generate(room.roomCode, host)).status).toBe(422); // locks the Included set
    const round = await activeRound(room.id);
    const draft = await request(app)
      .put(url(room.roomCode, '/context/criteria/me'))
      .set(as(guests[2]!))
      .send({ ...OPEN, radiusKm: 3 });
    expect(draft.status).toBe(200);
    const before = await countFor(round.id);
    expect((await leave(room.roomCode, guests[2]!)).status).toBe(204);
    await vi.waitFor(async () => expect(await countFor(round.id)).toBe(before - 1));
    expect(
      await prisma.criteriaRecord.count({ where: { roundId: round.id, participantId: null } }),
    ).toBe(0);
  });
});
