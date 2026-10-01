import { Prisma, type Room } from '@prisma/client';

import { nicknameTaken, roomCodeUnavailable, roomFull } from '../../common/errors.js';
import { ROOM_CODE_MAX_RETRIES, ROOM_TTL_HOURS } from '../../config/constants.js';
import { generateParticipantToken, generateRoomCode, hashToken } from '../../lib/crypto.js';
import { prisma } from '../../lib/prisma.js';
import { lobbyEvents } from '../lobby/lobby.events.js';
import { assertRoomAvailable } from './room.availability.js';
import {
  toRoomPreviewDto,
  toSessionDto,
  type RoomPreviewDto,
  type SessionDto,
} from './room.mapper.js';
import { toNormalizedKey, type CreateRoomBody, type JoinRoomBody } from './room.validation.js';

/** Joins wait on the room row lock, so allow more than Prisma's 2 s / 5 s defaults. */
const JOIN_TRANSACTION_OPTIONS = { maxWait: 10_000, timeout: 10_000 };

/** True when `error` is a unique-constraint violation on `column`. */
function isUniqueViolation(error: unknown, column: string): boolean {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') {
    return false;
  }
  const target = error.meta?.target;
  const fields = Array.isArray(target) ? target.map(String) : [String(target)];
  return fields.some((field) => field.includes(column));
}

/**
 * UC-01: creates the room and its Host in one transaction (a nested write).
 * A room code collision is retried with a new code, up to ROOM_CODE_MAX_RETRIES
 * times, so the Host never has to resubmit (FR-04).
 */
export async function createRoom(body: CreateRoomBody): Promise<SessionDto> {
  const participantToken = generateParticipantToken();

  for (let attempt = 1; attempt <= ROOM_CODE_MAX_RETRIES; attempt++) {
    const createdAt = new Date();
    try {
      const room = await prisma.room.create({
        data: {
          roomCode: generateRoomCode(),
          refLat: body.referencePoint.lat,
          refLng: body.referencePoint.lng,
          refLabel: body.referencePoint.label,
          createdAt,
          expiresAt: new Date(createdAt.getTime() + ROOM_TTL_HOURS * 60 * 60 * 1000),
          participants: {
            create: {
              nickname: body.nickname,
              normalizedNickname: toNormalizedKey(body.nickname),
              role: 'HOST',
              sessionTokenHash: hashToken(participantToken),
            },
          },
        },
        include: { participants: true },
      });
      const [host] = room.participants;
      return toSessionDto(room, 1, host!, participantToken);
    } catch (error) {
      if (!isUniqueViolation(error, 'room_code')) throw error;
    }
  }

  throw roomCodeUnavailable();
}

/**
 * FR-06/FR-07: what a guest sees before entering a nickname, for both the Home
 * code input and the share link. Fails the same way a join would.
 */
export async function getRoomPreview(roomCode: string): Promise<RoomPreviewDto> {
  const room = await prisma.room.findUnique({
    where: { roomCode },
    include: { _count: { select: { participants: true } } },
  });
  assertRoomAvailable(room);

  const participantCount = room._count.participants;
  if (participantCount >= room.maxParticipants) throw roomFull();

  return toRoomPreviewDto(room, participantCount);
}

/**
 * UC-02: adds a Guest. The room row is locked (SELECT … FOR UPDATE) so joins to
 * the same room run one at a time, and availability + capacity are re-checked
 * inside the lock (FR-10, NFR-04). Participants in grace period keep their place
 * and nickname. A duplicate nickname is caught by the
 * UNIQUE(room_id, normalized_nickname) index.
 */
export async function joinRoom(roomCode: string, body: JoinRoomBody): Promise<SessionDto> {
  const participantToken = generateParticipantToken();

  let result;
  try {
    result = await prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<Pick<Room, 'id'>[]>`
        SELECT room_id AS id FROM rooms WHERE room_code = ${roomCode} FOR UPDATE`;
      const room = locked[0] ? await tx.room.findUnique({ where: { id: locked[0].id } }) : null;
      assertRoomAvailable(room);

      const participantCount = await tx.participant.count({ where: { roomId: room.id } });
      if (participantCount >= room.maxParticipants) throw roomFull();

      const participant = await tx.participant.create({
        data: {
          roomId: room.id,
          nickname: body.nickname,
          normalizedNickname: toNormalizedKey(body.nickname),
          role: 'GUEST',
          sessionTokenHash: hashToken(participantToken),
        },
      });
      return { room, participant, participantCount: participantCount + 1 };
    }, JOIN_TRANSACTION_OPTIONS);
  } catch (error) {
    if (isUniqueViolation(error, 'normalized_nickname')) throw nicknameTaken();
    throw error;
  }

  const { room, participant, participantCount } = result;
  try {
    await lobbyEvents.stateChanged(room.id, {
      type: 'PARTICIPANT_JOINED',
      participantId: participant.id,
      nickname: participant.nickname,
    });
  } catch (error) {
    // The join is committed; a failed broadcast must not turn it into an error.
    console.error(error);
  }

  return toSessionDto(room, participantCount, participant, participantToken);
}
