// Production wiring for finalizeRound: Thy's pure scorer (E4-T03) and the crypto tie draw (E4-T04).

import type { FinalizationDeps } from './finalization.service.js';
import { scoreConsensus } from './consensus.scorer.js';
import { drawTieWinner } from './tie.resolver.js';

export const defaultFinalizationDeps: FinalizationDeps = {
  score(deckPlaceIds, ballots) {
    const scored = scoreConsensus(deckPlaceIds, [...ballots]);
    return { scores: scored.scores, tiedTop: scored.tiedTop, outcome: scored.outcome };
  },
  draw: (tiedTop) => drawTieWinner(tiedTop),
};
