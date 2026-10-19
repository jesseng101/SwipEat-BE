import request from 'supertest';
import { describe, expect, it } from 'vitest';

import { createApp } from '../src/app.js';

const app = createApp();

describe('GET /api/v1/context/options', () => {
  it('returns the supported values and limits without authentication', async () => {
    const res = await request(app).get('/api/v1/context/options');

    expect(res.status).toBe(200);
    expect(res.body.radiusKm).toEqual([
      { value: 1, label: '1 km' },
      { value: 3, label: '3 km' },
      { value: 5, label: '5 km' },
      { value: 10, label: '10 km' },
      { value: 15, label: '15 km' },
    ]);
    expect(res.body.budget.map((o: { value: string }) => o.value)).toEqual([
      'NO_PREFERENCE',
      'BUDGET',
      'MODERATE',
      'PREMIUM',
    ]);
    expect(res.body.maxDeckSize).toBe(20);
    expect(res.body.minParticipants).toBe(3);
    expect(res.body.minSubmissions).toBe(3);
  });

  it('lists cuisines with NO_PREFERENCE first and the 11 supported cuisines after it', async () => {
    const res = await request(app).get('/api/v1/context/options');
    const values = res.body.cuisines.map((o: { value: string }) => o.value);

    expect(values[0]).toBe('NO_PREFERENCE');
    expect(values).toHaveLength(12);
    expect(values).toContain('CAFE_DESSERT');
    expect(res.body.cuisines.at(-1)).toEqual({ value: 'CAFE_DESSERT', label: 'Café & Dessert' });
  });

  it('has no NO_PREFERENCE or "none" value for dietary and allergies', async () => {
    const res = await request(app).get('/api/v1/context/options');

    expect(res.body.dietary.map((o: { value: string }) => o.value)).toEqual([
      'VEGETARIAN',
      'VEGAN',
      'HALAL',
      'GLUTEN_FREE',
    ]);
    expect(res.body.allergies).toHaveLength(9);
    expect(res.body.allergies.map((o: { value: string }) => o.value)).not.toContain('NONE');
  });

  it('gives every option a non-empty label', async () => {
    const res = await request(app).get('/api/v1/context/options');
    const groups = ['radiusKm', 'budget', 'cuisines', 'dietary', 'allergies'] as const;

    for (const group of groups) {
      for (const option of res.body[group]) expect(option.label.length).toBeGreaterThan(0);
    }
  });

  it('is served under the CORS policy of the other endpoints', async () => {
    const res = await request(app)
      .get('/api/v1/context/options')
      .set('Origin', process.env.FRONTEND_URL as string);

    expect(res.headers['access-control-allow-origin']).toBe(process.env.FRONTEND_URL);
  });
});
