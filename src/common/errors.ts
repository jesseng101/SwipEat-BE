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
  | 'ROOM_CODE_UNAVAILABLE';

export interface ErrorDetail {
  field: string;
  rule: string;
}

export class AppError extends Error {
  constructor(
    readonly code: ErrorCode,
    readonly httpStatus: number,
    message: string,
    readonly details?: ErrorDetail[],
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
