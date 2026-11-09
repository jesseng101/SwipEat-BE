// src/modules/lobby/lobby.service.ts
// H2: buildLobbyState — queries the DB and returns a consistent LobbyStateDto.
// H5/H6/H7: leaveRoom, onGuestTimeout, onHostTimeout, closeRoom helpers.
// Always called AFTER a DB mutation commits (api-contract §7.2 — full state, no deltas).

import { type ParticipantRole } from '@prisma/client';

import {
  invalidNewHost,
  newHostRequired,
  notAParticipant,
  invalidSession,
} from '../../common/errors.js';
import { hashToken } from '../../lib/crypto.js';
import { prisma } from '../../lib/prisma.js';
import { ENDED_ROOM_RETENTION_DAYS } from '../../config/constants.js';
import { assertRoomAvailable } from '../room/room.availability.js';
import { toParticipantDto, toRoomDto } from '../room/room.mapper.js';
import { loadVotingRoster } from '../voting/voting.service.js';
import type { LobbyEventType, LobbyStateDto } from './lobby.types.js';

// ─── State builder (H2) ───────────────────────────────────────────────────────

/**
 * Builds a complete LobbyStateDto from the database.
 * Export for use by the gateway and REST lobby endpoint (§6.4).
 */
export async function buildLobbyState(
  roomId: string,
  eventType: LobbyEventType,
  changedParticipantId?: string,
  changedNickname?: string,
  newHostParticipantId?: string,
): Promise<LobbyStateDto> {
  const room = await prisma.room.findUniqueOrThrow({
    where: { id: roomId },
    include: { participants: true },
  });

  // HOST first, then by joinedAt ASC (api-contract §4)
  const sorted = [...room.participants].sort((a, b) => {
    if (a.role === 'HOST' && b.role !== 'HOST') return -1;
    if (b.role === 'HOST' && a.role !== 'HOST') return 1;
    return a.joinedAt.getTime() - b.joinedAt.getTime();
  });

  let votingRoster;
  try {
    const activeRound = await prisma.round?.findFirst?.({
      where: { roomId, phase: 'DECK_READY' },
      orderBy: { roundNo: 'desc' },
    });
    if (activeRound) {
      votingRoster = await loadVotingRoster(activeRound.id);
    }
  } catch {
    // Non-fatal if round is not ready or prisma.round not configured in unit tests
  }

  return {
    room: toRoomDto(room, room.participants.length),
    participants: sorted.map(toParticipantDto),
    lastEvent: {
      type: eventType,
      participantId: changedParticipantId,
      nickname: changedNickname,
      newHostParticipantId,
    },
    ...(votingRoster ? { votingRoster } : {}),
  };
}

// ─── Lobby state REST endpoint (§6.4) ─────────────────────────────────────────

export interface GetLobbyResult {
  state: LobbyStateDto;
  roomId: string;
}

/**
 * §6.4 GET /rooms/:roomCode/lobby — returns a SNAPSHOT for the authenticated participant.
 * Errors in check order: INVALID_SESSION → NOT_A_PARTICIPANT → ROOM_CLOSED → ROOM_EXPIRED.
 */
export async function getLobbyState(
  roomCode: string,
  participantToken: string,
): Promise<GetLobbyResult> {
  const tokenHash = hashToken(participantToken);
  const participant = await prisma.participant.findUnique({
    where: { sessionTokenHash: tokenHash },
    include: { room: true },
  });

  // INVALID_SESSION if the token is unknown
  if (!participant) {
    throw invalidSession();
  }

  // NOT_A_PARTICIPANT if the token belongs to a different room
  if (participant.room.roomCode !== roomCode) {
    throw notAParticipant();
  }

  // ROOM_CLOSED / ROOM_EXPIRED (uses assertRoomAvailable, same order as §5)
  assertRoomAvailable(participant.room);

  const state = await buildLobbyState(participant.roomId, 'SNAPSHOT');
  return { state, roomId: participant.roomId };
}

// ─── Leave room (§6.5, H5) ────────────────────────────────────────────────────

export interface LeaveResult {
  eventType: LobbyEventType;
  participantId: string;
  nickname: string;
  roomId: string;
  /** Only set when the event is HOST_CHANGED */
  newHostParticipantId?: string;
  /** true when the room was closed (no broadcast needed, room:closed is sent instead) */
  roomClosed: boolean;
}

/**
 * §6.5 DELETE /rooms/:roomCode/participants/me
 *
 * - Guest leaves → deletes row → PARTICIPANT_LEFT
 * - Host leaves while others are CONNECTED → must pass newHostParticipantId → HOST_CHANGED
 * - Host leaves with nobody else CONNECTED → closes the room → roomClosed = true
 */
