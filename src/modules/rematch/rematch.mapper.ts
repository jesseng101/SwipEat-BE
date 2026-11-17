// src/modules/rematch/rematch.mapper.ts
// Explicit allowlisted serializers for RematchRequestDto and Epic 4 RoundDto enrichment.

import type { RematchRequest } from '@prisma/client';

import type { ContextStateDto, RoundDto } from '../context/context.types.js';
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

/**
 * Attaches Epic 4 round identity and version metadata onto RoundDto
 * without altering existing Epic 2 context.state.ts builders.
 */
export function withEpic4RoundMeta(
  round: RoundDto,
  meta: { roundId: string; previousRoundId: string | null; roomStateVersion: number },
): RoundDto {
  return {
    roundId: meta.roundId,
    roundNo: round.roundNo,
    phase: round.phase,
    startedAt: round.startedAt,
    previousRoundId: meta.previousRoundId,
    roomStateVersion: meta.roomStateVersion,
  };
}

/**
 * Enriches ContextStateDto.round and ContextStateDto.status.round with Epic 4 identity/version.
 */
export function enrichRematchContextState(
  state: ContextStateDto,
  meta: { roundId: string; previousRoundId: string | null; roomStateVersion: number },
): ContextStateDto {
  return {
    ...state,
    round: state.round ? withEpic4RoundMeta(state.round, meta) : null,
    status: state.status
      ? {
          ...state.status,
          round: withEpic4RoundMeta(state.status.round, meta),
        }
      : null,
  };
}
