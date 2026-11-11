import type { Request, RequestHandler } from 'express';

import { extractBearerToken, parseRoomCode } from '../../common/http.js';
import { authenticateVotingParticipant } from './voting.service.js';
import type { VotingContext } from './voting.types.js';

export interface AuthenticatedVotingRequest extends Request {
  votingContext?: VotingContext;
}

/**
 * Reusable Express middleware for voting endpoints (T04, BR-02).
 * Verifies room is ACTIVE, participant has valid session, active round is DECK_READY,
 * and participant is an eligible current-round participant (excluded = false).
 * Late joiners or excluded participants are rejected with 403 NOT_ROUND_PARTICIPANT.
 */
export const requireCurrentRoundParticipant: RequestHandler = async (req, res, next) => {
  try {
    const roomCode = parseRoomCode(req.params.roomCode);
    const token = extractBearerToken(req.headers.authorization) ?? undefined;
    const context = await authenticateVotingParticipant(roomCode, token);
    (req as AuthenticatedVotingRequest).votingContext = context;
    next();
  } catch (err) {
    next(err);
  }
};
