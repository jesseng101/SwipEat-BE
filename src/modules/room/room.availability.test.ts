import { describe, expect, it } from 'vitest';

import { AppError } from '../../common/errors.js';
import { assertRoomAvailable } from './room.availability.js';

const now = new Date('2026-09-30T08:00:00.000Z');
const later = new Date('2026-10-01T08:00:00.000Z');
const earlier = new Date('2026-09-30T07:59:59.999Z');

function codeOf(fn: () => void): string | undefined {
  try {
    fn();
  } catch (error) {
    return error instanceof AppError ? error.code : 'not an AppError';
  }
  return undefined;
}

describe('assertRoomAvailable', () => {
  it('passes for an ACTIVE room that has not expired', () => {
    expect(codeOf(() => assertRoomAvailable({ status: 'ACTIVE', expiresAt: later }, now))).toBe(
      undefined,
    );
  });

  it.each([null, undefined])('%s → ROOM_NOT_FOUND', (room) => {
    expect(codeOf(() => assertRoomAvailable(room, now))).toBe('ROOM_NOT_FOUND');
  });

  it('CLOSED → ROOM_CLOSED, even if also past expiresAt', () => {
    expect(codeOf(() => assertRoomAvailable({ status: 'CLOSED', expiresAt: earlier }, now))).toBe(
      'ROOM_CLOSED',
    );
  });

  it('EXPIRED → ROOM_EXPIRED', () => {
    expect(codeOf(() => assertRoomAvailable({ status: 'EXPIRED', expiresAt: later }, now))).toBe(
      'ROOM_EXPIRED',
    );
  });

  it('ACTIVE but past expiresAt (job not run yet) → ROOM_EXPIRED', () => {
    expect(codeOf(() => assertRoomAvailable({ status: 'ACTIVE', expiresAt: earlier }, now))).toBe(
      'ROOM_EXPIRED',
    );
  });

  it('expiresAt exactly now counts as expired', () => {
    expect(codeOf(() => assertRoomAvailable({ status: 'ACTIVE', expiresAt: now }, now))).toBe(
      'ROOM_EXPIRED',
    );
  });
});
