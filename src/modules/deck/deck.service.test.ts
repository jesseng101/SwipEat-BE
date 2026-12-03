import { describe, expect, it } from 'vitest';

import type { MasterDeckDto, RoundPhase } from '../context/context.types.js';
import { buildSeedPlaces } from '../place/place.seed-data.js';

const SEED_PLACES = buildSeedPlaces();
import type { EngineCriteria } from './deck.engine.js';
import {
  generateDeck,
  submissionFingerprint,
  type DeckNotifier,
  type DeckStore,
  type DeckTx,
  type RoomState,
  type RoundParticipant,
  type RoundState,
} from './deck.service.js';

const OPEN: EngineCriteria = {
  radiusKm: 15,
  budget: 'NO_PREFERENCE',
  cuisines: ['NO_PREFERENCE'],
  dietary: [],
  allergies: [],
};
const NOW = new Date('2026-10-19T10:00:00Z');

function person(id: string, over: Partial<RoundParticipant> = {}): RoundParticipant {
  return {
    participantId: id,
    excluded: false,
    submitted: OPEN,
    criteriaVersion: 1,
    ...over,
  };
}

/** In-memory store with a real FIFO mutex, so concurrent calls behave like a row lock. */
class MemoryStore implements DeckStore {
  round: RoundState;
  room: RoomState;
  candidates = SEED_PLACES;
  failCandidates = false;
  catalogEmpty = false;
  /** Current room roles (never a snapshot of the round); default: 'h' is Host */
  hostId = 'h';
  lastArea: unknown = null;
  extraMembers = new Set<string>();
  private tail: Promise<unknown> = Promise.resolve();
  constructor(participants: RoundParticipant[], phase: RoundPhase = 'COLLECTING') {
    this.round = {
      roundNo: 1,
      phase,
      excludedPlaceIds: [],
      lastNoMatchFingerprint: null,
      inclusionLocked: false,
      participants,
      deck: null,
    };
    this.room = {
      status: 'ACTIVE',
      expiresAt: new Date('2099-01-01T00:00:00Z'),
      referencePoint: { latitude: 10.7721, longitude: 106.6602 },
    };
  }
  withRoomLock<T>(_code: string, fn: (tx: DeckTx) => Promise<T>): Promise<T> {
    const run = this.tail.then(() => fn(this.tx()));
    this.tail = run.catch(() => undefined);
    return run;
  }
  async loadCandidates(area: unknown) {
    this.lastArea = area;
    await Promise.resolve();
    if (this.failCandidates) throw new Error('db down');
    return this.candidates;
  }
  async catalogIsEmpty() {
    return this.catalogEmpty;
  }
  private tx(): DeckTx {
    return {
      room: async () => this.room,
      caller: async (id) => {
        const inRound = this.round.participants.some((p) => p.participantId === id);
        if (!inRound && !this.extraMembers.has(id)) return null;
        return { role: id === this.hostId ? ('HOST' as const) : ('GUEST' as const) };
      },
      round: async () => structuredClone(this.round),
      excludeParticipants: async (ids) => {
        for (const p of this.round.participants)
          if (ids.includes(p.participantId)) p.excluded = true;
      },
      lockInclusion: async () => {
        this.round.inclusionLocked = true;
      },
      setPhase: async (phase) => {
        this.round.phase = phase;
      },
      saveDeck: async (deck: MasterDeckDto) => {
        if (this.round.deck) throw new Error('UNIQUE(roundId)');
        this.round.deck = deck;
      },
      saveNoMatch: async (fp) => {
        this.round.lastNoMatchFingerprint = fp;
      },
    };
  }
}

function notifier() {
  const events: string[] = [];
  const failureCodes: Array<string | undefined> = [];
  const n: DeckNotifier = {
    generating: () => events.push('generating'),
    ready: (_d, ids) => events.push(`ready:${ids.length}`),
    noMatch: () => events.push('no-match'),
    failed: (_round, failureCode) => {
      events.push('failed');
      failureCodes.push(failureCode);
    },
  };
  return { n, events, failureCodes };
}

