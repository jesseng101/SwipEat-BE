import cors from 'cors';
import express, { type Express } from 'express';

import { errorHandler, notFoundHandler } from './common/error-handler.js';
import { env } from './config/env.js';
import { contextRouter } from './modules/context/context.routes.js';
import { deckRouter } from './modules/deck/deck.routes.js';
import { healthRouter } from './modules/health/health.routes.js';
import { lobbyRouter } from './modules/lobby/lobby.routes.js';
import { rematchRouter } from './modules/rematch/rematch.routes.js';
import { roomRouter } from './modules/room/room.routes.js';
import { resultRouter } from './modules/result/result.routes.js';
import { abandonRouter } from './modules/round/abandon/abandon.routes.js';
import { forceFinishRouter } from './modules/round/force-finish/force-finish.routes.js';
import { votingRouter } from './modules/voting/voting.routes.js';

/**
 * Builds the Express app without listening, so tests (Supertest) and
 * server.ts (HTTP + Socket.IO) can share the same instance.
 */
export function createApp(): Express {
  const app = express();

  app.disable('x-powered-by');
  app.use(cors({ origin: env.FRONTEND_URL }));
  // Every request body in the contract is a few hundred bytes at most.
  app.use(express.json({ limit: '10kb' }));

  const api = express.Router();
  api.use(healthRouter);
  api.use(contextRouter);
  api.use(deckRouter);
  api.use(roomRouter);
  api.use(lobbyRouter);
  api.use(votingRouter);
  api.use(rematchRouter);
  api.use(resultRouter);
  api.use(abandonRouter);
  api.use(forceFinishRouter);
  app.use('/api/v1', api);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
