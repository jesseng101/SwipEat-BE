import type { Participant, Room } from '@prisma/client';
import { describe, expect, it } from 'vitest';

import {
  toParticipantDto,
  toRoomDto,
  toRoomPreviewDto,
  toSessionDto,
  toShareUrl,
} from './room.mapper.js';

const room: Room = {
  id: '0b9d7f1e-2c3a-4d5b-8e6f-7a8b9c0d1e2f',
  roomCode: 'K7MX2Q',
  refLat: 10.7725,
  refLng: 106.658,
  refLabel: 'HCMUT – 268 Lý Thường Kiệt',
  status: 'ACTIVE',
  maxParticipants: 10,
  createdAt: new Date('2026-09-29T08:00:00.000Z'),
  expiresAt: new Date('2026-09-30T08:00:00.000Z'),
  closedAt: null,
  stateVersion: 0,
};

const participant: Participant = {
  id: '8b0c1d2e-3f4a-4b5c-9d6e-7f8a9b0c1d2e',
  roomId: room.id,
  nickname: 'Thy',
  normalizedNickname: 'thy',
  role: 'HOST',
  connectionStatus: 'CONNECTED',
  sessionTokenHash: 'a'.repeat(64),
  joinedAt: new Date('2026-09-29T08:00:00.000Z'),
  lastSeenAt: new Date('2026-09-29T08:00:00.000Z'),
  disconnectedAt: null,
};

describe('room mappers', () => {
  it('builds the share link from FRONTEND_URL and the room code', () => {
    expect(toShareUrl('K7MX2Q')).toBe('http://localhost:5173/join/K7MX2Q');
  });

  it('toRoomDto matches the contract shape', () => {
    expect(toRoomDto(room, 3)).toEqual({
      roomCode: 'K7MX2Q',
      shareUrl: 'http://localhost:5173/join/K7MX2Q',
      referencePoint: { lat: 10.7725, lng: 106.658, label: 'HCMUT – 268 Lý Thường Kiệt' },
      status: 'ACTIVE',
      maxParticipants: 10,
      participantCount: 3,
      createdAt: '2026-09-29T08:00:00.000Z',
      expiresAt: '2026-09-30T08:00:00.000Z',
    });
  });

  it('toRoomPreviewDto exposes no share link, status or participants', () => {
    expect(toRoomPreviewDto(room, 4)).toEqual({
      roomCode: 'K7MX2Q',
      referencePoint: { lat: 10.7725, lng: 106.658, label: 'HCMUT – 268 Lý Thường Kiệt' },
      participantCount: 4,
      maxParticipants: 10,
      expiresAt: '2026-09-30T08:00:00.000Z',
    });
  });

  it('toParticipantDto matches the contract shape', () => {
    expect(toParticipantDto(participant)).toEqual({
      participantId: participant.id,
      nickname: 'Thy',
      role: 'HOST',
      connectionStatus: 'CONNECTED',
      joinedAt: '2026-09-29T08:00:00.000Z',
    });
  });

  it('never outputs the token hash or other internal fields', () => {
    const json = JSON.stringify(toSessionDto(room, 1, participant, 'raw-token'));

    expect(json).not.toContain('sessionTokenHash');
    expect(json).not.toContain('a'.repeat(64));
    expect(json).not.toContain('normalizedNickname');
    expect(json).not.toContain(room.id);
  });
});