export async function leaveRoom(
  roomCode: string,
  participantToken: string,
  newHostParticipantId?: string,
): Promise<LeaveResult> {
  const tokenHash = hashToken(participantToken);
  const me = await prisma.participant.findUnique({
    where: { sessionTokenHash: tokenHash },
    include: { room: true },
  });

  if (!me) {
    throw invalidSession();
  }
  if (me.room.roomCode !== roomCode) throw notAParticipant();

  // Room availability: a CLOSED/EXPIRED room means the participant is effectively gone.
  // We allow the leave to succeed with INVALID_SESSION semantics per §6.5 footnote.
  // (assertRoomAvailable would return ROOM_CLOSED/ROOM_EXPIRED which the FE treats the same)
  assertRoomAvailable(me.room);

  const isHost = me.role === 'HOST';

  if (!isHost) {
    // ── Guest leaves ──────────────────────────────────────────────────────────
    await prisma.participant.delete({ where: { id: me.id } });
    return {
      eventType: 'PARTICIPANT_LEFT',
      participantId: me.id,
      nickname: me.nickname,
      roomId: me.roomId,
      roomClosed: false,
    };
  }

  // ── Host leaves ───────────────────────────────────────────────────────────
  const others = await prisma.participant.findMany({
    where: { roomId: me.roomId, id: { not: me.id } },
  });

  const connectedOthers = others.filter((p) => p.connectionStatus === 'CONNECTED');

  if (connectedOthers.length === 0) {
    // Nobody connected → close the room
    return {
      eventType: 'HOST_CHANGED', // not used — caller checks roomClosed
      participantId: me.id,
      nickname: me.nickname,
      roomId: me.roomId,
      roomClosed: true,
    };
  }

  // Others are connected → must choose a new host
  if (!newHostParticipantId) throw newHostRequired();

  const newHost = connectedOthers.find((p) => p.id === newHostParticipantId);
  if (!newHost) throw invalidNewHost();

  // Atomic: lock room, promote new host + delete old host
  await prisma.$transaction(async (tx) => {
    // Lock the room
    await tx.$queryRaw`SELECT room_id FROM rooms WHERE room_id = ${me.roomId}::uuid FOR UPDATE`;

    // Check if new host is still connected
    const currentNewHost = await tx.participant.findUnique({ where: { id: newHostParticipantId } });
    if (!currentNewHost || currentNewHost.connectionStatus !== 'CONNECTED') {
      throw invalidNewHost();
    }

    await tx.participant.update({ where: { id: newHostParticipantId }, data: { role: 'HOST' } });
    await tx.participant.delete({ where: { id: me.id } });
  });

  return {
    eventType: 'HOST_CHANGED',
    participantId: me.id,
    nickname: me.nickname,
    roomId: me.roomId,
    newHostParticipantId,
    roomClosed: false,
  };
}

// ─── Guest timeout (H6) ───────────────────────────────────────────────────────

/**
 * Called when a GUEST's grace period expires.
 * Deletes the participant row and broadcasts PARTICIPANT_TIMED_OUT.
 * Returns null if the participant no longer exists or reconnected meanwhile.
 */
export async function onGuestTimeout(
  participantId: string,
): Promise<{ roomId: string; nickname: string } | null> {
  const participant = await prisma.participant.findUnique({ where: { id: participantId } });
  if (!participant) return null;

  // Delete only while still in GRACE_PERIOD, so a reconnect between the two queries wins.
  const { count } = await prisma.participant.deleteMany({
    where: { id: participantId, connectionStatus: 'GRACE_PERIOD' },
  });
  if (count === 0) return null;

  return { roomId: participant.roomId, nickname: participant.nickname };
}

// ─── Host timeout (§7.5, H6) ─────────────────────────────────────────────────

export interface HostTimeoutResult {
  roomId: string;
  oldHostNickname: string;
  newHostId?: string;
  roomClosed: boolean;
}

/**
 * Called when the HOST's grace period expires (§7.5).
 * - Earliest-joined CONNECTED participant → becomes HOST (HOST_CHANGED)
 * - Nobody CONNECTED → close the room
 */
