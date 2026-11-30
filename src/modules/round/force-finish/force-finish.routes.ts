// src/modules/round/force-finish/force-finish.routes.ts
// Epic 4 T10 (AB#130): Force Finish route

import { Router } from 'express';

import { extractBearerToken, parseRoomCode } from '../../../common/http.js';
import { forceFinishRound } from './force-finish.service.js';

export const forceFinishRouter = Router();

// POST /rooms/:roomCode/round/force-finish
forceFinishRouter.post('/rooms/:roomCode/round/force-finish', async (req, res, next) => {
  try {
    const roomCode = parseRoomCode(req.params.roomCode);
    const token = extractBearerToken(req.headers.authorization) ?? undefined;
    const result = await forceFinishRound(roomCode, token, req.body);
    res.status(result.httpStatus).json(result.body);
  } catch (err) {
    next(err);
  }
});
