// src/modules/deck/deck.routes.ts
// POST /rooms/:roomCode/deck/generate (6.8) and GET /rooms/:roomCode/deck (6.10).

import { Router } from 'express';

import { contextNotStarted, deckNotFound, notInCurrentRound } from '../../common/errors.js';
import { parseRoomCode, requireBearerToken } from '../../common/http.js';
import { prisma } from '../../lib/prisma.js';
import { toMasterDeckDto } from '../context/context.mapper.js';
import { authenticateParticipant, findActiveRound } from '../context/context.service.js';
import { createDeckNotifier } from './deck.events.js';
import { generateDeck } from './deck.service.js';
import { prismaDeckStore } from './deck.store.prisma.js';

export const deckRouter = Router();

// 6.8 Generate Master Deck (Host only, by current room role)
deckRouter.post('/rooms/:roomCode/deck/generate', async (req, res) => {
  const roomCode = parseRoomCode(req.params.roomCode);
  const { room, participant } = await authenticateParticipant(
    roomCode,
    requireBearerToken(req.headers.authorization),
  );
  const { created, deck } = await generateDeck(
    { store: prismaDeckStore, notifier: createDeckNotifier(room.id) },
    room.roomCode,
    participant.id,
    // Validated inside the service, after the state checks (contract 5.1 step 7)
    req.body,
  );
  res.status(created ? 201 : 200).json({ deck });
});

// 6.10 Master Deck (current-round participants only)
deckRouter.get('/rooms/:roomCode/deck', async (req, res) => {
  const roomCode = parseRoomCode(req.params.roomCode);
  const { room, participant } = await authenticateParticipant(
    roomCode,
    requireBearerToken(req.headers.authorization),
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
  res.status(200).json({ deck: toMasterDeckDto(deck, round.roundNo) });
});