export async function onHostTimeout(participantId: string): Promise<HostTimeoutResult | null> {
  const host = await prisma.participant.findUnique({
    where: { id: participantId, connectionStatus: 'GRACE_PERIOD' },
  });
  if (!host) return null;

  const roomId = host.roomId;

  const result = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT room_id FROM rooms WHERE room_id = ${roomId}::uuid FOR UPDATE`;

    const currentHost = await tx.participant.findUnique({ where: { id: participantId } });
    if (!currentHost || currentHost.connectionStatus !== 'GRACE_PERIOD') return null;

    const successors = await tx.participant.findMany({
      where: { roomId, connectionStatus: 'CONNECTED' },
      orderBy: { joinedAt: 'asc' },
      take: 1,
    });

    if (successors.length === 0) {
      return { roomId, oldHostNickname: host.nickname, roomClosed: true };
    }

    const newHost = successors[0]!;

    await tx.participant.update({ where: { id: newHost.id }, data: { role: 'HOST' } });
    await tx.participant.delete({ where: { id: participantId } });

    return { roomId, oldHostNickname: host.nickname, newHostId: newHost.id, roomClosed: false };
  });

  return result;
}

// ─── Close room (§7.6, H7) ───────────────────────────────────────────────────

/**
 * Closes the room: sets status = CLOSED, closedAt = now, deletes all participants.
 * Returns participant ids to cancel their grace timers, and the roomCode for the event.
 * The caller must emit room:closed and disconnect all sockets.
 */
export async function closeRoom(
  roomId: string,
): Promise<{ roomCode: string; participantIds: string[] }> {
  const participants = await prisma.participant.findMany({
    where: { roomId },
    select: { id: true },
  });

  await prisma.$transaction([
    prisma.room.update({
      where: { id: roomId },
      data: { status: 'CLOSED', closedAt: new Date() },
    }),
    prisma.participant.deleteMany({ where: { roomId } }),
  ]);

  const room = await prisma.room.findUniqueOrThrow({
    where: { id: roomId },
    select: { roomCode: true },
  });

  return {
    roomCode: room.roomCode,
    participantIds: participants.map((p) => p.id),
  };
}

// ─── Expiry job helpers (§7.7, H7) ───────────────────────────────────────────

export interface ExpiredRoom {
  id: string;
  roomCode: string;
}

/**
 * Marks all ACTIVE rooms past their expiresAt as EXPIRED.
 * Returns the rooms that were updated, so the caller can emit room:expired
 * and disconnect their sockets.
 */
export async function expireRooms(): Promise<ExpiredRoom[]> {
  // Raw query returns room_id + room_code for affected rows
  type RawRow = { room_id: string; room_code: string };
  const rows = await prisma.$queryRaw<RawRow[]>`
    UPDATE rooms
    SET    status = 'EXPIRED'
    WHERE  status = 'ACTIVE' AND expires_at <= now()
    RETURNING room_id, room_code
  `;
  return rows.map((r) => ({ id: r.room_id, roomCode: r.room_code }));
}

/**
 * Deletes rooms that have been EXPIRED or CLOSED for more than ENDED_ROOM_RETENTION_DAYS days.
 * Participants cascade-delete via the FK (NFR-05).
 */
export async function deleteOldRooms(): Promise<number> {
  const cutoff = new Date(Date.now() - ENDED_ROOM_RETENTION_DAYS * 24 * 60 * 60 * 1000);
  const result = await prisma.room.deleteMany({
    where: {
      status: { in: ['EXPIRED', 'CLOSED'] },
      OR: [{ expiresAt: { lt: cutoff } }, { closedAt: { lt: cutoff } }],
    },
  });
  return result.count;
}

// ─── Disconnect helper (H4) ───────────────────────────────────────────────────

/**
 * Marks a participant as GRACE_PERIOD and sets disconnectedAt.
 * Returns null if the participant no longer exists (already left).
 */
export async function markDisconnected(
  participantId: string,
): Promise<{ roomId: string; nickname: string; role: ParticipantRole } | null> {
  try {
    const participant = await prisma.participant.findUnique({
      where: { id: participantId },
      include: { room: { select: { status: true } } },
    });

    if (!participant || participant.room.status !== 'ACTIVE') {
      return null;
    }

    const updated = await prisma.participant.update({
      where: { id: participantId },
      data: { connectionStatus: 'GRACE_PERIOD', disconnectedAt: new Date() },
      select: { roomId: true, nickname: true, role: true },
    });
    return { roomId: updated.roomId, nickname: updated.nickname, role: updated.role };
  } catch (err: unknown) {
    if ((err as { code?: string })?.code === 'P2025') return null;
    throw err;
  }
}

/**
 * Marks a participant as CONNECTED and clears disconnectedAt (reconnect within grace period).
 * Only switches a GRACE_PERIOD row, so when the connection and disconnect handlers race,
 * exactly one caller gets a result and broadcasts PARTICIPANT_RECONNECTED.
 * Returns null if the participant is already CONNECTED or no longer exists.
 */
export async function markConnected(
  participantId: string,
): Promise<{ roomId: string; nickname: string } | null> {
  const { count } = await prisma.participant.updateMany({
    where: { id: participantId, connectionStatus: 'GRACE_PERIOD' },
    data: { connectionStatus: 'CONNECTED', disconnectedAt: null, lastSeenAt: new Date() },
  });
  if (count === 0) return null;

  return prisma.participant.findUnique({
    where: { id: participantId },
    select: { roomId: true, nickname: true },
  });
}
