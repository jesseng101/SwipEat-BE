import { describe, expect, it } from 'vitest';

import { ROOM_CODE_ALPHABET, ROOM_CODE_PATTERN } from '../config/constants.js';
import { roomCodeSchema } from '../modules/room/room.validation.js';
import { generateParticipantToken, generateRoomCode, hashToken } from './crypto.js';

describe('generateRoomCode', () => {
  const codes = Array.from({ length: 1000 }, generateRoomCode);

  it('always produces 6 characters from A–Z0–9', () => {
    for (const code of codes) expect(code).toMatch(ROOM_CODE_PATTERN);
  });

  it('produces codes the room code validator accepts unchanged', () => {
    for (const code of codes.slice(0, 50)) expect(roomCodeSchema.parse(code)).toBe(code);
  });

  it('is effectively random (1000 codes are almost all distinct)', () => {
    expect(new Set(codes).size).toBeGreaterThan(990);
  });

  it('uses the whole alphabet, letters and digits alike', () => {
    const seen = new Set(codes.join(''));
    expect(seen.size).toBe(ROOM_CODE_ALPHABET.length);
  });
});

describe('generateParticipantToken', () => {
  it('is 43 base64url characters', () => {
    expect(generateParticipantToken()).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it('never repeats', () => {
    const tokens = new Set(Array.from({ length: 1000 }, generateParticipantToken));
    expect(tokens.size).toBe(1000);
  });
});

describe('hashToken', () => {
  it('returns 64 lowercase hex characters', () => {
    expect(hashToken(generateParticipantToken())).toMatch(/^[0-9a-f]{64}$/);
  });

  it('is deterministic and matches SHA-256', () => {
    expect(hashToken('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
    expect(hashToken('abc')).toBe(hashToken('abc'));
  });

  it('differs for different tokens', () => {
    expect(hashToken('token-a')).not.toBe(hashToken('token-b'));
  });
});
