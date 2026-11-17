// src/modules/rematch/rematch.routes.ts
// REST routes for Epic 4 Rematch (E4-T11 & E4-T12).

import { Router } from 'express';

import { extractBearerToken } from '../../common/http.js';
import { declineRematchRequest, requestRematch, startRematch } from './rematch.service.js';

export const rematchRouter = Router();

// ─── E4-T11: Request rematch (any current room member) ──────────────────────

rematchRouter.post('/rooms/:roomCode/rematch/request', async (req, res, next) => {
  try {
    const token = extractBearerToken(req.headers.authorization);
    const { httpStatus, body } = await requestRematch(req.params.roomCode, token);
    res.status(httpStatus).json(body);
  } catch (err) {
    next(err);
  }
});

// ─── E4-T11: Decline rematch request (current Host only) ────────────────────

rematchRouter.post('/rooms/:roomCode/rematch/request/decline', async (req, res, next) => {
  try {
    const token = extractBearerToken(req.headers.authorization);
    const { httpStatus, body } = await declineRematchRequest(req.params.roomCode, token);
    res.status(httpStatus).json(body);
  } catch (err) {
    next(err);
  }
});

// ─── E4-T12: Start rematch (current Host only) ──────────────────────────────

rematchRouter.post('/rooms/:roomCode/rematch/start', async (req, res, next) => {
  try {
    const token = extractBearerToken(req.headers.authorization);
    const { httpStatus, state } = await startRematch(req.params.roomCode, token, req.body);
    res.status(httpStatus).json(state);
  } catch (err) {
    next(err);
  }
});
