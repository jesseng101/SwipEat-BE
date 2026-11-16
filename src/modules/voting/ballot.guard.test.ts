import type { Prisma } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';

import { AppError } from '../../common/errors.js';
import { assertBallotWriteAllowed } from './ballot.submit.js';

const NOW = new Date('2026-11-12T10:00:00.000Z');
const future = new Date(NOW.getTime() + 60_000);

function fakeTx(over: {
  room?: unknown;
  round?: unknown;
  participant?: unknown;
  member?: unknown;
}) {
  const has = (k: keyof typeof over, d: unknown) => (k in over ? over[k] : d);
  const queryRaw = vi.fn().mockResolvedValue([]);
  const tx = {
    $queryRaw: queryRaw,
    room: {
      findUnique: vi.fn().mockResolvedValue(has('room', { status: 'ACTIVE', expiresAt: future })),
    },
    round: { findUnique: vi.fn().mockResolvedValue(has('round', { phase: 'DECK_READY' })) },
    participant: { findUnique: vi.fn().mockResolvedValue(has('participant', { id: 'p' })) },
    roundParticipant: {
      findUnique: vi.fn().mockResolvedValue(has('member', { excluded: false })),
    },
  };
  return { tx: tx as unknown as Prisma.TransactionClient, queryRaw };
}

const run = (over: Parameters<typeof fakeTx>[0]) => {
  const { tx, queryRaw } = fakeTx(over);
  return { promise: assertBallotWriteAllowed(tx, 'room', 'round', 'p', NOW), queryRaw };
};
const codeOf = async (p: Promise<unknown>) =>
  p.then(
    () => null,
    (e: unknown) => (e instanceof AppError ? e.code : 'OTHER'),
  );

describe('assertBallotWriteAllowed (BR-18, FR-34)', () => {
  it('locks the room row, then passes for an active room, DECK_READY round and eligible member', async () => {
    const { promise, queryRaw } = run({});
    await expect(promise).resolves.toBeUndefined();
    expect(queryRaw).toHaveBeenCalledTimes(1);
  });

  it('rejects a room closed before the insert', async () => {
    expect(await codeOf(run({ room: { status: 'CLOSED', expiresAt: future } }).promise)).toBe(
      'ROOM_CLOSED',
    );
  });

  it('rejects an EXPIRED room and one past expiresAt', async () => {
    expect(await codeOf(run({ room: { status: 'EXPIRED', expiresAt: future } }).promise)).toBe(
      'ROOM_EXPIRED',
    );
    expect(await codeOf(run({ room: { status: 'ACTIVE', expiresAt: NOW } }).promise)).toBe(
      'ROOM_EXPIRED',
    );
  });

  it('rejects a round that left DECK_READY or was cancelled', async () => {
    expect(await codeOf(run({ round: { phase: 'CANCELLED' } }).promise)).toBe('ROUND_NOT_READY');
    expect(await codeOf(run({ round: null }).promise)).toBe('ROUND_NOT_READY');
  });

  it('rejects a participant who left (session gone)', async () => {
    expect(await codeOf(run({ participant: null }).promise)).toBe('INVALID_SESSION');
  });

  it('rejects a participant missing from or excluded in the round', async () => {
    expect(await codeOf(run({ member: null }).promise)).toBe('NOT_ROUND_PARTICIPANT');
    expect(await codeOf(run({ member: { excluded: true } }).promise)).toBe('NOT_ROUND_PARTICIPANT');
  });
});
