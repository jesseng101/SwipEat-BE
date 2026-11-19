// src/modules/rematch/rematch.mapper.ts
// Explicit allowlisted serializers for RematchRequestDto.

import type { RematchRequest } from '@prisma/client';

import type { RematchRequestDto } from './rematch.types.js';

/**
 * Explicit allowlist serializer for RematchRequest (never spreads Prisma records).
 * Matches Group B's RematchRequestDto contract shape.
 */
export function toRematchRequestDto(req: RematchRequest): RematchRequestDto {
  return {
    requestId: req.id,
    roundId: req.roundId,
    status: req.status,
    requestedByParticipantId: req.requestedByParticipantId,
    createdAt: req.createdAt.toISOString(),
    decidedAt: req.decidedAt ? req.decidedAt.toISOString() : null,
  };
}