const four = () => [person('h'), person('a'), person('b'), person('c')];
const code = async (p: Promise<unknown>) =>
  p.then(
    () => 'OK',
    (e: { code?: string }) => e.code ?? 'ERR',
  );

describe('generateDeck (T08)', () => {
  it('creates a deck for everyone submitted and notifies only round participants', async () => {
    const store = new MemoryStore(four());
    const { n, events } = notifier();
    const res = await generateDeck({ store, notifier: n, now: () => NOW }, 'ABC123', 'h');
    expect(res.created).toBe(true);
    expect(res.deck!.size).toBeGreaterThan(0);
    expect(res.deck!.size).toBeLessThanOrEqual(20);
    expect(store.round.phase).toBe('VOTING');
    expect(events).toEqual(['generating', 'ready:4']);
  });

  it('E4-T23: deck generated -> phase VOTING atomically, exactly one phase reported', async () => {
    const store = new MemoryStore(four());
    const { n, events } = notifier();
    const res = await generateDeck({ store, notifier: n, now: () => NOW }, 'ABC123', 'h');
    expect(res.created).toBe(true);
    expect(store.round.phase).toBe('VOTING');
    expect(events).toContain('ready:4');
  });

  it('passes the smallest submitted radius as the search area', async () => {
    const store = new MemoryStore([
      person('h'),
      person('a', { submitted: { ...OPEN, radiusKm: 3 } }),
      person('b'),
    ]);
    const { n } = notifier();
    await generateDeck({ store, notifier: n, now: () => NOW }, 'X', 'h');
    expect(store.lastArea).toMatchObject({ radiusKm: 3 });
  });

  it('checks the room before the phase rows (410 beats 409 and the existing deck)', async () => {
    const generating = new MemoryStore(four(), 'GENERATING');
    generating.room.status = 'CLOSED';
    const { n } = notifier();
    expect(await code(generateDeck({ store: generating, notifier: n }, 'X', 'h'))).toBe(
      'ROOM_CLOSED',
    );
    const ready = new MemoryStore(four(), 'DECK_READY');
    ready.round.deck = { roundNo: 1 } as MasterDeckDto;
    ready.room.status = 'EXPIRED';
    expect(await code(generateDeck({ store: ready, notifier: n }, 'X', 'h'))).toBe('ROOM_EXPIRED');
  });

  it('reads the Host role from the room, so a transferred Host passes and the old one does not', async () => {
    const store = new MemoryStore(four());
    store.hostId = 'a';
    const { n } = notifier();
    expect(await code(generateDeck({ store, notifier: n }, 'X', 'h'))).toBe('NOT_HOST');
    expect(await code(generateDeck({ store, notifier: n, now: () => NOW }, 'X', 'a'))).toBe('OK');
  });

  it('gives a Host outside the round deck null, on create and on the existing deck', async () => {
    const store = new MemoryStore([person('a'), person('b'), person('c'), person('d')]);
    store.hostId = 'late';
    store.extraMembers.add('late');
    const { n } = notifier();
    const created = await generateDeck({ store, notifier: n, now: () => NOW }, 'X', 'late');
    expect(created).toMatchObject({ created: true, deck: null });
    const again = await generateDeck({ store, notifier: n, now: () => NOW }, 'X', 'late');
    expect(again).toMatchObject({ created: false, deck: null });
  });

  it('gives a Host excluded at Proceed deck null', async () => {
    const store = new MemoryStore([
      person('h', { submitted: null }),
      person('a'),
      person('b'),
      person('c'),
    ]);
    const { n } = notifier();
    const res = await generateDeck({ store, notifier: n, now: () => NOW }, 'X', 'h', {
      proceedWithSubmittedOnly: true,
    });
    expect(res).toMatchObject({ created: true, deck: null });
  });

  it('keeps deck null for an excluded Host on every later call', async () => {
    const store = new MemoryStore([
      person('h', { submitted: null }),
      person('a'),
      person('b'),
      person('c'),
    ]);
    const { n } = notifier();
    const deps = { store, notifier: n, now: () => NOW };
    const first = await generateDeck(deps, 'X', 'h', { proceedWithSubmittedOnly: true });
    const second = await generateDeck(deps, 'X', 'h', { proceedWithSubmittedOnly: true });
    expect(first).toMatchObject({ created: true, deck: null });
    expect(second).toMatchObject({ created: false, deck: null });
  });

  it('checks the identical-no-match fingerprint before the minimums', async () => {
    const store = new MemoryStore([person('h'), person('a')]);
    store.round.lastNoMatchFingerprint = submissionFingerprint(store.round.participants);
    const { n } = notifier();
    expect(await code(generateDeck({ store, notifier: n }, 'X', 'h'))).toBe('CRITERIA_UNCHANGED');
  });

  it('refuses a guest before anything else', async () => {
    const store = new MemoryStore(four());
    const { n } = notifier();
    expect(await code(generateDeck({ store, notifier: n }, 'ABC123', 'a'))).toBe('NOT_HOST');
  });

  it('requires confirmation, then excludes pending participants permanently', async () => {
    const store = new MemoryStore([...four(), person('d', { submitted: null })]);
    const { n } = notifier();
    expect(await code(generateDeck({ store, notifier: n }, 'ABC123', 'h'))).toBe(
      'CONFIRMATION_REQUIRED',
    );
    const res = await generateDeck({ store, notifier: n }, 'ABC123', 'h', {
      proceedWithSubmittedOnly: true,
    });
    expect(res.created).toBe(true);
    expect(store.round.participants.find((p) => p.participantId === 'd')?.excluded).toBe(true);
  });

  it('enforces the minimums', async () => {
    const few = new MemoryStore([person('h'), person('a')]);
    const { n } = notifier();
    expect(await code(generateDeck({ store: few, notifier: n }, 'X', 'h'))).toBe(
      'NOT_ENOUGH_PARTICIPANTS',
    );
    const unsubmitted = new MemoryStore([
      person('h'),
      person('a'),
      person('b', { submitted: null }),
    ]);
    expect(await code(generateDeck({ store: unsubmitted, notifier: n }, 'X', 'h'))).toBe(
      'NOT_ENOUGH_SUBMISSIONS',
    );
  });

  it('returns the existing deck with created=false when already DECK_READY', async () => {
    const store = new MemoryStore(four());
    const { n, events } = notifier();
    const first = await generateDeck({ store, notifier: n, now: () => NOW }, 'X', 'h');
    const again = await generateDeck({ store, notifier: n, now: () => NOW }, 'X', 'h');
    expect(again.created).toBe(false);
    expect(again.deck).toEqual(first.deck);
    expect(events).toEqual(['generating', 'ready:4']);
  });

  it('two concurrent generates produce exactly one deck (BR-21)', async () => {
    const store = new MemoryStore(four());
    const { n, events } = notifier();
    const results = await Promise.all([
      code(generateDeck({ store, notifier: n, now: () => NOW }, 'X', 'h')),
      code(generateDeck({ store, notifier: n, now: () => NOW }, 'X', 'h')),
    ]);
    expect(results).toContain('OK');
    for (const r of results) expect(['OK', 'GENERATION_IN_PROGRESS']).toContain(r);
    expect(events.filter((e) => e === 'generating')).toHaveLength(1);
    expect(events.filter((e) => e.startsWith('ready'))).toHaveLength(1);
  });

  it('no match saves no deck, blocks an identical retry, and allows it after an edit', async () => {
    const store = new MemoryStore(four());
    store.candidates = [];
    const { n, events } = notifier();
    expect(await code(generateDeck({ store, notifier: n }, 'X', 'h'))).toBe('NO_MATCHING_PLACES');
    expect(store.round.phase).toBe('NO_MATCH');
    expect(store.round.deck).toBeNull();
    expect(events).toEqual(['generating', 'no-match']);
    expect(await code(generateDeck({ store, notifier: n }, 'X', 'h'))).toBe('CRITERIA_UNCHANGED');

    // someone edits and resubmits: round reopens
    store.round.phase = 'COLLECTING';
    expect(await code(generateDeck({ store, notifier: n }, 'X', 'h'))).toBe('CRITERIA_UNCHANGED');
    store.round.participants[1]!.submitted = { ...OPEN, radiusKm: 1 };
    store.round.participants[1]!.criteriaVersion = 2;
    store.candidates = SEED_PLACES;
    expect(await code(generateDeck({ store, notifier: n, now: () => NOW }, 'X', 'h'))).toBe('OK');
  });

  it('an empty place catalog is CATALOG_UNAVAILABLE, not No Match, and the same input can retry', async () => {
    const store = new MemoryStore(four());
    store.candidates = [];
    store.catalogEmpty = true;
    const { n, events, failureCodes } = notifier();
    expect(await code(generateDeck({ store, notifier: n }, 'X', 'h'))).toBe('CATALOG_UNAVAILABLE');
    expect(store.round.phase).toBe('COLLECTING');
    expect(store.round.deck).toBeNull();
    expect(store.round.lastNoMatchFingerprint).toBeNull();
    expect(events).toEqual(['generating', 'failed']);
    expect(failureCodes).toEqual(['CATALOG_UNAVAILABLE']);

    // The data is loaded later: the very same criteria generate a deck (no CRITERIA_UNCHANGED).
    store.candidates = SEED_PLACES;
    store.catalogEmpty = false;
    expect(await code(generateDeck({ store, notifier: n, now: () => NOW }, 'X', 'h'))).toBe('OK');
  });

  it('no candidates inside the area with a filled catalog is still No Match', async () => {
    const store = new MemoryStore(four());
    store.candidates = [];
    store.catalogEmpty = false;
    const { n } = notifier();
    expect(await code(generateDeck({ store, notifier: n }, 'X', 'h'))).toBe('NO_MATCHING_PLACES');
  });

  it('an edit that is reverted before resubmitting is still an unchanged retry (BD-24)', async () => {
    const store = new MemoryStore(four());
    store.candidates = [];
    const { n } = notifier();
    expect(await code(generateDeck({ store, notifier: n }, 'X', 'h'))).toBe('NO_MATCHING_PLACES');

    // A edits to another value and back to the original: newer version, same content.
    store.round.phase = 'COLLECTING';
    store.round.participants[1]!.criteriaVersion = 3;
    expect(await code(generateDeck({ store, notifier: n }, 'X', 'h'))).toBe('CRITERIA_UNCHANGED');
  });

  it('the order in which multi-select values were ticked does not make the input "changed"', async () => {
    const store = new MemoryStore([
      person('h', { submitted: { ...OPEN, cuisines: ['VIETNAMESE', 'JAPANESE'] } }),
      person('a'),
      person('b'),
    ]);
    store.candidates = [];
    const { n } = notifier();
    expect(await code(generateDeck({ store, notifier: n }, 'X', 'h'))).toBe('NO_MATCHING_PLACES');
    store.round.phase = 'COLLECTING';
    store.round.participants[0]!.submitted = { ...OPEN, cuisines: ['JAPANESE', 'VIETNAMESE'] };
    store.round.participants[0]!.criteriaVersion = 2;
    expect(await code(generateDeck({ store, notifier: n }, 'X', 'h'))).toBe('CRITERIA_UNCHANGED');
  });

  it('locks the Included set on the first generate; no second Proceed after a no match (BR-08)', async () => {
    const store = new MemoryStore([...four(), person('d', { submitted: null })]);
    store.candidates = [];
    const { n } = notifier();
    const deps = { store, notifier: n, now: () => NOW };
    const proceed = { proceedWithSubmittedOnly: true };
    expect(await code(generateDeck(deps, 'X', 'h', proceed))).toBe('NO_MATCHING_PLACES');
    expect(store.round.inclusionLocked).toBe(true);

    // An Included Participant edits after the no match (record back to DRAFT, round reopened).
    store.round.phase = 'COLLECTING';
    store.round.participants[1] = person('a', { submitted: null, criteriaVersion: 2 });
    expect(await code(generateDeck(deps, 'X', 'h', proceed))).toBe('NOT_ENOUGH_SUBMISSIONS');
    expect(await code(generateDeck(deps, 'X', 'h'))).toBe('NOT_ENOUGH_SUBMISSIONS');
    expect(store.round.participants.filter((p) => p.excluded).map((p) => p.participantId)).toEqual([
      'd',
    ]);

    // Once they resubmit, the same Included set generates again.
    store.round.participants[1] = person('a', {
      submitted: { ...OPEN, radiusKm: 1 },
      criteriaVersion: 3,
    });
    store.candidates = SEED_PLACES;
    expect(await code(generateDeck(deps, 'X', 'h'))).toBe('OK');
  });

  it('uses a departed Included submission in the engine but sends it no deck (BR-37)', async () => {
    const vegan: EngineCriteria = { ...OPEN, dietary: ['VEGAN'] };
    const store = new MemoryStore([
      person('h'),
      person('a'),
      person('departed:r9', { submitted: vegan, departed: true }),
    ]);
    store.round.inclusionLocked = true;
    const { n, events } = notifier();
    const res = await generateDeck({ store, notifier: n, now: () => NOW }, 'X', 'h');
    expect(res.deck!.places.every((p) => p.dietarySupportTags.includes('VEGAN'))).toBe(true);
    expect(events).toEqual(['generating', 'ready:2']);
  });

  it('a technical failure rolls back to COLLECTING and keeps exclusions', async () => {
    const store = new MemoryStore([...four(), person('d', { submitted: null })]);
    store.failCandidates = true;
    const { n, events } = notifier();
    const err = await code(
      generateDeck({ store, notifier: n }, 'X', 'h', { proceedWithSubmittedOnly: true }),
    );
    expect(err).toBe('GENERATION_FAILED');
    expect(store.round.phase).toBe('COLLECTING');
    expect(store.round.deck).toBeNull();
    expect(store.round.participants.find((p) => p.participantId === 'd')?.excluded).toBe(true);
    expect(events).toEqual(['generating', 'failed']);
    store.failCandidates = false;
    expect(await code(generateDeck({ store, notifier: n, now: () => NOW }, 'X', 'h'))).toBe('OK');
  });

  it('room expiry mid generation gives 410 and no deck', async () => {
    const store = new MemoryStore(four());
    const { n } = notifier();
    const original = store.loadCandidates.bind(store);
    store.loadCandidates = async (area) => {
      store.room.expiresAt = new Date('2000-01-01T00:00:00Z');
      return original(area);
    };
    expect(await code(generateDeck({ store, notifier: n, now: () => NOW }, 'X', 'h'))).toBe(
      'ROOM_EXPIRED',
    );
    expect(store.round.deck).toBeNull();
    expect(store.round.phase).toBe('COLLECTING');
  });

  it('rejects a malformed body only after the state checks (409 first, 400 second)', async () => {
    const pending = new MemoryStore([...four(), person('d', { submitted: null })]);
    const { n } = notifier();
    const bad = { proceedWithSubmittedOnly: 'true' };
    expect(await code(generateDeck({ store: pending, notifier: n }, 'X', 'h', bad))).toBe(
      'CONFIRMATION_REQUIRED',
    );
    const ok = new MemoryStore(four());
    expect(await code(generateDeck({ store: ok, notifier: n }, 'X', 'h', bad))).toBe(
      'VALIDATION_ERROR',
    );
    expect(ok.round.phase).toBe('COLLECTING');
  });
});
