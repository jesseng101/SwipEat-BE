// src/modules/rematch/rematch.service.ts
// Epic 4 E4-T11 (rematch request / decline) & E4-T12 (start rematch).

import type { Participant, Prisma, Room, Round } from '@prisma/client';

import {
  AppError,
  confirmationRequired,
  invalidPhase,
  invalidRoomCode,
  invalidSession,
  noOpenRematchRequest,
  notAParticipant,
  notEnoughParticipants,
  notHost,
  rematchAlreadyDeclined,
  validationError,
} from '../../common/errors.js';
import { MIN_ROUND_PARTICIPANTS, ROOM_CODE_PATTERN } from '../../config/constants.js';
import { hashToken } from '../../lib/crypto.js';
import { prisma } from '../../lib/prisma.js';
import { contextEvents } from '../context/context.events.js';
import { loadContextState } from '../context/context.service.js';
import type { ContextStateDto } from '../context/context.types.js';
import { bumpRoomStateVersion } from '../room/room-state-version.js';
import { lockRoomAndLatestRound as lockEpic4Round } from '../room/room-transaction.js';
import { assertRoomAvailable } from '../room/room.availability.js';
import { rematchEvents } from './rematch.events.js';
import { toRematchRequestDto } from './rematch.mapper.js';
import type { RematchRequestResponseDto, RematchStartResult } from './rematch.types.js';

export interface RematchDeps {
  prismaClient?: typeof prisma;
  now?: () => Date;
  loadState?: (room: Room, caller: Participant, round: Round | null) => Promise<ContextStateDto>;
  emitRequested?: typeof rematchEvents.requested;
  emitDeclined?: typeof rematchEvents.declined;
  emitContextStarted?: typeof contextEvents.started;
}

interface AuthenticatedMember {
  room: Room;
  participant: Participant;
}

async function authenticateMember(
  db: typeof prisma,
  roomCode: string,
  token: string | null | undefined,
  now: Date,
): Promise<AuthenticatedMember> {
  const normalizedCode = roomCode.trim().toUpperCase();
  if (!ROOM_CODE_PATTERN.test(normalizedCode)) {
    throw invalidRoomCode();
  }

  if (!token || typeof token !== 'string') {
    throw invalidSession();
  }

  const tokenHash = hashToken(token);
  const participant = await db.participant.findUnique({
    where: { sessionTokenHash: tokenHash },
    include: { room: true },
  });

  if (!participant) {
    throw invalidSession();
  }

  if (participant.room.roomCode !== normalizedCode) {
    throw notAParticipant();
  }

  assertRoomAvailable(participant.room, now);

  return { room: participant.room, participant };
}

/** Shared lock order (room, then latest round) plus the check that the caller belongs to this room. */
async function lockRoomAndLatestRound(
  tx: Prisma.TransactionClient,
  roomId: string,
  participantId: string,
  now: Date,
): Promise<{ dbRoom: Room; dbCaller: Participant; round: Round }> {
  const { room, round, caller } = await lockEpic4Round(tx, roomId, participantId, now);
  if (caller.roomId !== room.id) {
    throw notAParticipant();
  }
  return { dbRoom: room, dbCaller: caller, round };
}

function isFinishedResultPhase(phase: string): boolean {
  return phase === 'RESOLVED' || phase === 'NO_POSITIVE';
}

function validateConfirmBody(body: unknown): void {
  if (body === undefined) {
    throw confirmationRequired();
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw validationError([{ field: 'confirm', rule: 'invalid_type' }]);
  }
  const candidate = body as { confirm?: unknown };
  if (!('confirm' in candidate) || candidate.confirm === undefined) {
    throw confirmationRequired();
  }
  if (typeof candidate.confirm !== 'boolean') {
    throw validationError([{ field: 'confirm', rule: 'invalid_type' }]);
  }
  if (candidate.confirm === false) {
    throw validationError([{ field: 'confirm', rule: 'must_be_true' }]);
  }
}

// ─── E4-T11: POST /rooms/:roomCode/rematch/request ──────────────────────────

