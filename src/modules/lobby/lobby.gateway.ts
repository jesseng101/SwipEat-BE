// src/modules/lobby/lobby.gateway.ts
// H1: Socket.IO auth middleware — token → SHA-256 hash → sessionTokenHash lookup.
// H2: connection handler — SNAPSHOT on connect, lobby:sync event.
// H4/H6/H7 (multi-tab, host promotion, expiry job) are deferred to the next PR.

import type { Server as HTTPServer } from 'node:http';

import type { Socket as IOSocket } from 'socket.io';
import { Server } from 'socket.io';

import { env } from '../../config/env.js';
import { hashToken } from '../../lib/crypto.js';
import { prisma } from '../../lib/prisma.js';
import { assertRoomAvailable } from '../room/room.availability.js';
import { invalidSession } from '../../common/errors.js';
import { buildLobbyState } from './lobby.service.js';
import type {
  ClientToServerEvents,
  LobbyStateDto,
  ServerToClientEvents,
  SocketData,
} from './lobby.types.js';

type AppServer = Server<
  ClientToServerEvents,
  ServerToClientEvents,
  Record<string, never>,
  SocketData
>;

type AppSocket = IOSocket<
  ClientToServerEvents,
  ServerToClientEvents,
  Record<string, never>,
  SocketData
>;

// ─── Auth middleware (H1) ─────────────────────────────────────────────────────

/**
 * Validates the bearer token sent in Socket.IO handshake auth.
 * Client must connect with: io(URL, { auth: { token: participantToken } })
 * Matches api-contract §authentication (H1 findByToken).
 */
function makeAuthMiddleware(io: AppServer) {
  io.use(async (socket: AppSocket, next: (err?: Error) => void) => {
    try {
      const auth = socket.handshake.auth as { token?: string };

      if (!auth.token) {
        const err = new Error('Missing session token.');
        (err as NodeJS.ErrnoException & { data: unknown }).data = {
          error: { code: 'INVALID_SESSION', message: 'Missing session token.' },
        };
        return next(err);
      }

      const tokenHash = hashToken(auth.token);

      const participant = await prisma.participant.findUnique({
        where: { sessionTokenHash: tokenHash },
        include: { room: true },
      });

      if (!participant) {
        const appErr = invalidSession();
        const err = new Error(appErr.message);
        (err as NodeJS.ErrnoException & { data: unknown }).data = {
          error: { code: appErr.code, message: appErr.message },
        };
        return next(err);
      }

      // assertRoomAvailable throws roomClosed() or roomExpired() if the room is unavailable.
      // We convert the AppError into the Socket.IO connect_error shape.
      try {
        assertRoomAvailable(participant.room);
      } catch (appErr: unknown) {
        const { code, message } = appErr as { code: string; message: string };
        const socketErr = new Error(message);
        (socketErr as NodeJS.ErrnoException & { data: unknown }).data = {
          error: { code, message },
        };
        return next(socketErr);
      }

      socket.data.participantId = participant.id;
      socket.data.roomId = participant.roomId;
      socket.data.roomCode = participant.room.roomCode;
      socket.data.connectionStatus = participant.connectionStatus;

      next();
    } catch (err) {
      console.error('[socket] Auth middleware error:', err);
      next(new Error('Internal server error'));
    }
  });
}

// ─── Connection handler (H2) ──────────────────────────────────────────────────

function registerConnectionHandler(io: AppServer) {
  io.on('connection', async (socket: AppSocket) => {
    const { participantId, roomId, roomCode } = socket.data;

    // Join the Socket.IO room channel (api-contract §7.1 step 5)
    await socket.join(`room:${roomId}`);

    // Send SNAPSHOT only to this socket (api-contract §7.1 step 6)
    const snapshot: LobbyStateDto = await buildLobbyState(roomId, 'SNAPSHOT');
    socket.emit('lobby:state', snapshot);

    // Bump lastSeenAt (non-fatal)
    await prisma.participant
      .update({ where: { id: participantId }, data: { lastSeenAt: new Date() } })
      .catch(() => undefined);

    console.log(`[socket] Connected: room=${roomCode} participant=${participantId}`);

    // lobby:sync — force resync on demand (api-contract §7.3)
    socket.on('lobby:sync', async (_payload: Record<string, never>, ack: (state: LobbyStateDto) => void) => {
      try {
        ack(await buildLobbyState(roomId, 'SNAPSHOT'));
      } catch (err) {
        console.error('[socket] lobby:sync error:', err);
      }
    });

    // disconnect — H4 (grace period + multi-tab) deferred to next PR
    socket.on('disconnect', (reason: string) => {
      console.log(`[socket] Disconnected: participant=${participantId} reason=${reason}`);
    });
  });
}

// ─── Entry point ─────────────────────────────────────────────────────────────

/**
 * Attaches a Socket.IO server to the HTTP server and registers H1+H2 handlers.
 * H4 (grace period), H6 (host promotion), H7 (expiry job) will be added in the next PR.
 */
export function initSocket(httpServer: HTTPServer): AppServer {
  const io: AppServer = new Server(httpServer, {
    cors: { origin: env.FRONTEND_URL },
  });

  makeAuthMiddleware(io);
  registerConnectionHandler(io);

  return io;
}
