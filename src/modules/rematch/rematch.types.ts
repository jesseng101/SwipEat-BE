// src/modules/rematch/rematch.types.ts
// Shared types for Epic 4 Rematch (E4-T11 & E4-T12).

import type { ContextStateDto } from '../context/context.types.js';

export type RematchStatus = 'PENDING' | 'DECLINED' | 'ACCEPTED';

export interface RematchRequestDto {
  requestId: string;
  roundId: string;
  status: RematchStatus;
  requestedByParticipantId: string | null;
  createdAt: string;
  decidedAt: string | null;
}

export interface RematchRequestResponseDto {
  rematchRequest: RematchRequestDto;
  roomStateVersion: number;
}

export interface RematchStartResult {
  httpStatus: 200 | 201;
  state: ContextStateDto;
}

export interface RematchEventPayload {
  roundId: string;
  roomStateVersion: number;
  requestId: string;
  requestedByParticipantId: string | null;
}
