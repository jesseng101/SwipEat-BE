import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { drawTieWinner } from './tie.resolver.js';

describe('drawTieWinner (E4-T04)', () => {
  it('returns the candidate at the drawn index of the given (Master Deck) order', () => {
    const tied = ['p-a', 'p-b', 'p-c'];
    expect(drawTieWinner(tied, () => 0)).toEqual({ winnerPlaceId: 'p-a', drawIndex: 0 });
    expect(drawTieWinner(tied, () => 2)).toEqual({ winnerPlaceId: 'p-c', drawIndex: 2 });
  });

  it('asks the random source for an index in [0, n)', () => {
    const calls: [number, number][] = [];
    drawTieWinner(['a', 'b', 'c', 'd'], (min, max) => {
      calls.push([min, max]);
      return 1;
    });
    expect(calls).toEqual([[0, 4]]);
  });

  it('refuses fewer than 2 candidates', () => {
    expect(() => drawTieWinner([])).toThrow(RangeError);
    expect(() => drawTieWinner(['only'])).toThrow(RangeError);
  });

  it('refuses an out-of-range index from the random source', () => {
    expect(() => drawTieWinner(['a', 'b'], () => 2)).toThrow(RangeError);
    expect(() => drawTieWinner(['a', 'b'], () => -1)).toThrow(RangeError);
  });

  it.each([2, 3])('draws uniformly over %i candidates (10,000 draws, within 5 percent)', (n) => {
    const tied = Array.from({ length: n }, (_, i) => `p-${i}`);
    const counts = new Map<string, number>(tied.map((id) => [id, 0]));
    const draws = 10_000;
    for (let i = 0; i < draws; i += 1) {
      const { winnerPlaceId } = drawTieWinner(tied);
      counts.set(winnerPlaceId, counts.get(winnerPlaceId)! + 1);
    }
    for (const count of counts.values()) {
      expect(Math.abs(count / draws - 1 / n)).toBeLessThanOrEqual(0.05);
    }
  });

  it('does not use Math.random', () => {
    const source = readFileSync(new URL('./tie.resolver.ts', import.meta.url), 'utf8');
    expect(source.replace(/\/\/.*$/gm, '')).not.toContain('Math.random');
  });
});
