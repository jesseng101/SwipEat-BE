import request from 'supertest';
import { describe, expect, it } from 'vitest';

import { createApp } from '../src/app.js';

const app = createApp();

describe('GET /api/v1/health', () => {
  it('returns 200 with status ok', async () => {
    const res = await request(app).get('/api/v1/health');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok' });
  });

  it('allows the configured FRONTEND_URL via CORS', async () => {
    const res = await request(app)
      .get('/api/v1/health')
      .set('Origin', process.env.FRONTEND_URL as string);

    expect(res.headers['access-control-allow-origin']).toBe(process.env.FRONTEND_URL);
  });
});