export async function requestRematch(
  roomCode: string,
  token: string | null | undefined,
  deps: RematchDeps = {},
): Promise<{ httpStatus: 200 | 201; body: RematchRequestResponseDto }> {
  const db = deps.prismaClient ?? prisma;
  const now = deps.now ? deps.now() : new Date();
  const emitRequested = deps.emitRequested ?? rematchEvents.requested;

  const { room, participant } = await authenticateMember(db, roomCode, token, now);

  const txResult = await db.$transaction(async (tx) => {
    const { dbRoom, dbCaller, round } = await lockRoomAndLatestRound(
      tx,
      room.id,
      participant.id,
      now,
    );

    if (!isFinishedResultPhase(round.phase)) {
      throw invalidPhase({
        roundId: round.id,
        phase: round.phase,
        roomStateVersion: dbRoom.stateVersion,
      });
    }

    const existing = await tx.rematchRequest.findFirst({
      where: { roundId: round.id },
      orderBy: { createdAt: 'desc' },
    });

    if (existing?.status === 'PENDING') {
      return {
        httpStatus: 200 as const,
        emit: false,
        roomId: dbRoom.id,
        body: {
          rematchRequest: toRematchRequestDto(existing),
          roomStateVersion: dbRoom.stateVersion,
        },
      };
    }

    if (existing?.status === 'DECLINED') {
      throw rematchAlreadyDeclined();
    }

    if (existing?.status === 'ACCEPTED') {
      throw invalidPhase({
        roundId: round.id,
        phase: round.phase,
        roomStateVersion: dbRoom.stateVersion,
      });
    }

    const created = await tx.rematchRequest.create({
      data: {
        roundId: round.id,
        requestedByParticipantId: dbCaller.id,
        status: 'PENDING',
      },
    });
    const newVersion = await bumpRoomStateVersion(tx, dbRoom.id);

    return {
      httpStatus: 201 as const,
      emit: true,
      roomId: dbRoom.id,
      body: {
        rematchRequest: toRematchRequestDto(created),
        roomStateVersion: newVersion,
      },
    };
  });

  if (txResult.emit) {
    emitRequested(txResult.roomId, {
      roundId: txResult.body.rematchRequest.roundId,
      roomStateVersion: txResult.body.roomStateVersion,
      requestId: txResult.body.rematchRequest.requestId,
      requestedByParticipantId: txResult.body.rematchRequest.requestedByParticipantId,
    });
  }

  return { httpStatus: txResult.httpStatus, body: txResult.body };
}

// ─── E4-T11: POST /rooms/:roomCode/rematch/request/decline ──────────────────

export async function declineRematchRequest(
  roomCode: string,
  token: string | null | undefined,
  deps: RematchDeps = {},
): Promise<{ httpStatus: 200; body: RematchRequestResponseDto }> {
  const db = deps.prismaClient ?? prisma;
  const now = deps.now ? deps.now() : new Date();
  const emitDeclined = deps.emitDeclined ?? rematchEvents.declined;

  const { room, participant } = await authenticateMember(db, roomCode, token, now);

  const txResult = await db.$transaction(async (tx) => {
    const { dbRoom, dbCaller, round } = await lockRoomAndLatestRound(
      tx,
      room.id,
      participant.id,
      now,
    );

    if (dbCaller.role !== 'HOST') {
      throw notHost();
    }

    if (!isFinishedResultPhase(round.phase)) {
      throw invalidPhase({
        roundId: round.id,
        phase: round.phase,
        roomStateVersion: dbRoom.stateVersion,
      });
    }

    const existing = await tx.rematchRequest.findFirst({
      where: { roundId: round.id },
      orderBy: { createdAt: 'desc' },
    });

    if (!existing || existing.status === 'ACCEPTED') {
      throw noOpenRematchRequest();
    }

    if (existing.status === 'DECLINED') {
      return {
        emit: false,
        roomId: dbRoom.id,
        body: {
          rematchRequest: toRematchRequestDto(existing),
          roomStateVersion: dbRoom.stateVersion,
        },
      };
    }

    const updated = await tx.rematchRequest.update({
      where: { id: existing.id },
      data: {
        status: 'DECLINED',
        decidedAt: now,
        decidedByParticipantId: dbCaller.id,
      },
    });
    const newVersion = await bumpRoomStateVersion(tx, dbRoom.id);

    return {
      emit: true,
      roomId: dbRoom.id,
      body: {
        rematchRequest: toRematchRequestDto(updated),
        roomStateVersion: newVersion,
      },
    };
  });

  if (txResult.emit) {
    emitDeclined(txResult.roomId, {
      roundId: txResult.body.rematchRequest.roundId,
      roomStateVersion: txResult.body.roomStateVersion,
      requestId: txResult.body.rematchRequest.requestId,
      requestedByParticipantId: txResult.body.rematchRequest.requestedByParticipantId,
    });
  }

  return { httpStatus: 200, body: txResult.body };
}

