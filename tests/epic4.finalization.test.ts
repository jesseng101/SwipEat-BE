// E4-T05: finalizeRound against real Postgres. The scorer and tie resolver (E4-T03/T04) are
// injected, so these tests use small local stand-ins and cover the transaction behaviour only.

import type { ResolutionTrigger } from '@prisma/client';
import { afterAll, describe, expect, it } from 'vitest';

import { prisma } from '../src/lib/prisma.js';
import {
  finalizeRound,
  type FinalizationDeps,
  type FrozenBallot,
} from '../src/modules/consensus/finalization.service.js';
import { cleanupEpic3Rooms, createTrackedLockedDeck } from './helpers/epic3.js';
import type { LockedDeckFixture } from './helpers/epic3.js';

afterAll(async () => {
  await cleanupEpic3Rooms();
});

const deps: FinalizationDeps = {
  score(deckPlaceIds, ballots: readonly FrozenBallot[]) {
    const scores: Record<string, number> = {};
    for (const id of deckPlaceIds) scores[id] = 0;
    for (const b of ballots) {
      for (const c of b.choices) if (c.decision === 'LIKE') scores[c.placeId]! += 1;
      if (b.superLikePlaceId) scores[b.superLikePlaceId]! += 1;
    }
    const top = Math.max(0, ...Object.values(scores));
    const tiedTop = top === 0 ? [] : deckPlaceIds.filter((id) => scores[id] === top);
    const outcome = top === 0 ? 'NO_POSITIVE' : tiedTop.length === 1 ? 'DIRECT_SCORE' : 'ROULETTE';
    return { scores, tiedTop, outcome };
  },
  draw: (tied) => ({ winnerPlaceId: tied[1]!, drawIndex: 1 }),
};

async function votingRound(participantCount = 3) {
  const f = await createTrackedLockedDeck({ cardCount: 12, participantCount });
  await prisma.round.update({ where: { id: f.round.id }, data: { phase: 'VOTING' } });
  return f;
}

/** `likes[i]` are the place indexes participant i likes; `superLikes[i]` is optional. */
async function vote(f: LockedDeckFixture, who: number, likes: number[], superLike?: number) {
  const ids = f.deck.places.map((p) => p.placeId);
  return prisma.ballot.create({
    data: {
      roundId: f.round.id,
      participantId: f.participants[who]!.id,
      deckId: f.deck.id,
      normalizedHash: `h-${who}-${likes.join('')}-${superLike ?? ''}`,
      superLikePlaceId: superLike === undefined ? null : ids[superLike]!,
      choices: {
        create: ids.map((placeId, i) => ({
          deckId: f.deck.id,
          placeId,
          decision: likes.includes(i) ? ('LIKE' as const) : ('PASS' as const),
        })),
      },
    },
  });
}

const run = (roundId: string, trigger: ResolutionTrigger = 'ALL_SUBMITTED', d = deps) =>
  prisma.$transaction((tx) => finalizeRound(tx, roundId, trigger, d));

