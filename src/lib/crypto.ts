import { createHash, randomBytes, randomInt } from 'node:crypto';

import {
  PARTICIPANT_TOKEN_BYTES,
  ROOM_CODE_ALPHABET,
  ROOM_CODE_LENGTH,
} from '../config/constants.js';

/**
 * Random 6-character room code from A–Z0–9 (BR-04), using a CSPRNG with
 * unbiased picks. Uniqueness is enforced by the database; callers retry on
 * collision (FR-04).
 */
export function generateRoomCode(): string {
  let code = '';
  for (let i = 0; i < ROOM_CODE_LENGTH; i++) {
    code += ROOM_CODE_ALPHABET.charAt(randomInt(ROOM_CODE_ALPHABET.length));
  }
  return code;
}

/** Opaque session token returned once to the client: 32 random bytes, base64url (43 chars). */
export function generateParticipantToken(): string {
  return randomBytes(PARTICIPANT_TOKEN_BYTES).toString('base64url');
}

/** SHA-256 hex digest (64 chars) – the only form of the token stored in the database. */
export function hashToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}
