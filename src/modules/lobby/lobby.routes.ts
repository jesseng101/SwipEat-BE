// src/modules/lobby/lobby.routes.ts
// §6.4 GET  /rooms/:roomCode/lobby   – authenticated lobby state (SNAPSHOT)
// §6.5 DELETE /rooms/:roomCode/participants/me – leave room (H5)

import { Router } from 'express';

import { invalidRoomCode, invalidSession } from '../../common/errors.js';
import { roomCodeSchema, leaveRoomBodySchema } from '../room/room.validation.js';
import { handleCloseRoom, endSockets } from './lobby.gateway.js';
import { lobbyEvents } from './lobby.events.js';
import { getLobbyState, leaveRoom } from './lobby.service.js';

export const lobbyRouter = Router();

/** Extracts and validates the Bearer token from the Authorization header. */
function extractBearerToken(authHeader: unknown): string | null {
  if (typeof authHeader !== 'string') return null;
  const match = /^Bearer (.+)$/.exec(authHeader);
  return match?.[1] ?? null;
}

/** Trims + upper-cases the `:roomCode` path param; a bad format is INVALID_ROOM_CODE. */
function parseRoomCode(value: unknown): string {
  const parsed = roomCodeSchema.safeParse(value);
  if (!parsed.success) throw invalidRoomCode();
  return parsed.data;
}

// ─── §6.4 Lobby state ────────────────────────────────────────────────────────

lobbyRouter.get('/rooms/:roomCode/lobby', async (req, res) => {
  const roomCode = parseRoomCode(req.params.roomCode);
  const token = extractBearerToken(req.headers.authorization);

  if (!token) {
    throw invalidSession();
  }

  const { state } = await getLobbyState(roomCode, token);
  res.status(200).json(state);
});

// ─── §6.5 Leave room ─────────────────────────────────────────────────────────

lobbyRouter.delete('/rooms/:roomCode/participants/me', async (req, res) => {
  const roomCode = parseRoomCode(req.params.roomCode);
  const token = extractBearerToken(req.headers.authorization);

  if (!token) {
    throw invalidSession();
  }

  // Optional body: only needed when Host passes newHostParticipantId
  const body = leaveRoomBodySchema.parse(req.body ?? {});
  const newHostParticipantId = body?.newHostParticipantId;

  const result = await leaveRoom(roomCode, token, newHostParticipantId);

  // Disconnect all sockets of the leaver and emit session:ended
  endSockets([result.participantId], (socket) => {
    socket.emit('session:ended', { reason: 'LEFT' });
  });

  if (result.roomClosed) {
    // Host left with nobody connected → close the room
    await handleCloseRoom(result.roomId);
  } else {
    // Broadcast the membership change to the room
    await lobbyEvents.stateChanged(result.roomId, {
      type: result.eventType,
      participantId: result.participantId,
      nickname: result.nickname,
      newHostParticipantId: result.newHostParticipantId,
    });
  }

  res.status(204).send();
});
