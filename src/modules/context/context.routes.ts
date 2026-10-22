// src/modules/context/context.routes.ts
// REST routes for EPIC 2 Context Collection (contract §6).

import { Router } from 'express';
import { invalidRoomCode, invalidSession } from '../../common/errors.js';
import { roomCodeSchema } from '../room/room.validation.js';
import { buildContextOptions } from './context.options.js';
import {
  authenticateParticipant,
  cancelContextCollection,
  findActiveRound,
  getContextStatus,
  loadContextState,
  getMyCriteria,
  saveDraftCriteria,
  startContextCollection,
  submitCriteria,
} from './context.service.js';

export const contextRouter = Router();

function extractBearerToken(authHeader: unknown): string | null {
  if (typeof authHeader !== 'string') return null;
  const match = /^Bearer (.+)$/.exec(authHeader);
  return match?.[1] ?? null;
}

function parseRoomCode(value: unknown): string {
  const parsed = roomCodeSchema.safeParse(value);
  if (!parsed.success) throw invalidRoomCode();
  return parsed.data;
}

// ─── §6.1 Context options (public) ──────────────────────────────────────────

contextRouter.get('/context/options', (_req, res) => {
  res.status(200).json(buildContextOptions());
});

// ─── §6.2 Start round (Host only) ───────────────────────────────────────────

contextRouter.post('/rooms/:roomCode/context/start', async (req, res) => {
  const roomCode = parseRoomCode(req.params.roomCode);
  const token = extractBearerToken(req.headers.authorization);
  if (!token) throw invalidSession();

  const { room, participant } = await authenticateParticipant(roomCode, token);
  const { created, state } = await startContextCollection(room, participant);

  res.status(created ? 201 : 200).json(state);
});

// ─── §6.3 Cancel round (Host only) ──────────────────────────────────────────

contextRouter.post('/rooms/:roomCode/context/cancel', async (req, res) => {
  const roomCode = parseRoomCode(req.params.roomCode);
  const token = extractBearerToken(req.headers.authorization);
  if (!token) throw invalidSession();

  const { room, participant } = await authenticateParticipant(roomCode, token);
  await cancelContextCollection(room, participant);

  res.status(204).end();
});

// ─── §6.4 My criteria ───────────────────────────────────────────────────────

contextRouter.get('/rooms/:roomCode/context/criteria/me', async (req, res) => {
  const roomCode = parseRoomCode(req.params.roomCode);
  const token = extractBearerToken(req.headers.authorization);
  if (!token) throw invalidSession();

  const { room, participant } = await authenticateParticipant(roomCode, token);
  const result = await getMyCriteria(room, participant);

  res.status(200).json(result);
});

// ─── §6.5 Save draft criteria ───────────────────────────────────────────────

contextRouter.put('/rooms/:roomCode/context/criteria/me', async (req, res) => {
  const roomCode = parseRoomCode(req.params.roomCode);
  const token = extractBearerToken(req.headers.authorization);
  if (!token) throw invalidSession();

  const { room, participant } = await authenticateParticipant(roomCode, token);
  // Body validation runs in service after state checks (§5.1 step 7)
  const result = await saveDraftCriteria(room, participant, req.body);

  res.status(200).json(result);
});

// ─── §6.6 Submit criteria ───────────────────────────────────────────────────

contextRouter.post('/rooms/:roomCode/context/criteria/me/submit', async (req, res) => {
  const roomCode = parseRoomCode(req.params.roomCode);
  const token = extractBearerToken(req.headers.authorization);
  if (!token) throw invalidSession();

  const { room, participant } = await authenticateParticipant(roomCode, token);
  // Body validation runs in service after state checks (§5.1 step 7)
  const result = await submitCriteria(room, participant, req.body);

  res.status(200).json(result);
});

// ─── §6.7 Group status ──────────────────────────────────────────────────────

contextRouter.get('/rooms/:roomCode/context/status', async (req, res) => {
  const roomCode = parseRoomCode(req.params.roomCode);
  const token = extractBearerToken(req.headers.authorization);
  if (!token) throw invalidSession();

  const { room } = await authenticateParticipant(roomCode, token);
  const status = await getContextStatus(room);

  res.status(200).json(status);
});

// ─── §6.9 Recover EPIC 2 state ──────────────────────────────────────────────

contextRouter.get('/rooms/:roomCode/context/state', async (req, res) => {
  const roomCode = parseRoomCode(req.params.roomCode);
  const token = extractBearerToken(req.headers.authorization);
  if (!token) throw invalidSession();

  const { room, participant } = await authenticateParticipant(roomCode, token);
  const activeRound = await findActiveRound(room.id);
  const state = await loadContextState(room, participant, activeRound);

  res.status(200).json(state);
});
