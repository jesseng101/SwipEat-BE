// src/modules/context/context.options.test.ts
// Unit tests for GET /context/options (contract §6.1).

import { describe, expect, it } from 'vitest';
import { buildContextOptions } from './context.options.js';

describe('buildContextOptions', () => {
  it('returns all required option sets and constraints', () => {
    const options = buildContextOptions();

    expect(options.radiusKm.map((r) => r.value)).toEqual([1, 3, 5, 10, 15]);
    expect(options.budget[0]!.value).toBe('NO_PREFERENCE');
    expect(options.cuisines[0]!.value).toBe('NO_PREFERENCE');

    expect(options.dietary.map((d) => d.value)).toEqual([
      'VEGETARIAN',
      'VEGAN',
      'HALAL',
      'GLUTEN_FREE',
    ]);
    expect(options.allergies.length).toBe(9);

    expect(options.maxDeckSize).toBe(20);
    expect(options.minParticipants).toBe(3);
    expect(options.minSubmissions).toBe(3);
  });
});
