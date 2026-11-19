import { describe, expect, it } from 'vitest';

import {
  assertRoomAvailable,
  buildContextState,
  buildContextStatus,
  departedSubmissions,
  type StateParticipant,
  type StateRound,
} from './context.state.js';

const t = (n: number) => new Date(2026, 9, 19, 10, n);
function p(id: string, over: Partial<StateParticipant> = {}): StateParticipant {
  return {
    participantId: id,
    nickname: id,
    role: 'GUEST',
    joinedAt: t(Number(id.replace(/\D/g, '') || 0)),
    connectionStatus: 'CONNECTED',
    inRound: true,
    waitingReason: null,
    criteriaStatus: 'SUBMITTED',
    ...over,
  };
}
const round: StateRound = {
  roundId: 'round-uuid-1',
  roundNo: 2,
  phase: 'COLLECTING',
  startedAt: '2026-10-19T10:00:00Z',
  previousRoundId: null,
  roomStateVersion: 1,
  noMatchUnchanged: false,
  inclusionLocked: false,
  departedSubmitted: 0,
};
const host = p('h9', { role: 'HOST' });

describe('buildContextStatus', () => {
  it('orders Host first then joinedAt and hides late joiners', () => {
    const s = buildContextStatus(round, [p('g2'), p('g1'), host, p('late', { inRound: false })]);
    expect(s.participants.map((x) => x.participantId)).toEqual(['h9', 'g1', 'g2']);
    expect(s.totalCount).toBe(3);
  });

  it('blocks below 3 participants and below 3 submissions', () => {
    expect(buildContextStatus(round, [host, p('g1')]).blockingReason).toBe('TOO_FEW_PARTICIPANTS');
    const s = buildContextStatus(round, [host, p('g1'), p('g2', { criteriaStatus: 'DRAFT' })]);
    expect(s.blockingReason).toBe('NOT_ENOUGH_SUBMISSIONS');
    expect(s.canGenerate).toBe(false);
  });

  it('asks for confirmation when someone is pending but 3 submitted', () => {
    const s = buildContextStatus(round, [
      host,
      p('g1'),
      p('g2'),
      p('g3', { criteriaStatus: 'NOT_STARTED' }),
    ]);
    expect(s).toMatchObject({ canGenerate: true, requiresConfirmation: true, pendingCount: 1 });
  });

  it('counts submissions of Included Participants who left after the lock (BR-37)', () => {
    const locked = { ...round, inclusionLocked: true, departedSubmitted: 1 };
    const s = buildContextStatus(locked, [host, p('g1')]);
    expect(s.participants.map((x) => x.participantId)).toEqual(['h9', 'g1']);
    expect(s).toMatchObject({ totalCount: 3, submittedCount: 3, canGenerate: true });
  });

  it('keeps departed submissions only after the lock and only when SUBMITTED', () => {
    const records = [
      { id: 'r1', participantId: null, status: 'SUBMITTED' },
      { id: 'r2', participantId: null, status: 'DRAFT' },
      { id: 'r3', participantId: 'g1', status: 'SUBMITTED' },
    ];
    expect(departedSubmissions(records, false)).toEqual([]);
    expect(departedSubmissions(records, true).map((r) => r.id)).toEqual(['r1']);
  });

  it('offers no second Proceed once the Included set is locked (BR-08)', () => {
    const locked = { ...round, inclusionLocked: true };
    const pending = [host, p('g1'), p('g2'), p('g3', { criteriaStatus: 'DRAFT' })];
    expect(buildContextStatus(locked, pending)).toMatchObject({
      canGenerate: false,
      requiresConfirmation: false,
      pendingCount: 1,
      blockingReason: 'NOT_ENOUGH_SUBMISSIONS',
    });
    const allBack = [host, p('g1'), p('g2'), p('g3')];
    expect(buildContextStatus(locked, allBack)).toMatchObject({
      canGenerate: true,
      requiresConfirmation: false,
      blockingReason: null,
    });
  });

  it('enables generation without confirmation when all submitted', () => {
    const s = buildContextStatus(round, [host, p('g1'), p('g2')]);
    expect(s).toMatchObject({
      canGenerate: true,
      requiresConfirmation: false,
      totalCount: 3,
      submittedCount: 3,
      pendingCount: 0,
      blockingReason: null,
    });
  });

  it('reports NO_MATCH_UNCHANGED and cannot generate outside COLLECTING', () => {
    const all = [host, p('g1'), p('g2')];
    expect(buildContextStatus({ ...round, noMatchUnchanged: true }, all).blockingReason).toBe(
      'NO_MATCH_UNCHANGED',
    );
    expect(buildContextStatus({ ...round, phase: 'GENERATING' }, all).canGenerate).toBe(false);
  });
});

describe('buildContextState', () => {
  const deck = { roundNo: 2 } as never;
  const mine = { status: 'DRAFT', radiusKm: 5 } as never;
  it('returns the Lobby view with no round', () => {
    const s = buildContextState({
      round: null,
      me: host,
      participants: [host],
      myCriteria: null,
      deck: null,
    });
    expect(s).toMatchObject({ round: null, status: null, deck: null });
    expect(s.me.participation).toBeNull();
  });
  it('reports participation: ROSTER / INCLUDED / EXCLUDED / WAITING (contract 3.4)', () => {
    const me = (who: StateParticipant, r: StateRound) =>
      buildContextState({ round: r, me: who, participants: [who], myCriteria: null, deck: null }).me
        .participation;
    const locked = { ...round, inclusionLocked: true };
    expect(me(host, round)).toBe('ROSTER');
    expect(me(host, locked)).toBe('INCLUDED');
    const excluded = p('x', { inRound: false, waitingReason: 'NOT_SUBMITTED_WHEN_PROCEEDED' });
    expect(me(excluded, locked)).toBe('EXCLUDED');
    expect(me(p('late', { inRound: false }), locked)).toBe('WAITING');
  });
  it('gives a late joiner a waiting reason and no private data', () => {
    const late = p('late', { inRound: false });
    const s = buildContextState({
      round: { ...round, phase: 'DECK_READY' },
      me: late,
      participants: [host, late],
      myCriteria: mine,
      deck,
    });
    expect(s.me).toMatchObject({ inRound: false, waitingReason: 'JOINED_DURING_ROUND' });
    expect(s.myCriteria).toBeNull();
    expect(s.deck).toBeNull();
  });
  it('gives an in-round member their criteria and the deck only at DECK_READY', () => {
    const base = { me: host, participants: [host], myCriteria: mine, deck };
    expect(buildContextState({ ...base, round }).deck).toBeNull();
    expect(buildContextState({ ...base, round: { ...round, phase: 'DECK_READY' } }).deck).toBe(
      deck,
    );
    expect(buildContextState({ ...base, round }).myCriteria).toBe(mine);
  });
});

describe('assertRoomAvailable', () => {
  const future = new Date('2030-01-01');
  it('checks closed, then expired by status or time', () => {
    expect(() => assertRoomAvailable({ status: 'CLOSED', expiresAt: future }, t(0))).toThrow(
      /closed/,
    );
    expect(() => assertRoomAvailable({ status: 'EXPIRED', expiresAt: future }, t(0))).toThrow(
      /expired/,
    );
    expect(() => assertRoomAvailable({ status: 'ACTIVE', expiresAt: t(-1) }, t(0))).toThrow(
      /expired/,
    );
    expect(() => assertRoomAvailable({ status: 'ACTIVE', expiresAt: future }, t(0))).not.toThrow();
  });
});
