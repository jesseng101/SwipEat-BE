import type { Room } from '@prisma/client';

import { roomClosed, roomExpired, roomNotFound } from '../../common/errors.js';

type RoomState = Pick<Room, 'status' | 'expiresAt'>;

/**
 * The single "can this room still be used?" check shared by every endpoint and
 * the socket handshake. Order: not found → CLOSED → expired. A room counts as
 * expired as soon as `expiresAt` passes, even before the expiry job marks it
 * EXPIRED (BR-06).
 */
export function assertRoomAvailable<T extends RoomState>(
  room: T | null | undefined,
  now: Date = new Date(),
): asserts room is T {
  if (!room) throw roomNotFound();
  if (room.status === 'CLOSED') throw roomClosed();
  if (room.status === 'EXPIRED' || room.expiresAt.getTime() <= now.getTime()) throw roomExpired();
}
