/**
 * Contract errors (API contract §5). Throw one of the helpers below; the error
 * handler turns it into `{ error: { code, message, details? } }` with its status.
 * `message` is user-safe English; clients switch on `code`, never on `message`.
 */

export type ErrorCode =
  | 'VALIDATION_ERROR'
  | 'INVALID_ROOM_CODE'
  | 'INVALID_SESSION'
  | 'NOT_A_PARTICIPANT'
  | 'NOT_FOUND'
  | 'ROOM_NOT_FOUND'
  | 'ROOM_FULL'
  | 'NICKNAME_TAKEN'
  | 'ROOM_CLOSED'
  | 'ROOM_EXPIRED'
  | 'NEW_HOST_REQUIRED'
  | 'INVALID_NEW_HOST'
  | 'RATE_LIMITED'
  | 'INTERNAL_ERROR'
  | 'ROOM_CODE_UNAVAILABLE'
  | 'NOT_HOST'
  | 'NOT_IN_CURRENT_ROUND'
  | 'NO_PREVIOUS_CRITERIA'
  | 'CRITERIA_ALREADY_SUBMITTED'
  | 'DECK_NOT_FOUND'
  | 'CONTEXT_NOT_STARTED'
  | 'NOT_ENOUGH_PARTICIPANTS'
  | 'NOT_ENOUGH_SUBMISSIONS'
  | 'CONFIRMATION_REQUIRED'
  | 'DECK_ALREADY_FINALIZED'
  | 'CRITERIA_LOCKED'
  | 'CRITERIA_UNCHANGED'
  | 'GENERATION_IN_PROGRESS'
  | 'NO_MATCHING_PLACES'
  | 'GENERATION_FAILED'
  | 'CATALOG_UNAVAILABLE'
  | 'NOT_ROUND_PARTICIPANT'
  | 'DECK_INVALID'
  | 'ROUND_NOT_READY'
  | 'ALREADY_SUBMITTED_CONFLICT'
  | 'DECK_MISMATCH'
  | 'INVALID_BALLOT'
  // EPIC 4 (API contract Epic 4)
  | 'ROUND_NOT_VOTING'
  | 'ABANDON_NOT_ALLOWED'
  | 'ROUND_ALREADY_TERMINAL'
  | 'INVALID_PHASE'
  | 'REMATCH_REQUIRED'
  | 'INSUFFICIENT_ACCEPTED_BALLOTS'
  | 'REMATCH_ALREADY_DECLINED'
  | 'NO_OPEN_REMATCH_REQUEST';

export interface ErrorDetail {
  field: string;
  rule: string;
  /** Optional offending place IDs (INVALID_BALLOT, debugging / QA). */
  placeIds?: string[];
}

export class AppError extends Error {
  constructor(
    readonly code: ErrorCode,
    readonly httpStatus: number,
    message: string,
    readonly details?: ErrorDetail[],
    /** Extra top-level members of the `error` object (e.g. `acceptedBallot`). */
    readonly extra?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'AppError';
  }
}

export const validationError = (details: ErrorDetail[], message = 'Some fields are invalid.') =>
  new AppError('VALIDATION_ERROR', 400, message, details);

export const invalidRoomCode = () =>
  new AppError('INVALID_ROOM_CODE', 400, 'Room code must be 6 letters or digits.');

export const invalidSession = () =>
  new AppError('INVALID_SESSION', 401, 'Your session is no longer valid. Please join again.');

export const notAParticipant = () =>
  new AppError('NOT_A_PARTICIPANT', 403, 'You are not a participant of this room.');

export const roomNotFound = () =>
  new AppError('ROOM_NOT_FOUND', 404, 'No room was found with this code.');

export const roomFull = () => new AppError('ROOM_FULL', 409, 'This room is already full.');

export const nicknameTaken = () =>
  new AppError(
    'NICKNAME_TAKEN',
    409,
    'This nickname is already used in the room. Please choose another one.',
    [{ field: 'nickname', rule: 'unique' }],
  );

export const roomClosed = () => new AppError('ROOM_CLOSED', 410, 'This room has been closed.');

export const roomExpired = () =>
  new AppError('ROOM_EXPIRED', 410, 'This room has expired. Please create a new room to continue.');

export const newHostRequired = () =>
  new AppError('NEW_HOST_REQUIRED', 400, 'Choose a new host before leaving the room.', [
    { field: 'newHostParticipantId', rule: 'required' },
  ]);

export const invalidNewHost = () =>
  new AppError('INVALID_NEW_HOST', 400, 'The new host must be a connected member of this room.', [
    { field: 'newHostParticipantId', rule: 'connected_member' },
  ]);

export const roomCodeUnavailable = () =>
  new AppError(
    'ROOM_CODE_UNAVAILABLE',
    503,
    'Could not create a room right now. Please try again.',
  );

// EPIC 2 (API contract Epic 2 section 5)
export const notHost = () => new AppError('NOT_HOST', 403, 'Only the host can do this.');
export const notInCurrentRound = () =>
  new AppError('NOT_IN_CURRENT_ROUND', 403, 'You are not part of the current round.');
export const deckNotFound = () =>
  new AppError('DECK_NOT_FOUND', 404, 'No deck has been generated yet.');
export const contextNotStarted = () =>
  new AppError('CONTEXT_NOT_STARTED', 409, 'No round is active in this room.');
