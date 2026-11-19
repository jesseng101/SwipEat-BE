// src/modules/result/result.routes.ts
// REST routes for EPIC 4 Consensus Resolution (E4-T07).

import { Router } from 'express';
import { invalidSession } from '../../common/errors.js';
import { extractBearerToken, parseRoomCode } from '../../common/http.js';
import { getLatestRoundResult } from './result.service.js';

export const resultRouter = Router();

// ─── §9.1 Strict Result API (E4-T07) ────────────────────────────────────────

resultRouter.get('/rooms/:roomCode/round/result', async (req, res) => {
  const roomCode = parseRoomCode(req.params.roomCode);
  const token = extractBearerToken(req.headers.authorization);
  if (!token) throw invalidSession();

  const result = await getLatestRoundResult(roomCode, token);
  res.status(200).json(result);
});
