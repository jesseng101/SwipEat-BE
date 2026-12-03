/**
 * Pure consensus scorer (E4-T03). No Prisma, Express or I/O imports.
 *
 * Score(p) = sum over counted ballots of [Like(p) ? 1 : 0] + [superLikePlaceId === p ? 1 : 0].
 * Pass = 0, no negatives, no Epic 2 rank weight (BR-04, BR-05, spec section 3).
 * The caller (finalization service) freezes the counted ballots and enforces the
 * minimum of 2 accepted ballots; this module only scores what it is given.
 */

export type ScorerDecision = 'LIKE' | 'PASS';

export interface ScorerBallot {
  choices: ReadonlyArray<{ placeId: string; decision: ScorerDecision }>;
  superLikePlaceId: string | null;
}

export type ConsensusOutcome = 'DIRECT_SCORE' | 'ROULETTE' | 'NO_POSITIVE';

export interface ConsensusResult {
  /** Internal only. Never put these in a peer payload (BR-33). */
  scores: Record<string, number>;
  /** Places with score > 0, in deck order. */
  candidates: string[];
  /** Highest score, 0 when there is no candidate. */
  topScore: number;
  /** Places holding the top score, in deck order (BR-38). Empty on NO_POSITIVE. */
  tiedTop: string[];
  outcome: ConsensusOutcome;
}

/**
 * @param deckPlaceIds place IDs in immutable Master Deck order (DeckPlace.rank).
 * @param ballots frozen accepted ballots counted at the cutoff.
 */
export function scoreConsensus(
  deckPlaceIds: readonly string[],
  ballots: readonly ScorerBallot[],
): ConsensusResult {
  const tally = new Map<string, number>();
  for (const placeId of deckPlaceIds) tally.set(placeId, 0);

  for (const ballot of ballots) {
    const liked = new Set<string>();
    for (const choice of ballot.choices) {
      // Ignore anything outside the locked deck; each place counts once per ballot.
      if (choice.decision === 'LIKE' && tally.has(choice.placeId)) liked.add(choice.placeId);
    }
    for (const placeId of liked) tally.set(placeId, (tally.get(placeId) ?? 0) + 1);

    // Defensive: a Super Like only counts on a place this voter Liked (Epic 3 already enforces it).
    const superLike = ballot.superLikePlaceId;
    if (superLike !== null && liked.has(superLike)) {
      tally.set(superLike, (tally.get(superLike) ?? 0) + 1);
    }
  }

  const scores: Record<string, number> = Object.fromEntries(tally);
  const scoreOf = (placeId: string): number => tally.get(placeId) ?? 0;

  const candidates = deckPlaceIds.filter((placeId) => scoreOf(placeId) > 0);
  if (candidates.length === 0) {
    return { scores, candidates, topScore: 0, tiedTop: [], outcome: 'NO_POSITIVE' };
  }

  const topScore = Math.max(...candidates.map(scoreOf));
  const tiedTop = candidates.filter((placeId) => scoreOf(placeId) === topScore);
  return {
    scores,
    candidates,
    topScore,
    tiedTop,
    outcome: tiedTop.length === 1 ? 'DIRECT_SCORE' : 'ROULETTE',
  };
}
