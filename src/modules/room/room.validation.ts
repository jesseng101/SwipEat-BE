import { z } from 'zod';

import {
  NICKNAME_FORBIDDEN_PATTERN,
  NICKNAME_MAX_LENGTH,
  NICKNAME_MIN_LENGTH,
  NICKNAME_PATTERN,
  REFERENCE_LABEL_MAX_LENGTH,
  ROOM_CODE_PATTERN,
} from '../../config/constants.js';

/**
 * Validation rules shared by BE (authoritative) and FE (instant feedback).
 * The FE keeps an identical copy in src/lib/validation.ts – change both together.
 *
 * Every custom issue carries `params.rule` so callers can map it to
 * `details[].rule` in the error response and FE can pick a message per rule.
 */

/** Stable rule ids used in `details[].rule`. */
export type ValidationRule = 'required' | 'min_length' | 'max_length' | 'charset' | 'format';

/** trim → collapse internal whitespace to one space → Unicode NFC. */
export function normalizeNickname(input: string): string {
  return input.trim().replace(/\s+/g, ' ').normalize('NFC');
}

/** Key used for case-insensitive uniqueness (`normalized_nickname`). Expects a normalized nickname. */
export function toNormalizedKey(nickname: string): string {
  return nickname.toLocaleLowerCase('vi');
}

/** Length in characters (code points), matching Postgres VARCHAR(n). */
function charLength(value: string): number {
  return [...value].length;
}

export const nicknameSchema = z
  .string({ error: 'Nickname is required.' })
  .transform(normalizeNickname)
  .superRefine((nickname, ctx) => {
    const length = charLength(nickname);
    if (length < NICKNAME_MIN_LENGTH) {
      ctx.addIssue({
        code: 'custom',
        message: `Nickname must be at least ${NICKNAME_MIN_LENGTH} characters.`,
        params: { rule: length === 0 ? 'required' : 'min_length' },
      });
      return;
    }
    if (length > NICKNAME_MAX_LENGTH) {
      ctx.addIssue({
        code: 'custom',
        message: `Nickname must be at most ${NICKNAME_MAX_LENGTH} characters.`,
        params: { rule: 'max_length' },
      });
      return;
    }
    if (!NICKNAME_PATTERN.test(nickname) || NICKNAME_FORBIDDEN_PATTERN.test(nickname)) {
      ctx.addIssue({
        code: 'custom',
        message: 'Nickname may only contain letters, numbers and single spaces.',
        params: { rule: 'charset' },
      });
    }
  });

/** Accepts "ab12cd", " AB12CD " … and outputs "AB12CD". */
export const roomCodeSchema = z
  .string({ error: 'Room code is required.' })
  .transform((code) => code.trim().toUpperCase())
  .superRefine((code, ctx) => {
    if (!ROOM_CODE_PATTERN.test(code)) {
      ctx.addIssue({
        code: 'custom',
        message: 'Room code must be 6 letters or digits.',
        params: { rule: 'format' },
      });
    }
  });

export const referencePointSchema = z.object(
  {
    lat: z
      .number({ error: 'Latitude must be a number.' })
      .min(-90, 'Latitude must be between -90 and 90.')
      .max(90, 'Latitude must be between -90 and 90.'),
    lng: z
      .number({ error: 'Longitude must be a number.' })
      .min(-180, 'Longitude must be between -180 and 180.')
      .max(180, 'Longitude must be between -180 and 180.'),
    label: z
      .string({ error: 'Place label is required.' })
      .trim()
      .min(1, 'Place label is required.')
      .max(
        REFERENCE_LABEL_MAX_LENGTH,
        `Place label must be at most ${REFERENCE_LABEL_MAX_LENGTH} characters.`,
      ),
  },
  { error: 'Reference point is required.' },
);

/** POST /api/v1/rooms */
export const createRoomBodySchema = z.object(
  {
    nickname: nicknameSchema,
    referencePoint: referencePointSchema,
  },
  { error: 'Request body is required.' },
);

/** POST /api/v1/rooms/:roomCode/participants */
export const joinRoomBodySchema = z.object(
  {
    nickname: nicknameSchema,
  },
  { error: 'Request body is required.' },
);

/**
 * DELETE /api/v1/rooms/:roomCode/participants/me
 * The body is optional; `newHostParticipantId` is only needed when a Host
 * leaves while others are connected (checked in the service, not here).
 */
export const leaveRoomBodySchema = z
  .object({
    newHostParticipantId: z.uuid('New host must be a participant id.').optional(),
  })
  .optional()
  .transform((body) => body ?? {});

export type ReferencePoint = z.infer<typeof referencePointSchema>;
export type CreateRoomBody = z.infer<typeof createRoomBodySchema>;
export type JoinRoomBody = z.infer<typeof joinRoomBodySchema>;
export type LeaveRoomBody = z.infer<typeof leaveRoomBodySchema>;
