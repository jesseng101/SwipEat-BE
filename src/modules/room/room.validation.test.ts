import { describe, expect, it } from 'vitest';
import type { z } from 'zod';

import {
  createRoomBodySchema,
  joinRoomBodySchema,
  leaveRoomBodySchema,
  nicknameSchema,
  normalizeNickname,
  referencePointSchema,
  roomCodeSchema,
  toNormalizedKey,
} from './room.validation.js';

/** First issue's rule id (params.rule for custom issues, else the Zod code). */
function ruleOf(result: z.ZodSafeParseResult<unknown>): string | undefined {
  if (result.success) return undefined;
  const issue = result.error.issues[0];
  const params =
    issue && 'params' in issue ? (issue.params as { rule?: string } | undefined) : undefined;
  return params?.rule ?? issue?.code;
}

describe('normalizeNickname', () => {
  it('trims, collapses internal spaces', () => {
    expect(normalizeNickname('  Bảo   Nguyễn ')).toBe('Bảo Nguyễn');
  });

  it('collapses tabs and newlines to a single space', () => {
    expect(normalizeNickname('Bảo\t\n Nguyễn')).toBe('Bảo Nguyễn');
  });

  it('converts decomposed (NFD) Vietnamese to NFC', () => {
    const nfd = 'Ba\u0309o'; // "a" + combining hook above
    expect(normalizeNickname(nfd)).toBe('Bảo');
    expect(normalizeNickname(nfd)).toHaveLength(3);
  });
});

describe('toNormalizedKey', () => {
  it('gives the same key regardless of case', () => {
    expect(toNormalizedKey(normalizeNickname('bẢO'))).toBe(
      toNormalizedKey(normalizeNickname('Bảo')),
    );
    expect(toNormalizedKey('An')).toBe(toNormalizedKey('an'));
  });

  it('keeps accents – "Bảo" and "Bao" are different people', () => {
    expect(toNormalizedKey('Bảo')).not.toBe(toNormalizedKey('Bao'));
  });

  it('matches NFD and NFC input once normalized', () => {
    expect(toNormalizedKey(normalizeNickname('BA\u0309O'))).toBe(toNormalizedKey('bảo'));
  });
});

describe('nicknameSchema', () => {
  it.each([
    ['  Bảo   Nguyễn ', 'Bảo Nguyễn'],
    ['An', 'An'],
    ['a'.repeat(20), 'a'.repeat(20)],
    ['Nguyễn Thị Minh Khai', 'Nguyễn Thị Minh Khai'],
    ['Huy 2', 'Huy 2'],
  ])('accepts %j → %j', (input, expected) => {
    expect(nicknameSchema.parse(input)).toBe(expected);
  });

  it.each([
    ['A', 'min_length'],
    ['a'.repeat(21), 'max_length'],
    ['', 'required'],
    ['     ', 'required'],
    ['Bảo 😀', 'charset'],
    ['😀😀', 'charset'],
    ['An!', 'charset'],
    ['a_b', 'charset'],
    ['<script>', 'charset'],
  ])('rejects %j with rule %s', (input, rule) => {
    expect(ruleOf(nicknameSchema.safeParse(input))).toBe(rule);
  });

  // Emoji built from \p{N}/\p{L} + combining marks slip past NICKNAME_PATTERN alone.
  it.each([
    ['keycap 1️⃣', '1️⃣'],
    ['keycap after a name', 'An 1️⃣'],
    ['keycap without variation selector', 'An1⃣'],
    ['circled letter A⃝', 'A⃝'],
    ['digit with emoji variation selector', 'An2️'],
  ])('rejects %s with rule charset', (_label, input) => {
    expect(ruleOf(nicknameSchema.safeParse(input))).toBe('charset');
  });

  it.each([
    ['Vietnamese accents', 'Nguyễn Bảo'],
    ['decomposed accents (normalized to NFC)', 'Bảo'],
    ['Thai combining vowels', 'สมชาย'],
    ['Hindi combining vowel signs', 'राम'],
    ['letters and digits', 'An 2005'],
  ])('still accepts %s', (_label, input) => {
    expect(nicknameSchema.safeParse(input).success).toBe(true);
  });

  it('counts length after trimming, so padded 2-char names pass', () => {
    expect(nicknameSchema.parse('   An   ')).toBe('An');
  });

  it('counts Vietnamese characters once, not per combining mark', () => {
    // 20 precomposed characters, 20 even though some come from NFD input
    const nfd20 = 'Ba\u0309o'.normalize('NFD') + 'x'.repeat(17);
    expect(nicknameSchema.safeParse(nfd20).success).toBe(true);
  });

  it('rejects non-strings', () => {
    expect(nicknameSchema.safeParse(undefined).success).toBe(false);
    expect(nicknameSchema.safeParse(42).success).toBe(false);
  });
});

