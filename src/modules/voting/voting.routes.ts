import { Router } from 'express';

import { roundNotVoting } from '../../common/errors.js';
import {
  type AuthenticatedVotingRequest,
  requireCurrentRoundParticipant,
} from './voting.middleware.js';
import { loadMyBallot, submitBallot } from './ballot.submit.js';
import { validateSubmitBallotBody } from './ballot.validation.js';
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
      const { round, participant, room } = (req as AuthenticatedVotingRequest).votingContext!;
      if (round.phase === 'CANCELLED') {
        throw roundNotVoting({
          roundId: round.id,
          phase: round.phase,
          roomStateVersion: room.stateVersion,
        });
      }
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
      const { round, room } = (req as AuthenticatedVotingRequest).votingContext!;
      if (round.phase === 'CANCELLED') {
        throw roundNotVoting({
          roundId: round.id,
          phase: round.phase,
          roomStateVersion: room.stateVersion,
        });
      }
      const status = await loadVotingRosterSnapshot(round.id);
      res.status(200).json(status);
    } catch (err) {
      next(err);
    }
  },
);

/**
 * T05: POST /rooms/:roomCode/voting/ballot
 * Submits the complete immutable ballot. participantId always comes from the token (TD-1).
 */
votingRouter.post(
  '/rooms/:roomCode/voting/ballot',
  requireCurrentRoundParticipant,
  async (req, res, next) => {
    try {
      const ctx = (req as AuthenticatedVotingRequest).votingContext!;
      const input = validateSubmitBallotBody(req.body);
      const result = await submitBallot(ctx, input);
      res.status(result.httpStatus).json(result.body);
    } catch (err) {
      next(err);
    }
  },
);

/** T05: GET /rooms/:roomCode/voting/ballot/me - the caller's own submission status. */
votingRouter.get(
  '/rooms/:roomCode/voting/ballot/me',
  requireCurrentRoundParticipant,
  async (req, res, next) => {
    try {
      const ctx = (req as AuthenticatedVotingRequest).votingContext!;
      if (ctx.round.phase === 'CANCELLED') {
        throw roundNotVoting({
          roundId: ctx.round.id,
          phase: ctx.round.phase,
          roomStateVersion: ctx.room.stateVersion,
        });
      }
      res.status(200).json(await loadMyBallot(ctx));
    } catch (err) {
      next(err);
    }
  },
);
