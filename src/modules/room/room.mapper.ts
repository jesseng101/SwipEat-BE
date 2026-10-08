import type { Participant, Room } from '@prisma/client';

import { env } from '../../config/env.js';

/** Response shapes from the API contract §4. Dates are ISO-8601 UTC strings. */

export interface ReferencePointDto {
  lat: number;
  lng: number;
  label: string;
}

export interface RoomDto {
  roomCode: string;
  shareUrl: string;
  referencePoint: ReferencePointDto;
  status: Room['status'];
  maxParticipants: number;
  participantCount: number;
  createdAt: string;
  expiresAt: string;
}

/** Returned before joining; does not expose the participant list. */
export interface RoomPreviewDto {
  roomCode: string;
  referencePoint: ReferencePointDto;
  participantCount: number;
  maxParticipants: number;
  expiresAt: string;
}

export interface ParticipantDto {
  participantId: string;
  nickname: string;
  role: Participant['role'];
  connectionStatus: Participant['connectionStatus'];
  joinedAt: string;
}

/** Returned by create + join. `participantToken` is the only time the raw token leaves the server. */
export interface SessionDto {
  room: RoomDto;
  participant: ParticipantDto;
  participantToken: string;
}

/** Share link opened by guests: `<FRONTEND_URL>/join/<ROOMCODE>` (BA decision 4). */
export function toShareUrl(roomCode: string): string {
  return `${env.FRONTEND_URL}/join/${roomCode}`;
}

function toReferencePoint(room: Room): ReferencePointDto {
  return { lat: room.refLat, lng: room.refLng, label: room.refLabel };
}

/**
 * `participantCount` is every participant row of the room: CONNECTED and
 * GRACE_PERIOD both hold a place (BR-07, BA decision 3).
 */
export function toRoomDto(room: Room, participantCount: number): RoomDto {
  return {
    roomCode: room.roomCode,
    shareUrl: toShareUrl(room.roomCode),
    referencePoint: toReferencePoint(room),
    status: room.status,
    maxParticipants: room.maxParticipants,
    participantCount,
    createdAt: room.createdAt.toISOString(),
    expiresAt: room.expiresAt.toISOString(),
  };
}

export function toRoomPreviewDto(room: Room, participantCount: number): RoomPreviewDto {
  return {
    roomCode: room.roomCode,
    referencePoint: toReferencePoint(room),
    participantCount,
    maxParticipants: room.maxParticipants,
    expiresAt: room.expiresAt.toISOString(),
  };
}

/** Picks fields explicitly so `sessionTokenHash` can never leak into a response. */
export function toParticipantDto(participant: Participant): ParticipantDto {
  return {
    participantId: participant.id,
    nickname: participant.nickname,
    role: participant.role,
    connectionStatus: participant.connectionStatus,
    joinedAt: participant.joinedAt.toISOString(),
  };
}

export function toSessionDto(
  room: Room,
  participantCount: number,
  participant: Participant,
  participantToken: string,
): SessionDto {
  return {
    room: toRoomDto(room, participantCount),
    participant: toParticipantDto(participant),
    participantToken,
  };
}
