import express from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { errorHandler } from '../src/common/error-handler.js';
import { nicknameTaken, roomClosed, roomFull } from '../src/common/errors.js';

/** Same shape as the shared room schemas: custom issues carry `params.rule`. */
const bodySchema = z.object({
  nickname: z.string().superRefine((value, ctx) => {
    if (value.length < 2) {
      ctx.addIssue({ code: 'custom', message: 'Too short.', params: { rule: 'min_length' } });
    }
  }),
  referencePoint: z.object({ lat: z.number().max(90) }),
});

/** Tiny app whose routes throw each kind of error the handler must map. */
function appThrowing(error: () => unknown) {
  const app = express();
  app.use(express.json({ limit: '10kb' }));
  app.post('/boom', () => {
    throw error();
  });
  app.use(errorHandler);
  return app;
}

describe('errorHandler', () => {
  it('AppError → its status and contract body', async () => {
    const res = await request(appThrowing(roomFull)).post('/boom');

    expect(res.status).toBe(409);
    expect(res.body).toEqual({ error: { code: 'ROOM_FULL', message: expect.any(String) } });
  });

  it('AppError with details keeps them', async () => {
    const res = await request(appThrowing(nicknameTaken)).post('/boom');

    expect(res.status).toBe(409);
    expect(res.body.error).toMatchObject({
      code: 'NICKNAME_TAKEN',
      details: [{ field: 'nickname', rule: 'unique' }],
    });
  });

  it('ROOM_CLOSED → 410', async () => {
    const res = await request(appThrowing(roomClosed)).post('/boom');

    expect(res.status).toBe(410);
    expect(res.body.error.code).toBe('ROOM_CLOSED');
  });

  it('ZodError → 400 VALIDATION_ERROR with field paths and rule ids', async () => {
    const res = await request(
      appThrowing(
        () => bodySchema.safeParse({ nickname: 'A', referencePoint: { lat: 200 } }).error,
      ),
    ).post('/boom');

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(res.body.error.details).toEqual([
      { field: 'nickname', rule: 'min_length' },
      { field: 'referencePoint.lat', rule: 'too_big' },
    ]);
  });

  it('body over 10kb → 413', async () => {
    const res = await request(appThrowing(() => new Error('unreachable')))
      .post('/boom')
      .send({ nickname: 'x'.repeat(20_000) });

    expect(res.status).toBe(413);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('unknown error → 500 INTERNAL_ERROR, logged but never leaked', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await request(
      appThrowing(() => new Error('relation "rooms" does not exist at prisma.ts:12')),
    ).post('/boom');

    expect(res.status).toBe(500);
    expect(res.body).toEqual({
      error: { code: 'INTERNAL_ERROR', message: 'Something went wrong. Please try again.' },
    });
    expect(log).toHaveBeenCalledOnce();
    log.mockRestore();
  });
});
