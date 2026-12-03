// E4-T02: Epic 4 schema guarantees, checked against real Postgres (migration
// 20261117090000_epic4_round_results). One result per round, a consistent winner/method,
// one open rematch request per round and the monotonic room state version.

import type { Prisma } from '@prisma/client';
import { afterAll, describe, expect, it } from 'vitest';

import { prisma } from '../src/lib/prisma.js';
import { cleanupEpic3Rooms, createTrackedLockedDeck } from './helpers/epic3.js';
import type { LockedDeckFixture } from './helpers/epic3.js';

afterAll(async () => {
  await cleanupEpic3Rooms();
});

function resultData(
  f: LockedDeckFixture,
  overrides: Partial<Prisma.RoundResultUncheckedCreateInput> = {},
) {
  return {
    roundId: f.round.id,
    deckId: f.deck.id,
    trigger: 'ALL_SUBMITTED' as const,
    method: 'DIRECT_SCORE' as const,
    cutoffAt: new Date(),
    includedVoterCount: 3,
    acceptedVoterCount: 3,
    countedBallotIds: [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()],
    scores: { [f.deck.places[0]!.placeId]: 4 },
    winnerPlaceId: f.deck.places[0]!.placeId,
    ...overrides,
  } satisfies Prisma.RoundResultUncheckedCreateInput;
}

const rejectsWith = async (promise: Promise<unknown>, pattern: RegExp) => {
  await expect(promise).rejects.toThrow(pattern);
};

describe('RoundPhase', () => {
  it('stores all 10 phases, including the terminal ones', async () => {
    const f = await createTrackedLockedDeck({ cardCount: 12 });
    const phases = [
      'COLLECTING',
      'GENERATING',
      'NO_MATCH',
      'DECK_READY',
      'VOTING',
      'FINALIZING',
      'TIE_ROULETTE',
      'RESOLVED',
      'NO_POSITIVE',
      'CANCELLED',
    ] as const;
    for (const phase of phases) {
      const updated = await prisma.round.update({ where: { id: f.round.id }, data: { phase } });
      expect(updated.phase).toBe(phase);
    }
  });
});

