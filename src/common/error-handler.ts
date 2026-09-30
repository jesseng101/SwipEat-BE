import type { ErrorRequestHandler, RequestHandler } from 'express';

/**
 * Minimal handlers so every non-2xx response already follows the contract
 * error shape `{ error: { code, message, details? } }` and never leaks a stack
 * trace (NFR-06). B2 extends `errorHandler` with AppError and ZodError.
 */

export const notFoundHandler: RequestHandler = (_req, res) => {
  res.status(404).json({
    error: { code: 'NOT_FOUND', message: 'The requested resource does not exist.' },
  });
};

/** Errors raised by express.json() (malformed JSON, body too large, …). */
function isBodyParserError(err: unknown): boolean {
  return typeof err === 'object' && err !== null && 'type' in err && 'status' in err;
}

export const errorHandler: ErrorRequestHandler = (err, _req, res, next) => {
  if (res.headersSent) {
    next(err);
    return;
  }

  if (isBodyParserError(err)) {
    res.status(400).json({
      error: { code: 'VALIDATION_ERROR', message: 'The request body is not valid JSON.' },
    });
    return;
  }

  console.error(err);
  res.status(500).json({
    error: { code: 'INTERNAL_ERROR', message: 'Something went wrong. Please try again.' },
  });
};
