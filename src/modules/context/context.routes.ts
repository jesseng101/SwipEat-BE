import { Router } from 'express';

import { buildContextOptions } from './context.options.js';

export const contextRouter = Router();

// 6.1 Context options (FR-06…FR-10) – static values, no auth
contextRouter.get('/context/options', (_req, res) => {
  res.status(200).json(buildContextOptions());
});
