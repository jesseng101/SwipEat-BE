import { createHash } from 'node:crypto';

import type { BallotDecision } from './ballot.types.js';

export interface BallotHashInput {
  deckId: string;
  deckVersion?: number;
  superLikePlaceId?: string | null;
  choices: Array<{
    placeId: string;
    decision: BallotDecision;
  }>;
}

/**
 * Computes the canonical SHA-256 hash of a normalized ballot (BR-16, AC-08.8).
 *
 * Requirements:
 * - Deterministic: sorts choices by placeId ASC so choice order does not alter the hash.
 * - Includes deckId, deckVersion, superLikePlaceId (or 'NONE'), and sorted placeId:decision pairs.
 * - Independent of participant token, timestamps, or client-specific attributes.
 */
export function normalizeBallotHash(input: BallotHashInput): string {
  const deckVersion = input.deckVersion ?? 1;
  const superLikeKey = input.superLikePlaceId?.trim() || 'NONE';

  const sortedChoices = [...input.choices]
    .sort((a, b) => a.placeId.localeCompare(b.placeId))
    .map((c) => `${c.placeId}:${c.decision}`);

  const canonical = [input.deckId, String(deckVersion), superLikeKey, sortedChoices.join(',')].join(
    '|',
  );

  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}
