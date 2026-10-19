import type {
  Allergy,
  Budget,
  Cuisine,
  CuisineSelection,
  Dietary,
  RadiusKm,
} from '../modules/context/context.types.js';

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

// ─── EPIC 2 (API contract Epic 2 §2, docs/place-data-decision.md §4) ─────────────────────────────
// The FE keeps an identical copy (E2-T10) – change both together. Adding a value is a requirement
// change: update the BA spec, the data decision, the seed and the options endpoint together.

/** Room participants needed to start a round (BR-02, BD-01). */
export const MIN_ROUND_PARTICIPANTS = 3;
/** Submitted current-round participants needed to generate a deck (BA §4, §7). */
export const MIN_SUBMISSIONS_TO_GENERATE = 3;
/** The Master Deck never holds more places than this (BR-18, BD-12). */
export const MASTER_DECK_MAX_SIZE = 20;

/** Maximum travel radius in km – a hard constraint (BD-04). */
export const RADIUS_KM_OPTIONS = [1, 3, 5, 10, 15] as const satisfies readonly RadiusKm[];
/** Ranking preference only (BD-05). */
export const BUDGET_OPTIONS = [
  'NO_PREFERENCE',
  'BUDGET',
  'MODERATE',
  'PREMIUM',
] as const satisfies readonly Budget[];
/** Ranking preference, multi-select (BA §2.1). */
export const CUISINE_OPTIONS = [
  'VIETNAMESE',
  'CHINESE',
  'JAPANESE',
  'KOREAN',
  'THAI',
  'INDIAN',
  'ITALIAN',
  'AMERICAN',
  'FAST_FOOD',
  'BBQ_HOTPOT',
  'CAFE_DESSERT',
] as const satisfies readonly Cuisine[];
/** Hard constraint when selected (BA §2.2). */
export const DIETARY_OPTIONS = [
  'VEGETARIAN',
  'VEGAN',
  'HALAL',
  'GLUTEN_FREE',
] as const satisfies readonly Dietary[];
/** Hard constraint when selected (BA §2.3). */
export const ALLERGY_OPTIONS = [
  'MILK',
  'EGGS',
  'FISH',
  'CRUSTACEAN_SHELLFISH',
  'TREE_NUTS',
  'PEANUTS',
  'WHEAT',
  'SOY',
  'SESAME',
] as const satisfies readonly Allergy[];

/** English UI labels returned by GET /context/options. */
export const BUDGET_LABELS: Record<Budget, string> = {
  NO_PREFERENCE: 'No preference',
  BUDGET: 'Budget',
  MODERATE: 'Moderate',
  PREMIUM: 'Premium',
};
export const CUISINE_LABELS: Record<CuisineSelection, string> = {
  NO_PREFERENCE: 'No preference',
  VIETNAMESE: 'Vietnamese',
  CHINESE: 'Chinese',
  JAPANESE: 'Japanese',
  KOREAN: 'Korean',
  THAI: 'Thai',
  INDIAN: 'Indian',
  ITALIAN: 'Italian',
  AMERICAN: 'American',
  FAST_FOOD: 'Fast Food',
  BBQ_HOTPOT: 'BBQ/Hotpot',
  CAFE_DESSERT: 'Café & Dessert',
};
export const DIETARY_LABELS: Record<Dietary, string> = {
  VEGETARIAN: 'Vegetarian',
  VEGAN: 'Vegan',
  HALAL: 'Halal',
  GLUTEN_FREE: 'Gluten-Free',
};
export const ALLERGY_LABELS: Record<Allergy, string> = {
  MILK: 'Milk',
  EGGS: 'Eggs',
  FISH: 'Fish',
  CRUSTACEAN_SHELLFISH: 'Crustacean Shellfish',
  TREE_NUTS: 'Tree Nuts',
  PEANUTS: 'Peanuts',
  WHEAT: 'Wheat',
  SOY: 'Soy',
  SESAME: 'Sesame',
};

/** Earth radius used for every distance in the deck engine (contract Epic 2 §7). */
export const EARTH_RADIUS_METERS = 6_371_000;
