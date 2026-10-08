import { Router } from 'express';

import { invalidRoomCode } from '../../common/errors.js';
import { createRoom, getRoomPreview, joinRoom } from './room.service.js';
import { createRoomBodySchema, joinRoomBodySchema, roomCodeSchema } from './room.validation.js';

export const roomRouter = Router();

/** Trims + upper-cases the `:roomCode` path param; a bad format is INVALID_ROOM_CODE. */
function parseRoomCode(value: unknown): string {
  const parsed = roomCodeSchema.safeParse(value);
  if (!parsed.success) throw invalidRoomCode();
  return parsed.data;
}

// 6.1 Create room (UC-01)
roomRouter.post('/rooms', async (req, res) => {
  const body = createRoomBodySchema.parse(req.body);
  res.status(201).json(await createRoom(body));
});

// 6.2 Room preview – Home code input and share link /join/:roomCode
roomRouter.get('/rooms/:roomCode', async (req, res) => {
  const roomCode = parseRoomCode(req.params.roomCode);
  res.status(200).json({ room: await getRoomPreview(roomCode) });
});

// 6.4 Join room (UC-02)
roomRouter.post('/rooms/:roomCode/participants', async (req, res) => {
  const roomCode = parseRoomCode(req.params.roomCode);
  const body = joinRoomBodySchema.parse(req.body);
  res.status(201).json(await joinRoom(roomCode, body));
});
