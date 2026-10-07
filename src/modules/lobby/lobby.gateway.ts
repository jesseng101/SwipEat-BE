// src/modules/lobby/lobby.gateway.ts
// H1: Socket.IO auth middleware — token → SHA-256 hash → sessionTokenHash lookup.
// H2: connection handler — SNAPSHOT on connect, lobby:sync event.
// H4: multi-tab support via ConnectionRegistry; disconnect → grace period.
// H6: reconnect → cancel timer, PARTICIPANT_RECONNECTED; Host timeout → §7.5.
// H7: expiry job (§7.7) and close-room helper (§7.6).

import type { Server as HTTPServer } from 'node:http';

import type { Socket as IOSocket } from 'socket.io';
import { Server } from 'socket.io';

import { env } from '../../config/env.js';
import { hashToken } from '../../lib/crypto.js';
import { prisma } from '../../lib/prisma.js';
import { invalidSession } from '../../common/errors.js';
import { ENDED_ROOM_RETENTION_DAYS } from '../../config/constants.js';
import { assertRoomAvailable } from '../room/room.availability.js';
import { ConnectionRegistry } from './connection-registry.js';
import { GraceTimerManager } from './grace-timer.js';
import { lobbyEvents } from './lobby.events.js';
import {
  buildLobbyState,
  closeRoom,
  deleteOldRooms,
  expireRooms,
  markConnected,
  markDisconnected,
  onGuestTimeout,
  onHostTimeout,
} from './lobby.service.js';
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

// ─── Shared singletons (H4, H6) ───────────────────────────────────────────────

export const registry = new ConnectionRegistry();
export const graceTimers = new GraceTimerManager();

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
 * Exported so it can be unit-tested independently.
 */
export async function authenticate(socket: AppSocket, next: (err?: Error) => void): Promise<void> {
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
    // Use a fixed, user-safe message so internal details don't leak (NFR-06).
    next(toSocketError('INTERNAL_ERROR', 'Something went wrong. Please try again.'));
  }
}

function makeAuthMiddleware(io: AppServer) {
  io.use((socket: AppSocket, next: (err?: Error) => void) => {
    void authenticate(socket, next);
  });
}

// ─── Helpers: close & expire (H7) ────────────────────────────────────────────

export function endSockets(participantIds: string[], notify?: (s: AppSocket) => void) {
  for (const pid of participantIds) {
    for (const sid of registry.removeParticipant(pid)) {
      const s = ioInstance?.sockets.sockets.get(sid);
      if (!s) continue;
      s.data.endedByServer = true;
      notify?.(s);
      s.disconnect(true);
    }
  }
}

/**
 * Closes a room: updates DB, cancels grace timers, emits room:closed,
 * disconnects all sockets. Called by Leave (§6.5) and Host timeout (§7.5).
 */
export async function handleCloseRoom(roomId: string): Promise<void> {
  try {
    const { roomCode, participantIds } = await closeRoom(roomId);
    graceTimers.cancelAll(participantIds);
    ioInstance?.to(`room:${roomId}`).emit('room:closed', { roomCode });
    endSockets(participantIds);
    console.log(`[socket] Room ${roomCode} closed`);
  } catch (err) {
    console.error(`[socket] handleCloseRoom failed for room ${roomId}:`, err);
  }
}

// ─── Connection handler (H2 + H4 + H6) ──────────────────────────────────────