describe('RoundResult', () => {
  it('stores one result per round and a second one is refused (P2002)', async () => {
    const f = await createTrackedLockedDeck({ cardCount: 12 });
    const first = await prisma.roundResult.create({ data: resultData(f) });
    expect(first.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(first.tiedTopPlaceIds).toEqual([]);
    await expect(prisma.roundResult.create({ data: resultData(f) })).rejects.toMatchObject({
      code: 'P2002',
    });
  });

  it('refuses a winner that is not a place of that deck (P2003)', async () => {
    const f = await createTrackedLockedDeck({ cardCount: 12 });
    await expect(
      prisma.roundResult.create({ data: resultData(f, { winnerPlaceId: 'not-in-this-deck' }) }),
    ).rejects.toMatchObject({ code: 'P2003' });
  });

  it('a winner exists exactly when a method picked one', async () => {
    const f = await createTrackedLockedDeck({ cardCount: 12 });
    await rejectsWith(
      prisma.roundResult.create({ data: resultData(f, { method: 'NONE' }) }),
      /winner_matches_method|check constraint/i,
    );
    await rejectsWith(
      prisma.roundResult.create({ data: resultData(f, { winnerPlaceId: null }) }),
      /winner_matches_method|check constraint/i,
    );
    const none = await prisma.roundResult.create({
      data: resultData(f, { method: 'NONE', winnerPlaceId: null, scores: {} }),
    });
    expect(none.winnerPlaceId).toBeNull();
  });

  it('a roulette result needs its tied set and a draw index inside it', async () => {
    const f = await createTrackedLockedDeck({ cardCount: 12 });
    const [a, b] = [f.deck.places[0]!.placeId, f.deck.places[1]!.placeId];
    const roulette = { method: 'ROULETTE' as const, tiedTopPlaceIds: [a, b], winnerPlaceId: b };
    await rejectsWith(
      prisma.roundResult.create({ data: resultData(f, roulette) }),
      /roulette_draw|check constraint/i,
    );
    await rejectsWith(
      prisma.roundResult.create({ data: resultData(f, { ...roulette, drawIndex: 2 }) }),
      /roulette_draw|check constraint/i,
    );
    await rejectsWith(
      prisma.roundResult.create({
        data: resultData(f, { ...roulette, tiedTopPlaceIds: [a], drawIndex: 0 }),
      }),
      /roulette_draw|check constraint/i,
    );
    const ok = await prisma.roundResult.create({
      data: resultData(f, { ...roulette, drawIndex: 1 }),
    });
    expect(ok.drawIndex).toBe(1);
  });

  it('counted ballot ids match the accepted count and never exceed the included count', async () => {
    const f = await createTrackedLockedDeck({ cardCount: 12 });
    await rejectsWith(
      prisma.roundResult.create({ data: resultData(f, { acceptedVoterCount: 2 }) }),
      /counts_check|check constraint/i,
    );
    await rejectsWith(
      prisma.roundResult.create({ data: resultData(f, { includedVoterCount: 2 }) }),
      /counts_check|check constraint/i,
    );
  });

  it('is removed with its round', async () => {
    const f = await createTrackedLockedDeck({ cardCount: 12 });
    await prisma.roundResult.create({ data: resultData(f) });
    await prisma.round.delete({ where: { id: f.round.id } });
    expect(await prisma.roundResult.count({ where: { roundId: f.round.id } })).toBe(0);
  });
});

describe('RematchRequest', () => {
  it('allows one open request per round, and a new one after a decision', async () => {
    const f = await createTrackedLockedDeck({ cardCount: 12, participantCount: 3 });
    const request = (by: string) =>
      prisma.rematchRequest.create({ data: { roundId: f.round.id, requestedByParticipantId: by } });

    const first = await request(f.guests[0]!.id);
    expect(first.status).toBe('PENDING');
    await expect(request(f.guests[1]!.id)).rejects.toMatchObject({ code: 'P2002' });

    await prisma.rematchRequest.update({
      where: { id: first.id },
      data: { status: 'DECLINED', decidedAt: new Date(), decidedByParticipantId: f.host.id },
    });
    const second = await request(f.guests[1]!.id);
    expect(second.status).toBe('PENDING');
    expect(await prisma.rematchRequest.count({ where: { roundId: f.round.id } })).toBe(2);
  });

  it('keeps the request when the requester leaves (the participant link is cleared)', async () => {
    const f = await createTrackedLockedDeck({ cardCount: 12, participantCount: 3 });
    const created = await prisma.rematchRequest.create({
      data: { roundId: f.round.id, requestedByParticipantId: f.guests[0]!.id },
    });
    await prisma.participant.delete({ where: { id: f.guests[0]!.id } });
    const after = await prisma.rematchRequest.findUniqueOrThrow({ where: { id: created.id } });
    expect(after).toMatchObject({ status: 'PENDING', requestedByParticipantId: null });
  });
});

describe('Round chain and room state version', () => {
  it('links a rematch round to the finished one; deleting the old one only clears the link', async () => {
    const a = await createTrackedLockedDeck({ cardCount: 12 });
    const next = await prisma.round.create({
      data: { roomId: a.room.id, roundNo: 2, previousRoundId: a.round.id },
    });
    expect(next.previousRoundId).toBe(a.round.id);
    await prisma.round.delete({ where: { id: a.round.id } });
    const after = await prisma.round.findUniqueOrThrow({ where: { id: next.id } });
    expect(after.previousRoundId).toBeNull();
  });

  it('refuses a round that is its own predecessor', async () => {
    const f = await createTrackedLockedDeck({ cardCount: 12 });
    await rejectsWith(
      prisma.round.update({ where: { id: f.round.id }, data: { previousRoundId: f.round.id } }),
      /not_self|check constraint/i,
    );
  });

  it('starts every room at stateVersion 0 and increments atomically', async () => {
    const f = await createTrackedLockedDeck({ cardCount: 12 });
    expect((await prisma.room.findUniqueOrThrow({ where: { id: f.room.id } })).stateVersion).toBe(
      0,
    );
    await Promise.all(
      Array.from({ length: 10 }, () =>
        prisma.room.update({ where: { id: f.room.id }, data: { stateVersion: { increment: 1 } } }),
      ),
    );
    expect((await prisma.room.findUniqueOrThrow({ where: { id: f.room.id } })).stateVersion).toBe(
      10,
    );
  });
});