describe('roomCodeSchema', () => {
  it.each([
    [' ab12cd ', 'AB12CD'],
    ['AB12CD', 'AB12CD'],
    ['k7mx2q', 'K7MX2Q'],
    ['IO01IO', 'IO01IO'],
  ])('accepts %j → %j', (input, expected) => {
    expect(roomCodeSchema.parse(input)).toBe(expected);
  });

  it.each(['AB 2CD', 'AB12C', 'AB12CDE', 'AB-2CD', 'ÁB12CD', ''])('rejects %j', (input) => {
    expect(ruleOf(roomCodeSchema.safeParse(input))).toBe('format');
  });
});

describe('referencePointSchema', () => {
  const valid = { lat: 10.7725, lng: 106.658, label: 'HCMUT – 268 Lý Thường Kiệt' };

  it('accepts a valid point and trims the label', () => {
    expect(referencePointSchema.parse({ ...valid, label: '  HCMUT  ' })).toEqual({
      ...valid,
      label: 'HCMUT',
    });
  });

  it('accepts the boundaries', () => {
    expect(referencePointSchema.safeParse({ lat: -90, lng: 180, label: 'x' }).success).toBe(true);
  });

  it.each([
    [{ ...valid, lat: 200 }, 'lat'],
    [{ ...valid, lat: -90.1 }, 'lat'],
    [{ ...valid, lng: 181 }, 'lng'],
    [{ ...valid, lat: '10' }, 'lat'],
    [{ ...valid, lat: Number.NaN }, 'lat'],
    [{ lat: 10, lng: 106 }, 'label'],
    [{ ...valid, label: '   ' }, 'label'],
    [{ ...valid, label: 'x'.repeat(256) }, 'label'],
  ])('rejects %j at field %s', (input, field) => {
    const result = referencePointSchema.safeParse(input);
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual([field]);
  });
});

describe('createRoomBodySchema', () => {
  const body = { nickname: ' Thy ', referencePoint: { lat: 10.77, lng: 106.66, label: 'HCMUT' } };

  it('parses and normalizes a valid body', () => {
    expect(createRoomBodySchema.parse(body)).toEqual({ ...body, nickname: 'Thy' });
  });

  it('reports an invalid nickname at path ["nickname"]', () => {
    const result = createRoomBodySchema.safeParse({ ...body, nickname: 'A' });
    expect(result.error?.issues[0]?.path).toEqual(['nickname']);
  });

  it('rejects a missing referencePoint', () => {
    const result = createRoomBodySchema.safeParse({ nickname: 'Thy' });
    expect(result.error?.issues[0]?.path).toEqual(['referencePoint']);
  });

  it('rejects a missing label and an out-of-range lat', () => {
    const noLabel = createRoomBodySchema.safeParse({
      ...body,
      referencePoint: { lat: 10, lng: 106 },
    });
    expect(noLabel.error?.issues[0]?.path).toEqual(['referencePoint', 'label']);
    const badLat = createRoomBodySchema.safeParse({
      ...body,
      referencePoint: { ...body.referencePoint, lat: 200 },
    });
    expect(badLat.error?.issues[0]?.path).toEqual(['referencePoint', 'lat']);
  });

  it('rejects a missing body', () => {
    expect(createRoomBodySchema.safeParse(undefined).success).toBe(false);
  });
});

describe('joinRoomBodySchema', () => {
  it('normalizes the nickname', () => {
    expect(joinRoomBodySchema.parse({ nickname: '  Bảo  ' })).toEqual({ nickname: 'Bảo' });
  });

  it('rejects an invalid nickname', () => {
    expect(joinRoomBodySchema.safeParse({ nickname: '😀' }).success).toBe(false);
  });
});

describe('leaveRoomBodySchema', () => {
  const id = '3f1a2b4c-5d6e-4f70-8a9b-0c1d2e3f4a5b';

  it('treats a missing body as {}', () => {
    expect(leaveRoomBodySchema.parse(undefined)).toEqual({});
    expect(leaveRoomBodySchema.parse({})).toEqual({});
  });

  it('accepts a UUID new host', () => {
    expect(leaveRoomBodySchema.parse({ newHostParticipantId: id })).toEqual({
      newHostParticipantId: id,
    });
  });

  it('rejects a non-UUID new host', () => {
    const result = leaveRoomBodySchema.safeParse({ newHostParticipantId: 'bob' });
    expect(result.error?.issues[0]?.path).toEqual(['newHostParticipantId']);
  });
});