export const notEnoughParticipants = () =>
  new AppError('NOT_ENOUGH_PARTICIPANTS', 409, 'At least 3 participants are needed in the round.');
export const notEnoughSubmissions = () =>
  new AppError('NOT_ENOUGH_SUBMISSIONS', 409, 'At least 3 participants must submit first.');
export const confirmationRequired = () =>
  new AppError(
    'CONFIRMATION_REQUIRED',
    409,
    'Some participants have not submitted. Confirm to continue without them.',
  );
export const deckAlreadyFinalized = () =>
  new AppError('DECK_ALREADY_FINALIZED', 409, 'This round already has a deck.');
export const criteriaLocked = () =>
  new AppError('CRITERIA_LOCKED', 409, 'Criteria cannot change right now.');
export const criteriaUnchanged = () =>
  new AppError('CRITERIA_UNCHANGED', 409, 'Change the criteria before generating again.');
export const generationInProgress = () =>
  new AppError('GENERATION_IN_PROGRESS', 409, 'The deck is already being generated.');
export const noMatchingPlaces = () =>
  new AppError('NO_MATCHING_PLACES', 422, 'No place matches everyone in the group.');
export const generationFailed = () =>
  new AppError('GENERATION_FAILED', 503, 'Could not generate the deck. Please try again.');

export const catalogUnavailable = () =>
  new AppError(
    'CATALOG_UNAVAILABLE',
    503,
    'Place data is not available right now. Please try again later.',
  );

// EPIC 3 (API contract Epic 3 / Task 86 & 101)
export const notRoundParticipant = () =>
  new AppError('NOT_ROUND_PARTICIPANT', 403, 'You are not part of the current round.');
export const deckInvalid = (message = 'The locked deck is invalid.') =>
  new AppError('DECK_INVALID', 409, message);
export const roundNotReady = (message = 'The round is not in DECK_READY phase.') =>
  new AppError('ROUND_NOT_READY', 409, message);
export const alreadySubmittedConflict = (
  message = 'Your vote for this round was already submitted and cannot be changed.',
  acceptedBallot?: unknown,
) =>
  new AppError(
    'ALREADY_SUBMITTED_CONFLICT',
    409,
    message,
    [{ field: 'ballot', rule: 'ALREADY_ACCEPTED' }],
    acceptedBallot === undefined ? undefined : { acceptedBallot },
  );
export const deckMismatch = (fields: string[]) =>
  new AppError(
    'DECK_MISMATCH',
    409,
    'This ballot does not belong to the active deck of the current round.',
    fields.map((field) => ({ field, rule: 'MISMATCH' })),
  );
export const invalidBallot = (details: ErrorDetail[]) =>
  new AppError('INVALID_BALLOT', 422, 'The ballot is not a valid, complete ballot.', details);

// EPIC 4 (API contract Epic 4 & Lifecycle / Abandon)
export interface RoundSnapshot {
  roundId: string;
  phase: string;
  roomStateVersion: number;
}

export const roundNotVoting = (
  round: RoundSnapshot,
  message = 'This round is no longer accepting votes.',
) =>
  new AppError('ROUND_NOT_VOTING', 409, message, [{ field: 'phase', rule: 'not_voting' }], {
    round,
  });

export const abandonNotAllowed = (
  round: RoundSnapshot,
  actualCount?: number,
  message = 'Abandon is not allowed when 2 or more ballots have been accepted. Use Force Finish instead.',
) =>
  new AppError(
    'ABANDON_NOT_ALLOWED',
    409,
    message,
    actualCount !== undefined ? [{ field: 'acceptedCount', rule: 'max' }] : undefined,
    { round },
  );

export const roundAlreadyTerminal = (
  round: RoundSnapshot,
  message = 'This round is already in a terminal state.',
) =>
  new AppError('ROUND_ALREADY_TERMINAL', 409, message, [{ field: 'phase', rule: round.phase }], {
    round,
  });

export const invalidPhase = (
  round: RoundSnapshot,
  message = 'The round is not in the expected phase for this action.',
) =>
  new AppError('INVALID_PHASE', 409, message, [{ field: 'phase', rule: round.phase }], {
    round,
  });

export const noPreviousCriteria = (
  message = 'You have no submitted criteria from the previous round to copy.',
) => new AppError('NO_PREVIOUS_CRITERIA', 409, message);

export const criteriaAlreadySubmitted = (
  message = 'Your criteria for this round are already submitted, so they cannot be replaced by a copy.',
) => new AppError('CRITERIA_ALREADY_SUBMITTED', 409, message);

export const rematchAlreadyDeclined = (message = 'Rematch was already declined for this round.') =>
  new AppError('REMATCH_ALREADY_DECLINED', 409, message);

export const noOpenRematchRequest = (
  message = 'There is no open rematch request for this round.',
) => new AppError('NO_OPEN_REMATCH_REQUEST', 409, message);

export const rematchRequired = (
  message = 'This round has finished. Please use rematch to start a new round.',
) =>
  new AppError('REMATCH_REQUIRED', 409, message, [{ field: 'round', rule: 'USE_REMATCH_START' }]);

export const insufficientAcceptedBallots = (
  round: RoundSnapshot,
  details?: ErrorDetail[],
  message = 'At least 2 accepted ballots are required for Force Finish.',
) => new AppError('INSUFFICIENT_ACCEPTED_BALLOTS', 409, message, details, { round });
