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
import { invalidSession } from '../../common/errors.js';
import { assertRoomAvailable } from '../room/room.availability.js';
import { buildLobbyState } from './lobby.service.js';
import type {
  ClientToServerEvents,
  LobbyStateDto,
  ServerToClientEvents,
  SocketData,
} from './lobby.types.js';

export type AppServer = Server<
  ClientToServerEvents,
  ServerToClientEvents,
  Record<string, never>,
  SocketData
>;

let ioInstance: AppServer | null = null;

export function getIo(): AppServer {
  if (!ioInstance) {
    throw new Error('Socket.IO server is not initialized');
  }
  return ioInstance;
}

type AppSocket = IOSocket<
  ClientToServerEvents,
  ServerToClientEvents,
  Record<string, never>,
  SocketData
>;

// ─── Auth middleware helper ───────────────────────────────────────────────────

/**
 * Builds a Socket.IO connect_error with a structured { error: { code, message } }
 * payload that the FE can read from `err.data`. Avoids repeating the cast pattern.
 */
export function toSocketError(code: string, message: string): Error {
  const err = new Error(message);
  (err as NodeJS.ErrnoException & { data: unknown }).data = {
    error: { code, message },
  };
  return err;
}

// ─── Auth middleware (H1) ─────────────────────────────────────────────────────

/**
 * Validates the bearer token sent in Socket.IO handshake auth.
 * Client must connect with: io(URL, { auth: { token: participantToken } })
 * Matches api-contract §authentication (H1 findByToken).
 *
 * Exported so it can be unit-tested independently (#3).
 */
export async function authenticate(
  socket: AppSocket,
  next: (err?: Error) => void,
): Promise<void> {
  try {
    const auth = socket.handshake.auth as { token?: unknown };

    if (!auth.token || typeof auth.token !== 'string') {
      return next(toSocketError('INVALID_SESSION', 'Missing session token.'));
    }

    const tokenHash = hashToken(auth.token);

    const participant = await prisma.participant.findUnique({
      where: { sessionTokenHash: tokenHash },
      include: { room: true },
    });

    if (!participant) {
      const appErr = invalidSession();
      return next(toSocketError(appErr.code, appErr.message));
    }

    // assertRoomAvailable throws roomClosed() or roomExpired() if the room is unavailable.
    // We convert the AppError into the Socket.IO connect_error shape.
    try {
      assertRoomAvailable(participant.room);
    } catch (appErr: unknown) {
      const { code, message } = appErr as { code: string; message: string };
      return next(toSocketError(code, message));
    }

    socket.data.participantId = participant.id;
    socket.data.roomId = participant.roomId;
    socket.data.roomCode = participant.room.roomCode;
    socket.data.connectionStatus = participant.connectionStatus;

    next();
  } catch (err) {
    console.error('[socket] Auth middleware error:', err);
    // Include structured error data so the FE can read the code (non-blocking fix).
    // Use a fixed, user-safe message so internal details don't leak (NFR-06).
    next(toSocketError('INTERNAL_ERROR', 'Something went wrong. Please try again.'));
  }
}

function makeAuthMiddleware(io: AppServer) {
  io.use((socket: AppSocket, next: (err?: Error) => void) => {
    void authenticate(socket, next);
  });
}

// ─── Connection handler (H2) ──────────────────────────────────────────────────

function registerConnectionHandler(io: AppServer) {
  // NOTE: the handler is NOT async — listeners are registered synchronously so
  // they are available immediately (e.g. lobby:sync fired right on connect).\
  // The async setup (join room, build snapshot, bump lastSeenAt) runs in a
  // self-executing async block that is explicitly caught so a failed query never
  // becomes an unhandled rejection that crashes the Node process.
  io.on('connection', (socket: AppSocket) => {
    const { participantId, roomId, roomCode } = socket.data;

    // ── Register event listeners FIRST (synchronous) ─────────────────────────
    // lobby:sync — force resync on demand (api-contract §7.3).
    // Registered before the async setup so clients that emit lobby:sync
    // immediately on connect (e.g. F7 reconnect) always get an ack.
    socket.on(
      'lobby:sync',
      (
        _payload: Record<string, never>,
        ack: ((state: LobbyStateDto) => void) | undefined,
      ) => {
        // Guard: client may emit without a callback (e.g. fire-and-forget).
        if (typeof ack !== 'function') return;

        void buildLobbyState(roomId, 'SNAPSHOT')
          .then((state) => ack(state))
          .catch((err) => {
            console.error('[socket] lobby:sync error:', err);
            // Ack with a structured error so the client isn't left hanging.
            // Cast needed because the typed ack only accepts LobbyStateDto.
            (ack as (v: unknown) => void)({
              error: { code: 'INTERNAL_ERROR', message: 'Something went wrong. Please try again.' },
            });
          });
      },
    );

    // disconnect — H4 (grace period + multi-tab) deferred to next PR
    socket.on('disconnect', (reason: string) => {
      console.log(`[socket] Disconnected: participant=${participantId} reason=${reason}`);
    });

    // ── Async setup: join room channel, send initial SNAPSHOT, bump lastSeenAt ─
    void (async () => {
      try {
        // Join the Socket.IO room channel (api-contract §7.1 step 5)
        await socket.join(`room:${roomId}`);

        // Send SNAPSHOT only to this socket (api-contract §7.1 step 6)
        const snapshot: LobbyStateDto = await buildLobbyState(roomId, 'SNAPSHOT');
        socket.emit('lobby:state', snapshot);

        // Bump lastSeenAt (non-fatal if it fails)
        await prisma.participant
          .update({ where: { id: participantId }, data: { lastSeenAt: new Date() } })
          .catch(() => undefined);

        console.log(`[socket] Connected: room=${roomCode} participant=${participantId}`);
      } catch (err) {
        console.error('[socket] Connection setup error:', err);
        socket.disconnect(true);
      }
    })();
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

  ioInstance = io;

  makeAuthMiddleware(io);
  registerConnectionHandler(io);

  return io;
}
