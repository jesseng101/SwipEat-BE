import type { NextFunction, Request, Response } from 'express';
import { describe, expect, it, vi } from 'vitest';

import { errorHandler } from './error-handler.js';
import { AppError } from './errors.js';

function run(err: unknown) {
  const json = vi.fn();
  const status = vi.fn(() => ({ json }));
  errorHandler(
    err,
    {} as Request,
    { status, headersSent: false } as unknown as Response,
    vi.fn() as NextFunction,
  );
  return { status, body: json.mock.calls[0]?.[0] as { error: Record<string, unknown> } };
}

describe('errorHandler extra members', () => {
  it('adds extra members to the error object', () => {
    const { status, body } = run(
      new AppError('DECK_MISMATCH', 409, 'msg', [{ field: 'f', rule: 'r' }], {
        acceptedBallot: { id: 1 },
      }),
    );
    expect(status).toHaveBeenCalledWith(409);
    expect(body.error).toMatchObject({
      code: 'DECK_MISMATCH',
      message: 'msg',
      acceptedBallot: { id: 1 },
    });
  });

  it('never lets extra members override code, message or details', () => {
    const { body } = run(
      new AppError('DECK_MISMATCH', 409, 'msg', [{ field: 'f', rule: 'r' }], {
        code: 'EVIL',
        message: 'evil',
        details: [],
      }),
    );
    expect(body.error).toEqual({
      code: 'DECK_MISMATCH',
      message: 'msg',
      details: [{ field: 'f', rule: 'r' }],
    });
  });
});
