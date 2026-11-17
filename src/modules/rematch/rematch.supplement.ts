// src/modules/rematch/rematch.supplement.ts
// Narrow, allowlisted supplemental rematchRequest loader for GET /rooms/:roomCode/context/state.
// Never adds fields to result GET; matches Group B's additive `epic4.rematchRequest` shape.

import type { PrismaClient, Round } from '@prisma/client';

import type { ContextStateDto } from '../context/context.types.js';
import { toRematchRequestDto } from './rematch.mapper.js';
import type { RematchRequestDto } from './rematch.types.js';

export interface RematchSupplementDto {
  rematchRequest: RematchRequestDto | null;
}

/**
 * Loads the latest RematchRequest for the active finished round (PENDING / DECLINED),
 * or for the immediately prior finished round when already in a COLLECTING rematch (ACCEPTED / DECLINED).
 */
export async function loadRematchRequestSupplement(
  db: PrismaClient,
  round: Round | null,
): Promise<RematchSupplementDto | null> {
  if (!round) {
    return null;
  }

  let targetRoundId: string | null = null;
  if (round.phase === 'RESOLVED' || round.phase === 'NO_POSITIVE') {
    targetRoundId = round.id;
  } else if (round.phase === 'COLLECTING' && round.previousRoundId) {
    targetRoundId = round.previousRoundId;
  }

  if (!targetRoundId) {
    return { rematchRequest: null };
  }

  const req = await db.rematchRequest.findFirst({
    where: { roundId: targetRoundId },
    orderBy: { createdAt: 'desc' },
  });

  return {
    rematchRequest: req ? toRematchRequestDto(req) : null,
  };
}

/**
 * Attaches additive `epic4: { rematchRequest }` onto ContextStateDto for GET /context/state.
 */
export async function attachRematchSupplement(
  db: PrismaClient,
  round: Round | null,
  state: ContextStateDto,
): Promise<ContextStateDto> {
  const supplement = await loadRematchRequestSupplement(db, round);
  if (!supplement) {
    return state;
  }
  return {
    ...state,
    epic4: {
      ...(state.epic4 ?? {}),
      rematchRequest: supplement.rematchRequest,
    },
  };
}
