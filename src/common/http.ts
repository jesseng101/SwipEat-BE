// Small request helpers shared by the EPIC 2 routers (contract 5.1 steps 1 and 2), so the
// guard order lives in one place.

import { invalidRoomCode, invalidSession } from './errors.js';
import { roomCodeSchema } from '../modules/room/room.validation.js';

/** `Authorization: Bearer <token>` -> token, or null when missing / malformed. */
export function extractBearerToken(authHeader: unknown): string | null {
  if (typeof authHeader !== 'string') return null;
  const match = /^Bearer (.+)$/.exec(authHeader);
  return match?.[1] ?? null;
}

/** Same as `extractBearerToken`, but a missing token is INVALID_SESSION. */
export function requireBearerToken(authHeader: unknown): string {
  const token = extractBearerToken(authHeader);
  if (!token) throw invalidSession();
  return token;
}

/** Trims and upper-cases the `:roomCode` path param; a bad format is INVALID_ROOM_CODE. */
export function parseRoomCode(value: unknown): string {
  const parsed = roomCodeSchema.safeParse(value);
  if (!parsed.success) throw invalidRoomCode();
  return parsed.data;
}
