import { createServer } from 'node:http';

import { createApp } from './app.js';
import { env } from './config/env.js';
import { prisma } from './lib/prisma.js';
import { syncContextOnParticipantChange } from './modules/context/context.service.js';
import { registerParticipantChangeHook } from './modules/lobby/lobby.events.js';
import { notifyVotingEligibilityLost } from './modules/voting/voting.events.js';
import { initSocket, stopExpiryJob } from './modules/lobby/lobby.gateway.js';

// Hook up EPIC 2 context sync on lobby membership changes
registerParticipantChangeHook(syncContextOnParticipantChange);
registerParticipantChangeHook(notifyVotingEligibilityLost);

const app = createApp();
// HTTP server shared between Express and Socket.IO (api-contract §7.1)
const server = createServer(app);

// Attach Socket.IO before listen() (H1+H2)
initSocket(server);

server.listen(env.PORT, () => {
  console.log(`SwipEat API listening on http://localhost:${env.PORT} (${env.NODE_ENV})`);
});

function shutdown(signal: string): void {
  console.log(`${signal} received, shutting down`);
  stopExpiryJob();
  server.close(() => {
    void prisma.$disconnect().finally(() => process.exit(0));
  });
  // Force exit if open connections keep the server alive.
  setTimeout(() => process.exit(1), 10_000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