// ─── E4-T12: POST /rooms/:roomCode/rematch/start ────────────────────────────

export async function startRematch(
  roomCode: string,
  token: string | null | undefined,
  body: unknown,
  deps: RematchDeps = {},
): Promise<RematchStartResult> {
  const db = deps.prismaClient ?? prisma;
  const now = deps.now ? deps.now() : new Date();
  const loadState = deps.loadState ?? loadContextState;
  const emitContextStarted = deps.emitContextStarted ?? contextEvents.started;

  const { room, participant } = await authenticateMember(db, roomCode, token, now);

  const txResult = await db.$transaction(async (tx) => {
    const { dbRoom, dbCaller, round } = await lockRoomAndLatestRound(
      tx,
      room.id,
      participant.id,
      now,
    );

    if (dbCaller.role !== 'HOST') {
      throw notHost();
    }

    // Validate confirm before treating a COLLECTING rematch replay as idempotent
    validateConfirmBody(body);

    // Idempotent replay: double click / second Host tab seeing the newly created COLLECTING rematch
    if (round.phase === 'COLLECTING' && round.previousRoundId !== null) {
      return {
        httpStatus: 200 as const,
        created: false,
        room: dbRoom,
        caller: dbCaller,
        round,
        roomStateVersion: dbRoom.stateVersion,
      };
    }

    if (!isFinishedResultPhase(round.phase)) {
      throw invalidPhase({
        roundId: round.id,
        phase: round.phase,
        roomStateVersion: dbRoom.stateVersion,
      });
    }

    const currentParticipants = await tx.participant.findMany({
      where: { roomId: dbRoom.id },
      orderBy: { joinedAt: 'asc' },
    });
    if (currentParticipants.length < MIN_ROUND_PARTICIPANTS) {
      throw notEnoughParticipants();
    }

    // Server-derived excluded place IDs from immediately prior locked deck (1..20 actual placeId, not DeckPlace UUID)
    const priorDeck = await tx.masterDeck.findUnique({
      where: { roundId: round.id },
      include: {
        places: {
          orderBy: { rank: 'asc' },
          select: { placeId: true },
        },
      },
    });
    // A RESOLVED / NO_POSITIVE round always has a locked deck; never start without BR-24 exclusions.
    if (!priorDeck || priorDeck.places.length === 0) {
      throw new AppError('INTERNAL_ERROR', 500, 'The finished round has no locked deck.');
    }
    const excludedPlaceIds = priorDeck.places.map((p) => p.placeId);

    // Accept any open PENDING request for this finished round (no-op for direct start or after DECLINED)
    await tx.rematchRequest.updateMany({
      where: { roundId: round.id, status: 'PENDING' },
      data: {
        status: 'ACCEPTED',
        decidedAt: now,
        decidedByParticipantId: dbCaller.id,
      },
    });

    const newRound = await tx.round.create({
      data: {
        roomId: dbRoom.id,
        roundNo: round.roundNo + 1,
        phase: 'COLLECTING',
        previousRoundId: round.id,
        excludedPlaceIds,
      },
    });

    await tx.roundParticipant.createMany({
      data: currentParticipants.map((p) => ({
        roundId: newRound.id,
        participantId: p.id,
        excluded: false,
      })),
    });

    const newVersion = await bumpRoomStateVersion(tx, dbRoom.id);

    return {
      httpStatus: 201 as const,
      created: true,
      room: dbRoom,
      caller: dbCaller,
      round: newRound,
      roomStateVersion: newVersion,
    };
  });

  // loadState reads Room.stateVersion: hand it the version that includes this commit.
  const state = await loadState(
    { ...txResult.room, stateVersion: txResult.roomStateVersion },
    txResult.caller,
    txResult.round,
  );

  if (txResult.created && state.status) {
    emitContextStarted(txResult.room.id, state.status);
  }

  return { httpStatus: txResult.httpStatus, state };
}
