import { createHash } from 'node:crypto';

import type { BallotDecision } from './ballot.types.js';

export interface BallotHashInput {
  deckId: string;
  deckVersion: number;
  superLikePlaceId?: string | null;
  choices: Array<{
    placeId: string;
    decision: BallotDecision;
  }>;
}

/**
 * Normalizes superLikePlaceId consistently before hashing AND persistence.
 * Trims whitespace; returns null if absent, whitespace-only, or empty string.
 */
export function normalizeSuperLikePlaceId(superLikePlaceId?: string | null): string | null {
  if (superLikePlaceId == null) {
    return null;
  }
  const trimmed = superLikePlaceId.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Computes the canonical SHA-256 hash of a normalized ballot (BR-16, AC-08.8).
 *
 * Requirements:
 * - Deterministic: sorts choices by placeId ASC using locale-independent code-point
 *   ordering (< / >) so choice order and runtime locale do not alter the hash.
 * - Includes deckId, deckVersion, normalized superLikePlaceId (or 'NONE'), and sorted placeId:decision pairs.
 * - Consistent normalization: superLikePlaceId is normalized via normalizeSuperLikePlaceId.
 * - Independent of participant token, timestamps, or client-specific attributes.
 */
export function normalizeBallotHash(input: BallotHashInput): string {
  const superLikeKey = normalizeSuperLikePlaceId(input.superLikePlaceId) ?? 'NONE';

  const sortedChoices = [...input.choices]
    .sort((a, b) => (a.placeId < b.placeId ? -1 : a.placeId > b.placeId ? 1 : 0))
    .map((c) => `${c.placeId}:${c.decision}`);

  const canonical = [
    input.deckId,
    String(input.deckVersion),
    superLikeKey,
    sortedChoices.join(','),
  ].join('|');

  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}