function registerConnectionHandler(io: AppServer) {
  io.on('connection', (socket: AppSocket) => {
    const { participantId, roomId, roomCode } = socket.data;

    // ── Register this socket (H4 multi-tab) ──────────────────────────────────
    registry.add(participantId, socket.id);

    // ── H6: If participant was in GRACE_PERIOD → reconnect ────────────────────
    if (socket.data.connectionStatus === 'GRACE_PERIOD') {
      graceTimers.cancel(participantId);
      void (async () => {
        const result = await markConnected(participantId);
        if (result) {
          await lobbyEvents.stateChanged(result.roomId, {
            type: 'PARTICIPANT_RECONNECTED',
            participantId,
            nickname: result.nickname,
          });
        }
      })();
    }

    // ── Register event listeners FIRST (synchronous) ─────────────────────────
    // lobby:sync — force resync on demand (api-contract §7.3).
    socket.on(
      'lobby:sync',
      (
        _payload: Record<string, never>,
        ack:
          | ((state: LobbyStateDto | { error: { code: string; message: string } }) => void)
          | undefined,
      ) => {
        if (typeof ack !== 'function') return;

        void buildLobbyState(roomId, 'SNAPSHOT')
          .then((state) => ack(state))
          .catch((err) => {
            console.error('[socket] lobby:sync error:', err);
            (ack as (v: unknown) => void)({
              error: { code: 'INTERNAL_ERROR', message: 'Something went wrong. Please try again.' },
            });
          });
      },
    );

    // ── Disconnect handler (H4 + H6) ─────────────────────────────────────────
    socket.on('disconnect', (reason: string) => {
      if (socket.data.endedByServer) return; // closed by the server: no grace period

      const remainingSockets = registry.remove(participantId, socket.id);
      console.log(
        `[socket] Disconnected: participant=${participantId} reason=${reason} remaining=${remainingSockets}`,
      );

      // Multi-tab (H4): if other tabs are still open, nothing changes
      if (remainingSockets > 0) return;

      // Last socket gone → start grace period (H6)
      void (async () => {
        const result = await markDisconnected(participantId);
        if (!result) return; // Already left (via REST) — no grace period needed

        if (registry.socketsOf(participantId).length > 0) {
          await markConnected(participantId);
          return;
        }

        await lobbyEvents.stateChanged(result.roomId, {
          type: 'PARTICIPANT_DISCONNECTED',
          participantId,
          nickname: result.nickname,
        });

        if (registry.socketsOf(participantId).length > 0) {
          const res2 = await markConnected(participantId);
          if (res2) {
            await lobbyEvents.stateChanged(res2.roomId, {
              type: 'PARTICIPANT_RECONNECTED',
              participantId,
              nickname: res2.nickname,
            });
          }
          return;
        }

        const gracePeriodMs = env.GRACE_PERIOD_SECONDS * 1000;

        // Determine grace timer handler based on role
        const participant = await prisma.participant.findUnique({
          where: { id: participantId },
          select: { role: true },
        });
        if (!participant) return; // Already gone

        if (registry.socketsOf(participantId).length > 0) {
          const res3 = await markConnected(participantId);
          if (res3) {
            await lobbyEvents.stateChanged(res3.roomId, {
              type: 'PARTICIPANT_RECONNECTED',
              participantId,
              nickname: res3.nickname,
            });
          }
          return;
        }

        const isHost = participant.role === 'HOST';

        graceTimers.start(participantId, gracePeriodMs, async () => {
          if (registry.socketsOf(participantId).length > 0) return; // Reconnected before timer fires

          if (isHost) {
            // §7.5 Host timeout
            const timeoutResult = await onHostTimeout(participantId);
            if (!timeoutResult) return;

            if (timeoutResult.roomClosed) {
              await handleCloseRoom(timeoutResult.roomId);
            } else {
              await lobbyEvents.stateChanged(timeoutResult.roomId, {
                type: 'HOST_CHANGED',
                participantId,
                nickname: timeoutResult.oldHostNickname,
                newHostParticipantId: timeoutResult.newHostId,
              });
            }
          } else {
            // Guest timeout
            const timeoutResult = await onGuestTimeout(participantId);
            if (!timeoutResult) return;

            await lobbyEvents.stateChanged(timeoutResult.roomId, {
              type: 'PARTICIPANT_TIMED_OUT',
              participantId,
              nickname: timeoutResult.nickname,
            });
          }
        });
      })();
    });

    // ── Async setup: join room channel, send initial SNAPSHOT, bump lastSeenAt ─
    void (async () => {
      try {
        await socket.join(`room:${roomId}`);

        const snapshot: LobbyStateDto = await buildLobbyState(roomId, 'SNAPSHOT');
        socket.emit('lobby:state', snapshot);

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

// ─── Expiry job (§7.7, H7) ───────────────────────────────────────────────────

let expiryIntervalHandle: NodeJS.Timeout | null = null;

export async function runExpiryJob(): Promise<void> {
  try {
    const expired = await expireRooms();
    for (const room of expired) {
      console.log(`[expiry] Room ${room.roomCode} expired`);
      // Cancel grace timers for all participants in this room
      const participants = await prisma.participant.findMany({
        where: { roomId: room.id },
        select: { id: true },
      });
      const participantIds = participants.map((p) => p.id);
      graceTimers.cancelAll(participantIds);

      ioInstance?.to(`room:${room.id}`).emit('room:expired', { roomCode: room.roomCode });
      endSockets(participantIds);
    }

    // Cleanup old EXPIRED/CLOSED rooms (NFR-05)
    const deleted = await deleteOldRooms();
    if (deleted > 0) {
      console.log(`[expiry] Deleted ${deleted} old rooms (>${ENDED_ROOM_RETENTION_DAYS} days)`);
    }
  } catch (err) {
    console.error('[expiry] Job failed:', err);
  }
}

function startExpiryJob(): void {
  // Parse EXPIRY_JOB_CRON ('* * * * *' = every minute) → 60 000 ms interval.
  // For simplicity we use setInterval(60s) which matches the cron spec.
  // A full cron library can replace this if the schedule ever changes.
  const MS = 60_000;
  expiryIntervalHandle = setInterval(() => {
    void runExpiryJob();
  }, MS);
  // Unref so the timer doesn't keep the process alive during graceful shutdown.
  expiryIntervalHandle.unref();
  console.log('[expiry] Job scheduled every 60 s');
}

// ─── Bootstrap (H4 + H6): restore grace timers after restart ─────────────────

/**
 * On startup, participants whose disconnectedAt is older than GRACE_PERIOD_SECONDS
 * are timed out immediately; the rest get a timer for the remaining time.
 * (api-contract §7.4: "On start-up, participants whose disconnectedAt is older than
 *  60 s are processed as timed out; the rest get a timer for the remaining time.")
 */
async function bootstrapGraceTimers(): Promise<void> {
  const gracePeriodMs = env.GRACE_PERIOD_SECONDS * 1000;
  const disconnected = await prisma.participant.findMany({
    where: { connectionStatus: 'GRACE_PERIOD' },
    select: { id: true, role: true, disconnectedAt: true },
  });

  for (const participant of disconnected) {
    const elapsed = participant.disconnectedAt
      ? Date.now() - participant.disconnectedAt.getTime()
      : gracePeriodMs;

    const remaining = Math.max(0, gracePeriodMs - elapsed);
    const isHost = participant.role === 'HOST';

    graceTimers.start(participant.id, remaining, async () => {
      if (isHost) {
        const result = await onHostTimeout(participant.id);
        if (!result) return;
        if (result.roomClosed) {
          await handleCloseRoom(result.roomId);
        } else {
          await lobbyEvents.stateChanged(result.roomId, {
            type: 'HOST_CHANGED',
            participantId: participant.id,
            nickname: result.oldHostNickname,
            newHostParticipantId: result.newHostId,
          });
        }
      } else {
        const result = await onGuestTimeout(participant.id);
        if (!result) return;
        await lobbyEvents.stateChanged(result.roomId, {
          type: 'PARTICIPANT_TIMED_OUT',
          participantId: participant.id,
          nickname: result.nickname,
        });
      }
    });
  }

  if (disconnected.length > 0) {
    console.log(`[bootstrap] Restored ${disconnected.length} grace timer(s)`);
  }
}

// ─── Entry point ─────────────────────────────────────────────────────────────

/**
 * Attaches a Socket.IO server to the HTTP server and registers all handlers.
 * H1 (auth), H2 (snapshot), H4 (multi-tab), H6 (reconnect + grace),
 * H7 (expiry job + close room).
 */
export function initSocket(httpServer: HTTPServer): AppServer {
  const io: AppServer = new Server(httpServer, {
    cors: { origin: env.FRONTEND_URL },
  });

  ioInstance = io;

  makeAuthMiddleware(io);
  registerConnectionHandler(io);

  // Bootstrap grace timers from DB (survive restarts)
  void bootstrapGraceTimers().catch((err) => {
    console.error('[bootstrap] Failed to restore grace timers:', err);
  });

  // Start expiry job (§7.7)
  startExpiryJob();

  return io;
}

/** Exported for graceful shutdown (server.ts) */
export function stopExpiryJob(): void {
  if (expiryIntervalHandle) {
    clearInterval(expiryIntervalHandle);
    expiryIntervalHandle = null;
  }
}
