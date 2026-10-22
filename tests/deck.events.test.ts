// T08 reviewer check (contract 8.1): the deck goes only to `participant:<id>` of current-round
// participants, never to the room, and no event carries another participant's criteria.
// `getIo()` is replaced by a recorder; everything else (routes, Prisma, transactions) is real.

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { prisma } from '../src/lib/prisma.js';
import { prismaDeckStore } from '../src/modules/deck/deck.store.prisma.js';
import { ensureSeedPlaces } from '../src/modules/place/place.seed.js';
import { deleteRooms } from './helpers/db.js';
import {
  IMPOSSIBLE,
  OPEN,
  created,
  generate,
  readyRoom,
  roomWith,
  start,
  submit,
} from './helpers/epic2.js';

interface Emission {
  target: string;
  event: string;
  payload: unknown;
}

const recorder = vi.hoisted(() => ({ list: [] as Emission[] }));

vi.mock('../src/modules/lobby/lobby.gateway.js', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    getIo: () => ({
      to: (target: string) => ({
        emit: (event: string, payload: unknown) => {
          recorder.list.push({ target, event, payload });
          return true;
        },
      }),
    }),
  };
});

beforeAll(async () => {
  await ensureSeedPlaces();
});
beforeEach(() => {
  recorder.list.length = 0;
  vi.restoreAllMocks();
});
afterAll(async () => {
  await deleteRooms(created);
});

/** Emissions are asynchronous (they run after the response); wait until `event` shows up. */
async function emissions(event: string, count = 1): Promise<Emission[]> {
  await vi.waitFor(() => {
    expect(recorder.list.filter((e) => e.event === event).length).toBeGreaterThanOrEqual(count);
  });
  return recorder.list.filter((e) => e.event === event);
}

const names = () => recorder.list.map((e) => `${e.event}`);

describe('generate socket events (contract 8.1)', () => {
  it('happy path: generating, then deck:ready per participant, then DECK_READY status', async () => {
    const { room, host, guests } = await readyRoom(3);
    recorder.list.length = 0; // ignore events caused by the setup calls
    const res = await generate(room.roomCode, host);
    expect(res.status).toBe(201);

    const ready = await emissions('deck:ready', 3);
    await emissions('context:status-changed');

    // Strict order, as the service calls them (no overtaking).
    expect(names()).toEqual([
      'deck:generating',
      'deck:ready',
      'deck:ready',
      'deck:ready',
      'context:status-changed',
    ]);

    // The deck goes to each current-round participant's own channel, never to the room.
    const targets = ready.map((e) => e.target).sort();
    expect(targets).toEqual([host, ...guests].map((m) => `participant:${m.id}`).sort());
    expect(ready.every((e) => !e.target.startsWith('room:'))).toBe(true);
    for (const e of ready) {
      expect((e.payload as { deck: unknown }).deck).toEqual(res.body.deck);
    }

    const generating = recorder.list.find((e) => e.event === 'deck:generating')!;
    expect(generating.target).toBe(`room:${room.id}`);
    expect(generating.payload).toEqual({ roundNo: 1 });

    const status = recorder.list.find((e) => e.event === 'context:status-changed')!;
    expect(status.target).toBe(`room:${room.id}`);
    const body = status.payload as {
      status: { round: { phase: string } };
      lastEvent: { type: string };
    };
    expect(body.lastEvent.type).toBe('DECK_READY');
    expect(body.status.round.phase).toBe('DECK_READY'); // never the stale GENERATING
    expect(JSON.stringify(status.payload)).not.toContain('allergies');
  });

  it('an excluded participant does not receive the deck; PENDING_EXCLUDED comes first', async () => {
    const { room, host, guests } = await roomWith(4);
    await start(room.roomCode, host);
    for (const m of [host, guests[0]!, guests[1]!]) await submit(room.roomCode, m, OPEN);
    recorder.list.length = 0;

    const res = await generate(room.roomCode, host, { proceedWithSubmittedOnly: true });
    expect(res.status).toBe(201);
    const ready = await emissions('deck:ready', 3);
    await emissions('context:status-changed', 2);

    const pending = guests[2]!;
    expect(ready.map((e) => e.target)).not.toContain(`participant:${pending.id}`);
    expect(ready).toHaveLength(3);

    const types = recorder.list
      .filter((e) => e.event === 'context:status-changed')
      .map((e) => (e.payload as { lastEvent: { type: string } }).lastEvent.type);
    expect(types).toEqual(['PENDING_EXCLUDED', 'DECK_READY']);
    // The first status already shows the pending participant gone, and the order held.
    expect(names().indexOf('deck:ready')).toBeGreaterThan(
      names().indexOf('context:status-changed'),
    );
  });

  it('no match: deck:no-match with the NO_MATCH status and no deck event', async () => {
    const { room, host } = await readyRoom(3, IMPOSSIBLE);
    recorder.list.length = 0;
    const res = await generate(room.roomCode, host);
    expect(res.status).toBe(422);

    const [noMatch] = await emissions('deck:no-match');
    expect(noMatch!.target).toBe(`room:${room.id}`);
    expect((noMatch!.payload as { status: { round: { phase: string } } }).status.round.phase).toBe(
      'NO_MATCH',
    );
    expect(names()).toEqual(['deck:generating', 'deck:no-match']);
  });

  it('failure: deck:failed with GENERATION_FAILED to the room, no deck event', async () => {
    const { room, host } = await readyRoom(3);
    recorder.list.length = 0;
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(prismaDeckStore, 'loadCandidates').mockRejectedValueOnce(new Error('db down'));
    const res = await generate(room.roomCode, host);
    expect(res.status).toBe(503);

    const [failed] = await emissions('deck:failed');
    expect(failed!.target).toBe(`room:${room.id}`);
    expect(failed!.payload).toMatchObject({
      roundNo: 1,
      error: { code: 'GENERATION_FAILED' },
    });
    expect(names()).toEqual(['deck:generating', 'deck:failed']);
    const round = await prisma.round.findFirstOrThrow({ where: { roomId: room.id } });
    expect(round.phase).toBe('COLLECTING');
  });

  it('a repeated generate (200) emits nothing', async () => {
    const { room, host } = await readyRoom(3);
    await generate(room.roomCode, host);
    await emissions('deck:ready', 3);
    await emissions('context:status-changed', 2); // setup submit/ready status plus DECK_READY
    await new Promise((resolve) => setTimeout(resolve, 100));
    recorder.list.length = 0;
    const again = await generate(room.roomCode, host);
    expect(again.status).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(recorder.list.map((e) => e.event)).toEqual([]);
  });
});
