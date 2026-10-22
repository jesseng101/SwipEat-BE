// src/modules/deck/deck.routes.ts
// POST /rooms/:roomCode/deck/generate (6.8) and GET /rooms/:roomCode/deck (6.10).

import { Router } from 'express';

import {
  contextNotStarted,
  deckNotFound,
  invalidRoomCode,
  invalidSession,
  notInCurrentRound,
} from '../../common/errors.js';
import { prisma } from '../../lib/prisma.js';
import { toMasterDeckDto } from '../context/context.mapper.js';
import { authenticateParticipant, findActiveRound } from '../context/context.service.js';
import { roomCodeSchema } from '../room/room.validation.js';
import { createDeckNotifier } from './deck.events.js';
import { generateDeck } from './deck.service.js';
import { prismaDeckStore } from './deck.store.prisma.js';

export const deckRouter = Router();

function bearer(header: unknown): string {
  const match = typeof header === 'string' ? /^Bearer (.+)$/.exec(header) : null;
  if (!match?.[1]) throw invalidSession();
  return match[1];
}

function parseRoomCode(value: unknown): string {
  const parsed = roomCodeSchema.safeParse(value);
  if (!parsed.success) throw invalidRoomCode();
  return parsed.data;
}

// 6.8 Generate Master Deck (Host only, by current room role)
deckRouter.post('/rooms/:roomCode/deck/generate', async (req, res) => {
  const roomCode = parseRoomCode(req.params.roomCode);
  const { room, participant } = await authenticateParticipant(
    roomCode,
    bearer(req.headers.authorization),
  );
  const proceed = (req.body as { proceedWithSubmittedOnly?: unknown } | undefined)
    ?.proceedWithSubmittedOnly;

  const { created, deck } = await generateDeck(
    { store: prismaDeckStore, notifier: createDeckNotifier(room.id) },
    room.roomCode,
    participant.id,
    { proceedWithSubmittedOnly: proceed === true },
  );
  res.status(created ? 201 : 200).json({ deck });
});

// 6.10 Master Deck (current-round participants only)
deckRouter.get('/rooms/:roomCode/deck', async (req, res) => {
  const roomCode = parseRoomCode(req.params.roomCode);
  const { room, participant } = await authenticateParticipant(
    roomCode,
    bearer(req.headers.authorization),
  );

  const round = await findActiveRound(room.id);
  if (!round) throw contextNotStarted();
  const member = await prisma.roundParticipant.findUnique({
    where: { roundId_participantId: { roundId: round.id, participantId: participant.id } },
  });
  if (!member || member.excluded) throw notInCurrentRound();

  const deck = await prisma.masterDeck.findUnique({
    where: { roundId: round.id },
    include: { places: true },
  });
  if (!deck) throw deckNotFound();
  const dto = toMasterDeckDto(deck);
  dto.roundNo = round.roundNo;
  res.status(200).json({ deck: dto });
});