describe('finalizeRound', () => {
  it('resolves by direct score, freezes the ballots and bumps the state version', async () => {
    const f = await votingRound();
    const b = [await vote(f, 0, [0, 1]), await vote(f, 1, [0]), await vote(f, 2, [0, 2])];
    const out = await run(f.round.id);

    expect(out.created).toBe(true);
    expect(out.result).toMatchObject({
      trigger: 'ALL_SUBMITTED',
      method: 'DIRECT_SCORE',
      winnerPlaceId: f.deck.places[0]!.placeId,
      includedVoterCount: 3,
      acceptedVoterCount: 3,
      tiedTopPlaceIds: [],
      drawIndex: null,
    });
    expect([...out.result.countedBallotIds].sort()).toEqual(b.map((x) => x.id).sort());
    expect(out.roomStateVersion).toBe(1);
    expect((await prisma.round.findUniqueOrThrow({ where: { id: f.round.id } })).phase).toBe(
      'RESOLVED',
    );
    expect((await prisma.room.findUniqueOrThrow({ where: { id: f.room.id } })).stateVersion).toBe(
      1,
    );
  });

  it('draws among tied places in deck order and stores the draw internally', async () => {
    const f = await votingRound(2);
    await vote(f, 0, [1]);
    await vote(f, 1, [2]);
    const out = await run(f.round.id, 'HOST_FORCE_FINISH');
    const ids = f.deck.places.map((p) => p.placeId);
    expect(out.result).toMatchObject({
      trigger: 'HOST_FORCE_FINISH',
      method: 'ROULETTE',
      tiedTopPlaceIds: [ids[1], ids[2]],
      winnerPlaceId: ids[2],
      drawIndex: 1,
    });
  });

  it('ends in NO_POSITIVE with no winner when nobody liked anything', async () => {
    const f = await votingRound(2);
    await vote(f, 0, []);
    await vote(f, 1, []);
    const out = await run(f.round.id);
    expect(out.result).toMatchObject({ method: 'NONE', winnerPlaceId: null });
    expect((await prisma.round.findUniqueOrThrow({ where: { id: f.round.id } })).phase).toBe(
      'NO_POSITIVE',
    );
  });

  it('counts only accepted ballots on a force finish and reports the included roster', async () => {
    const f = await votingRound(3);
    await vote(f, 0, [4]);
    await vote(f, 1, [4]);
    const { result } = await run(f.round.id, 'HOST_FORCE_FINISH');
    expect(result).toMatchObject({ includedVoterCount: 3, acceptedVoterCount: 2 });
  });

  it('still counts the ballot of a voter who left, and drops a leaver without a ballot', async () => {
    const f = await votingRound(3);
    await vote(f, 0, [3]);
    await vote(f, 1, [3]);
    await prisma.participant.delete({ where: { id: f.participants[1]!.id } });
    await prisma.participant.delete({ where: { id: f.participants[2]!.id } });
    const { result } = await run(f.round.id);
    expect(result.acceptedVoterCount).toBe(2);
    expect(result.includedVoterCount).toBe(2);
    expect(result.winnerPlaceId).toBe(f.deck.places[3]!.placeId);
  });

  it('refuses to finalize with zero accepted ballots and leaves the round in VOTING', async () => {
    const f = await votingRound(2);
    await expect(run(f.round.id, 'HOST_FORCE_FINISH')).rejects.toMatchObject({
      code: 'INSUFFICIENT_ACCEPTED_BALLOTS',
    });
    expect((await prisma.round.findUniqueOrThrow({ where: { id: f.round.id } })).phase).toBe(
      'VOTING',
    );
    expect(await prisma.roundResult.count({ where: { roundId: f.round.id } })).toBe(0);
    expect((await prisma.room.findUniqueOrThrow({ where: { id: f.room.id } })).stateVersion).toBe(
      0,
    );
  });

  it('does not count the ballot of a participant who is excluded from the round', async () => {
    const f = await votingRound(3);
    const kept = [await vote(f, 0, [0]), await vote(f, 1, [0])];
    await vote(f, 2, [5], 5);
    await prisma.roundParticipant.update({
      where: {
        roundId_participantId: { roundId: f.round.id, participantId: f.participants[2]!.id },
      },
      data: { excluded: true },
    });
    const { result } = await run(f.round.id);
    expect(result.acceptedVoterCount).toBe(2);
    expect([...result.countedBallotIds].sort()).toEqual(kept.map((b) => b.id).sort());
    expect(result.winnerPlaceId).toBe(f.deck.places[0]!.placeId);
  });

  it('is idempotent: a second call returns the stored result and changes nothing', async () => {
    const f = await votingRound(2);
    await vote(f, 0, [0]);
    await vote(f, 1, [0]);
    const first = await run(f.round.id);
    const second = await run(f.round.id, 'HOST_FORCE_FINISH');
    expect(second.created).toBe(false);
    expect(second.result.id).toBe(first.result.id);
    expect(second.result.trigger).toBe('ALL_SUBMITTED');
    expect(second.roomStateVersion).toBe(1);
    expect(await prisma.roundResult.count({ where: { roundId: f.round.id } })).toBe(1);
  });

  it('commits exactly one result when two finalizations race', async () => {
    const f = await votingRound(3);
    await vote(f, 0, [0]);
    await vote(f, 1, [0]);
    await vote(f, 2, [0]);
    const outs = await Promise.all([
      run(f.round.id, 'ALL_SUBMITTED'),
      run(f.round.id, 'HOST_FORCE_FINISH'),
      run(f.round.id, 'ALL_SUBMITTED'),
    ]);
    expect(outs.filter((o) => o.created)).toHaveLength(1);
    expect(new Set(outs.map((o) => o.result.id)).size).toBe(1);
    expect((await prisma.room.findUniqueOrThrow({ where: { id: f.room.id } })).stateVersion).toBe(
      1,
    );
  });

  it('rolls back to VOTING with no result when something fails inside', async () => {
    const f = await votingRound(2);
    await vote(f, 0, [1]);
    await vote(f, 1, [2]);
    const failing: FinalizationDeps = {
      ...deps,
      draw: () => {
        throw new Error('boom');
      },
    };
    await expect(run(f.round.id, 'ALL_SUBMITTED', failing)).rejects.toThrow('boom');
    expect((await prisma.round.findUniqueOrThrow({ where: { id: f.round.id } })).phase).toBe(
      'VOTING',
    );
    expect(await prisma.roundResult.count({ where: { roundId: f.round.id } })).toBe(0);
    expect((await prisma.room.findUniqueOrThrow({ where: { id: f.room.id } })).stateVersion).toBe(
      0,
    );
    expect((await run(f.round.id)).created).toBe(true);
  });

  it('refuses a round that is not VOTING', async () => {
    const f = await votingRound(2);
    await prisma.round.update({ where: { id: f.round.id }, data: { phase: 'DECK_READY' } });
    await expect(run(f.round.id)).rejects.toMatchObject({ code: 'INVALID_PHASE' });
    await prisma.round.update({ where: { id: f.round.id }, data: { phase: 'CANCELLED' } });
    await expect(run(f.round.id)).rejects.toMatchObject({ code: 'ROUND_ALREADY_TERMINAL' });
  });

  it('rejects a closed or expired room, but a committed result still stands', async () => {
    const f = await votingRound(2);
    await vote(f, 0, [0]);
    await vote(f, 1, [0]);
    await prisma.room.update({ where: { id: f.room.id }, data: { status: 'CLOSED' } });
    await expect(run(f.round.id)).rejects.toMatchObject({ code: 'ROOM_CLOSED' });

    await prisma.room.update({ where: { id: f.room.id }, data: { status: 'ACTIVE' } });
    const first = await run(f.round.id);
    await prisma.room.update({ where: { id: f.room.id }, data: { status: 'EXPIRED' } });
    const again = await run(f.round.id);
    expect(again).toMatchObject({ created: false });
    expect(again.result.id).toBe(first.result.id);
  });
});
