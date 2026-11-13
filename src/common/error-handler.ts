import type { ErrorRequestHandler, RequestHandler } from 'express';
import { ZodError } from 'zod';

import { AppError, type ErrorDetail } from './errors.js';

/**
 * Every non-2xx response follows the contract shape
 * `{ error: { code, message, details? } }` and never leaks a stack trace,
 * SQL or Prisma message (NFR-06).
 */

export const notFoundHandler: RequestHandler = (_req, res) => {
  res.status(404).json({
    error: { code: 'NOT_FOUND', message: 'The requested resource does not exist.' },
  });
};

/** Errors raised by express.json() (malformed JSON, body too large, …). */
function isBodyParserError(err: unknown): err is { type: string; status: number } {
  return typeof err === 'object' && err !== null && 'type' in err && 'status' in err;
}

/** `params.rule` from the shared validation schemas, else the Zod issue code. */
function toDetails(error: ZodError): ErrorDetail[] {
  return error.issues.map((issue) => {
    const params = 'params' in issue ? (issue.params as { rule?: unknown } | undefined) : undefined;
    return {
      field: issue.path.join('.'),
      rule: typeof params?.rule === 'string' ? params.rule : issue.code,
    };
  });
}

export const errorHandler: ErrorRequestHandler = (err, _req, res, next) => {
  if (res.headersSent) {
    next(err);
    return;
  }

  if (err instanceof AppError) {
    res.status(err.httpStatus).json({
      error: {
        // Extra members first, so they can never override the standard fields.
        ...err.extra,
        code: err.code,
        message: err.message,
        ...(err.details && { details: err.details }),
      },
    });
    return;
  }

  if (err instanceof ZodError) {
    res.status(400).json({
      error: {
        code: 'VALIDATION_ERROR',
        message: err.issues[0]?.message ?? 'Some fields are invalid.',
        details: toDetails(err),
      },
    });
    return;
  }

  if (isBodyParserError(err)) {
    const tooLarge = err.type === 'entity.too.large';
    res.status(tooLarge ? 413 : 400).json({
      error: {
        code: 'VALIDATION_ERROR',
        message: tooLarge
          ? 'The request body is too large.'
          : 'The request body is not valid JSON.',
      },
    });
    return;
  }

  console.error(err);
  res.status(500).json({
    error: { code: 'INTERNAL_ERROR', message: 'Something went wrong. Please try again.' },
  });
};
