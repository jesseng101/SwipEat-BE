// src/modules/round/abandon/abandon.routes.ts
// Epic 4 T25 (AB#129): Abandon Voting route

import { Router } from 'express';

import { extractBearerToken, parseRoomCode } from '../../../common/http.js';
import { abandonRound } from './abandon.service.js';

export const abandonRouter = Router();

// POST /rooms/:roomCode/round/abandon
abandonRouter.post('/rooms/:roomCode/round/abandon', async (req, res, next) => {
  try {
    const roomCode = parseRoomCode(req.params.roomCode);
    const token = extractBearerToken(req.headers.authorization) ?? undefined;
    const result = await abandonRound(roomCode, token, req.body);
    res.status(result.httpStatus).json(result.body);
  } catch (err) {
    next(err);
  }
});
