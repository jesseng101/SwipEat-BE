// E4-T04: Roulette draw among the places tied on the highest positive score (BR-09, NFR-03).
// The input is already in Master Deck order (BR-38); drawIndex refers to that order. The draw
// is the only randomness in Epic 4 and it uses crypto.randomInt, never Math.random.

import { randomInt } from 'node:crypto';

export interface TieDraw {
  winnerPlaceId: string;
  drawIndex: number;
}

/** Same signature as crypto.randomInt(min, max); injectable so other tests stay deterministic. */
export type RandomInt = (min: number, max: number) => number;

export function drawTieWinner(
  tiedTop: readonly string[],
  random: RandomInt = (min, max) => randomInt(min, max),
): TieDraw {
  if (tiedTop.length < 2) {
    throw new RangeError('A tie draw needs at least 2 candidates.');
  }
  const drawIndex = random(0, tiedTop.length);
  if (!Number.isInteger(drawIndex) || drawIndex < 0 || drawIndex >= tiedTop.length) {
    throw new RangeError('The random source returned an index outside the candidate list.');
  }
  return { winnerPlaceId: tiedTop[drawIndex]!, drawIndex };
}
