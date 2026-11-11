import { Router } from 'express';

import {
  type AuthenticatedVotingRequest,
  requireCurrentRoundParticipant,
} from './voting.middleware.js';
import { loadVotingEntry, loadVotingRosterSnapshot } from './voting.service.js';

export const votingRouter = Router();

/**
 * T04 / T06: GET /rooms/:roomCode/voting
 * Serves the locked MasterDeck place snapshots, my status, and roster status
 * to eligible current-round participants.
 */
votingRouter.get(
  '/rooms/:roomCode/voting',
  requireCurrentRoundParticipant,
  async (req, res, next) => {
    try {
      const { round, participant } = (req as AuthenticatedVotingRequest).votingContext!;
      const result = await loadVotingEntry(round, participant.id);
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  },
);

/**
 * T06: GET /rooms/:roomCode/voting/status
 * Returns { roundId, roster: [{ participantId, displayName, isHost, status: PENDING|SUBMITTED }], updatedAt }
 * for eligible current-round participants.
 */
votingRouter.get(
  '/rooms/:roomCode/voting/status',
  requireCurrentRoundParticipant,
  async (req, res, next) => {
    try {
      const { round } = (req as AuthenticatedVotingRequest).votingContext!;
      const status = await loadVotingRosterSnapshot(round.id);
      res.status(200).json(status);
    } catch (err) {
      next(err);
    }
  },
);
