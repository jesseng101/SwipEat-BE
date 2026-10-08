/**
 * Epic 1 domain constants (API contract §2, with the BA decisions of 29 Sep 2026).
 * The FE keeps an identical copy in src/lib/validation.ts – change both together.
 */

/** Room code: 6 characters, uppercase A–Z and 0–9 (BR-04). */
export const ROOM_CODE_LENGTH = 6;
export const ROOM_CODE_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
export const ROOM_CODE_PATTERN = /^[A-Z0-9]{6}$/;
/** Regenerate the code this many times on a unique-constraint collision before giving up (FR-04). */
export const ROOM_CODE_MAX_RETRIES = 5;

/** A room lives 24 hours from creation and is never extended (BR-06). */
export const ROOM_TTL_HOURS = 24;
/** Capacity including the Host; participants in grace period count (BR-07). */
export const MAX_PARTICIPANTS = 10;

/** Nickname length after normalization, in characters (BR-02). */
export const NICKNAME_MIN_LENGTH = 2;
export const NICKNAME_MAX_LENGTH = 20;
/** Unicode letters, combining marks and numbers, separated by single spaces. */
export const NICKNAME_PATTERN = /^[\p{L}\p{M}\p{N}]+(?: [\p{L}\p{M}\p{N}]+)*$/u;
/**
 * Marks that turn letters/digits into emoji: enclosing marks (keycap U+20E3 in "1️⃣",
 * circle U+20DD) and variation selectors (U+FE0F). Rejected even though they are \p{M}.
 */
export const NICKNAME_FORBIDDEN_PATTERN = /[\p{Me}\p{Variation_Selector}]/u;

/** Reference point label: address or place name shown in the Lobby (BR-03). */
export const REFERENCE_LABEL_MAX_LENGTH = 255;

/** Default reconnect grace period; the server reads GRACE_PERIOD_SECONDS from env (BR-11). */
export const DEFAULT_GRACE_PERIOD_SECONDS = 60;
/** Room expiry job schedule: every minute (node-cron syntax). */
export const EXPIRY_JOB_CRON = '* * * * *';
/** EXPIRED / CLOSED rooms are deleted after this many days (NFR-05). */
export const ENDED_ROOM_RETENTION_DAYS = 7;

/** Random bytes in a participant token (base64url → 43 characters). */
export const PARTICIPANT_TOKEN_BYTES = 32;
