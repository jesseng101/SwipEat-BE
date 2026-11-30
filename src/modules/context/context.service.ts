// src/modules/context/context.service.ts
// Business logic for EPIC 2 Context Collection (contract sections 3, 5, 6, 8).

import type { CriteriaRecord, Participant, Room, Round } from '@prisma/client';
import {
  contextNotStarted,
  criteriaLocked,
  deckAlreadyFinalized,
  invalidRoomCode,
  invalidSession,
  notAParticipant,
  notEnoughParticipants,
  notHost,
  invalidPhase,
  notInCurrentRound,
  rematchRequired,
  roomNotFound,
  criteriaAlreadySubmitted,
  noPreviousCriteria,
} from '../../common/errors.js';
import { MIN_ROUND_PARTICIPANTS, ROOM_CODE_PATTERN } from '../../config/constants.js';
import { hashToken } from '../../lib/crypto.js';
import { prisma } from '../../lib/prisma.js';
import { loadEpic4Supplement } from '../result/result.supplement.js';
import { contextEvents } from './context.events.js';
import { toMasterDeckDto, toMyCriteriaDto } from './context.mapper.js';
import {
  assertRoomAvailable,
  buildContextState,
  buildContextStatus,
  criteriaContentKey,
  departedKey,
  departedSubmissions,
  type StateParticipant,
  type StateRound,
} from './context.state.js';
import type {
  ContextEventType,
  ContextStateDto,
  ContextStatusDto,
  CriteriaInput,
  CriteriaStatus,
  MyCriteriaDto,
  WaitingReason,
} from './context.types.js';
import { validateCriteriaInput } from './context.validation.js';

export interface AuthenticatedContext {
  room: Room;
  participant: Participant;
}

/**
 * Standard guard (§5.1):
 * 1. INVALID_ROOM_CODE
 * 2. INVALID_SESSION -> NOT_A_PARTICIPANT
 * 3. ROOM_CLOSED -> ROOM_EXPIRED
 */
export async function authenticateParticipant(
  roomCode: string,
  token: string | undefined,
): Promise<AuthenticatedContext> {
  const normalizedCode = roomCode.trim().toUpperCase();
  if (!ROOM_CODE_PATTERN.test(normalizedCode)) {
    throw invalidRoomCode();
  }

  if (!token || typeof token !== 'string') {
    throw invalidSession();
  }

  const tokenHash = hashToken(token);
  const participant = await prisma.participant.findUnique({
    where: { sessionTokenHash: tokenHash },
    include: { room: true },
  });

  if (!participant) {
    throw invalidSession();
  }

  if (participant.room.roomCode !== normalizedCode) {
    throw notAParticipant();
  }

  assertRoomAvailable(participant.room, new Date());

  return {
    room: participant.room,
    participant,
  };
}

export async function findLatestRound(roomId: string): Promise<Round | null> {
  return prisma.round.findFirst({
    where: { roomId },
    orderBy: { roundNo: 'desc' },
  });
}

export async function findActiveRound(roomId: string): Promise<Round | null> {
  const latest = await findLatestRound(roomId);
  if (!latest || latest.phase === 'CANCELLED') return null;
  return latest;
}

function arraysEqual(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const sortedA = [...a].sort();
  const sortedB = [...b].sort();
  return sortedA.every((val, idx) => val === sortedB[idx]);
}

function criteriaDiffers(existing: CriteriaRecord | null, input: CriteriaInput): boolean {
  if (!existing) return true;
  if (existing.radiusKm !== input.radiusKm) return true;
  if (existing.budget !== input.budget) return true;
  if (!arraysEqual(existing.cuisines, input.cuisines)) return true;
  if (!arraysEqual(existing.dietary, input.dietary)) return true;
  if (!arraysEqual(existing.allergies, input.allergies)) return true;
  return false;
}

export async function loadContextState(
  room: Room,
  caller: Participant,
  round: Round | null,
): Promise<ContextStateDto> {
  if (!round || round.phase === 'CANCELLED') {
    return buildContextState({
      round: null,
      me: {
        participantId: caller.id,
        nickname: caller.nickname,
        role: caller.role,
        joinedAt: caller.joinedAt,
        connectionStatus: caller.connectionStatus,
        inRound: false,
        waitingReason: null,
        criteriaStatus: 'NOT_STARTED',
      },
      participants: [],
      myCriteria: null,
      deck: null,
    });
  }

  const [allParticipants, roundParticipants, criteriaRecords, deck, epic4] = await Promise.all([
    prisma.participant.findMany({
      where: { roomId: room.id },
      orderBy: { joinedAt: 'asc' },
    }),
    prisma.roundParticipant.findMany({
      where: { roundId: round.id },
    }),
    prisma.criteriaRecord.findMany({
      where: { roundId: round.id },
    }),
    ['DECK_READY', 'VOTING', 'FINALIZING', 'TIE_ROULETTE', 'RESOLVED', 'NO_POSITIVE'].includes(
      round.phase,
    )
      ? prisma.masterDeck.findUnique({
          where: { roundId: round.id },
          include: { places: true },
        })
      : Promise.resolve(null),
    loadEpic4Supplement(prisma, room, caller, round),
  ]);

  const rpMap = new Map(roundParticipants.map((rp) => [rp.participantId, rp]));
  const criteriaMap = new Map(criteriaRecords.map((c) => [c.participantId, c]));

  const stateParticipants: StateParticipant[] = allParticipants.map((p) => {
    const rp = rpMap.get(p.id);
    const inRound = rp !== undefined && !rp.excluded;
    let waitingReason: WaitingReason | null = null;
    if (!inRound) {
      waitingReason = rp?.excluded ? 'NOT_SUBMITTED_WHEN_PROCEEDED' : 'JOINED_DURING_ROUND';
    }
    const c = criteriaMap.get(p.id);
    const criteriaStatus: CriteriaStatus = c ? c.status : 'NOT_STARTED';

    return {
      participantId: p.id,
      nickname: p.nickname,
      role: p.role,
      joinedAt: p.joinedAt,
      connectionStatus: p.connectionStatus,
      inRound,
      waitingReason,
      criteriaStatus,
    };
  });

  const callerRp = rpMap.get(caller.id);
  const callerInRound = callerRp !== undefined && !callerRp.excluded;
  const callerWaitingReason: WaitingReason | null = callerInRound
    ? null
    : callerRp?.excluded
      ? 'NOT_SUBMITTED_WHEN_PROCEEDED'
      : 'JOINED_DURING_ROUND';

  const callerCriteriaRecord = criteriaMap.get(caller.id);
  const callerCriteria: MyCriteriaDto | null = callerCriteriaRecord
    ? toMyCriteriaDto(callerCriteriaRecord)
    : null;

  const inclusionLocked = round.includedLockedAt !== null;
  const departed = departedSubmissions(criteriaRecords, inclusionLocked);
  // Same identity as `submissionFingerprint` in deck.service, departed submissions included.
  const currentFingerprint = [
    ...roundParticipants
      .filter((rp) => !rp.excluded)
      .map((rp) => {
        const c = criteriaMap.get(rp.participantId);
        return c && c.status === 'SUBMITTED'
          ? `${rp.participantId}:${criteriaContentKey(c)}`
          : null;
      })
      .filter((fp): fp is string => fp !== null),
    ...departed.map((c) => `${departedKey(c.id)}:${criteriaContentKey(c)}`),
  ]
    .sort()
    .join('|');

  const noMatchUnchanged =
    round.phase === 'NO_MATCH' ||
    (Boolean(round.lastNoMatchFingerprint) && round.lastNoMatchFingerprint === currentFingerprint);

  const stateRound: StateRound = {
    roundId: round.id,
    roundNo: round.roundNo,
    phase: round.phase,
    startedAt: round.startedAt.toISOString(),
    previousRoundId: round.previousRoundId,
    roomStateVersion: room.stateVersion,
    noMatchUnchanged,
    inclusionLocked,
    departedSubmitted: departed.length,
  };

  const callerStateParticipant: StateParticipant = {
    participantId: caller.id,
    nickname: caller.nickname,
    role: caller.role,
    joinedAt: caller.joinedAt,
    connectionStatus: caller.connectionStatus,
    inRound: callerInRound,
    waitingReason: callerWaitingReason,
    criteriaStatus: callerCriteriaRecord ? callerCriteriaRecord.status : 'NOT_STARTED',
  };

  const deckDto = deck ? toMasterDeckDto(deck, round.roundNo) : null;

  return buildContextState({
    round: stateRound,
    me: callerStateParticipant,
    participants: stateParticipants,
    myCriteria: callerCriteria,
    deck: deckDto,
    epic4,
  });
}

export async function loadContextStatus(room: Room, round: Round): Promise<ContextStatusDto> {
  const [allParticipants, roundParticipants, criteriaRecords] = await Promise.all([
    prisma.participant.findMany({
      where: { roomId: room.id },
      orderBy: { joinedAt: 'asc' },
    }),
    prisma.roundParticipant.findMany({
      where: { roundId: round.id },
    }),
    prisma.criteriaRecord.findMany({
      where: { roundId: round.id },
    }),
  ]);

  const rpMap = new Map(roundParticipants.map((rp) => [rp.participantId, rp]));
  const criteriaMap = new Map(criteriaRecords.map((c) => [c.participantId, c]));

  const stateParticipants: StateParticipant[] = allParticipants.map((p) => {
    const rp = rpMap.get(p.id);
    const inRound = rp !== undefined && !rp.excluded;
    let waitingReason: WaitingReason | null = null;
    if (!inRound) {
      waitingReason = rp?.excluded ? 'NOT_SUBMITTED_WHEN_PROCEEDED' : 'JOINED_DURING_ROUND';
    }
    const c = criteriaMap.get(p.id);
    const criteriaStatus: CriteriaStatus = c ? c.status : 'NOT_STARTED';

    return {
      participantId: p.id,
      nickname: p.nickname,
      role: p.role,
      joinedAt: p.joinedAt,
      connectionStatus: p.connectionStatus,
      inRound,
      waitingReason,
      criteriaStatus,
    };
  });

  const inclusionLocked = round.includedLockedAt !== null;
  const departed = departedSubmissions(criteriaRecords, inclusionLocked);
  // Same identity as `submissionFingerprint` in deck.service, departed submissions included.
  const currentFingerprint = [
    ...roundParticipants
      .filter((rp) => !rp.excluded)
      .map((rp) => {
        const c = criteriaMap.get(rp.participantId);
        return c && c.status === 'SUBMITTED'
          ? `${rp.participantId}:${criteriaContentKey(c)}`
          : null;
      })
      .filter((fp): fp is string => fp !== null),
    ...departed.map((c) => `${departedKey(c.id)}:${criteriaContentKey(c)}`),
  ]
    .sort()
    .join('|');

  const noMatchUnchanged =
    round.phase === 'NO_MATCH' ||
    (Boolean(round.lastNoMatchFingerprint) && round.lastNoMatchFingerprint === currentFingerprint);

  const stateRound: StateRound = {
    roundId: round.id,
    roundNo: round.roundNo,
    phase: round.phase,
    startedAt: round.startedAt.toISOString(),
    previousRoundId: round.previousRoundId,
    roomStateVersion: room.stateVersion,
    noMatchUnchanged,
    inclusionLocked,
    departedSubmitted: departed.length,
  };

  return buildContextStatus(stateRound, stateParticipants);
}

// ─── T04: Start Context Collection ──────────────────────────────────────────

export async function startContextCollection(
  room: Room,
  caller: Participant,
): Promise<{ created: boolean; state: ContextStateDto }> {
  const result = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT room_id FROM rooms WHERE room_id = ${room.id}::uuid FOR UPDATE`;

    const dbRoom = await tx.room.findUnique({ where: { id: room.id } });
    if (!dbRoom) throw roomNotFound();
    assertRoomAvailable(dbRoom, new Date());

    const dbCaller = await tx.participant.findUnique({ where: { id: caller.id } });
    if (!dbCaller || dbCaller.role !== 'HOST') {
      throw notHost();
    }

    const latestRound = await tx.round.findFirst({
      where: { roomId: room.id },
      orderBy: { roundNo: 'desc' },
    });

    if (latestRound) {
      if (latestRound.phase === 'RESOLVED' || latestRound.phase === 'NO_POSITIVE') {
        throw rematchRequired();
      }
      if (
        latestRound.phase === 'DECK_READY' ||
        latestRound.phase === 'VOTING' ||
        latestRound.phase === 'FINALIZING' ||
        latestRound.phase === 'TIE_ROULETTE'
      ) {
        throw deckAlreadyFinalized();
      }
      if (
        latestRound.phase === 'COLLECTING' ||
        latestRound.phase === 'GENERATING' ||
        latestRound.phase === 'NO_MATCH'
      ) {
        return { created: false, round: latestRound };
      }
      // If latestRound.phase === 'CANCELLED': Start after CANCELLED is allowed with empty exclusions.
    }

    const participants = await tx.participant.findMany({
      where: { roomId: room.id },
    });

    if (participants.length < MIN_ROUND_PARTICIPANTS) {
      throw notEnoughParticipants();
    }

    const roundNo = (latestRound ? latestRound.roundNo : 0) + 1;

    const newRound = await tx.round.create({
      data: {
        roomId: room.id,
        roundNo,
        phase: 'COLLECTING',
        excludedPlaceIds: [],
      },
    });

    await tx.roundParticipant.createMany({
      data: participants.map((p) => ({
        roundId: newRound.id,
        participantId: p.id,
        excluded: false,
      })),
    });

    return { created: true, round: newRound };
  });

  const state = await loadContextState(room, caller, result.round);

  if (result.created && state.status) {
    contextEvents.started(room.id, state.status);
  }

  return { created: result.created, state };
}

// ─── T06: Cancel Context Collection ─────────────────────────────────────────

export async function cancelContextCollection(room: Room, caller: Participant): Promise<void> {
  const result = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT room_id FROM rooms WHERE room_id = ${room.id}::uuid FOR UPDATE`;

    const dbRoom = await tx.room.findUnique({ where: { id: room.id } });
    if (!dbRoom) throw roomNotFound();
    assertRoomAvailable(dbRoom, new Date());

    // Step 4: CONTEXT_NOT_STARTED
    const latestRound = await tx.round.findFirst({
      where: { roomId: room.id },
      orderBy: { roundNo: 'desc' },
    });
    if (
      !latestRound ||
      latestRound.phase === 'CANCELLED' ||
      latestRound.phase === 'RESOLVED' ||
      latestRound.phase === 'NO_POSITIVE'
    ) {
      throw contextNotStarted();
    }

    // Step 5: NOT_HOST
    const dbCaller = await tx.participant.findUnique({ where: { id: caller.id } });
    if (!dbCaller || dbCaller.role !== 'HOST') {
      throw notHost();
    }

    // Step 6: Phase check - limited to COLLECTING and NO_MATCH (Epic 4 T09)
    if (latestRound.phase === 'GENERATING' || latestRound.phase === 'DECK_READY') {
      throw criteriaLocked();
    }
    if (latestRound.phase !== 'COLLECTING' && latestRound.phase !== 'NO_MATCH') {
      // VOTING / FINALIZING / TIE_ROULETTE: cancelling goes through Abandon Voting only.
      throw invalidPhase({
        roundId: latestRound.id,
        phase: latestRound.phase,
        roomStateVersion: dbRoom.stateVersion,
      });
    }

    await tx.round.update({
      where: { id: latestRound.id },
      data: { phase: 'CANCELLED' },
    });

    await tx.criteriaRecord.deleteMany({
      where: { roundId: latestRound.id },
    });

    return {
      roundNo: latestRound.roundNo,
      roundId: latestRound.id,
      roomStateVersion: dbRoom.stateVersion,
    };
  });

  contextEvents.cancelled(room.id, result.roundNo, result.roundId, result.roomStateVersion);
}

// ─── T05: Criteria API ──────────────────────────────────────────────────────

export async function getMyCriteria(
  room: Room,
  caller: Participant,
): Promise<{ criteria: MyCriteriaDto | null; canCopyPreviousCriteria: boolean }> {
  const activeRound = await findActiveRound(room.id);
  if (!activeRound) {
    throw contextNotStarted();
  }

  const rp = await prisma.roundParticipant.findUnique({
    where: {
      roundId_participantId: {
        roundId: activeRound.id,
        participantId: caller.id,
      },
    },
  });
  if (!rp || rp.excluded) {
    throw notInCurrentRound();
  }

  const record = await prisma.criteriaRecord.findUnique({
    where: {
      roundId_participantId: {
        roundId: activeRound.id,
        participantId: caller.id,
      },
    },
  });

  // A SUBMITTED record of this round is never replaced by a copy (E4-T26 review).
  const source =
    record?.status === 'SUBMITTED' ? null : await findCopySource(prisma, activeRound, caller.id);
  return {
    criteria: record ? toMyCriteriaDto(record) : null,
    canCopyPreviousCriteria: source !== null,
  };
}

// ─── E4-T26: copy my own previous SUBMITTED criteria into a private DRAFT (BR-25) ───

/** The caller's SUBMITTED record of the previous round, only while a rematch round collects. */
async function findCopySource(
  db: Pick<typeof prisma, 'criteriaRecord'>,
  round: Round,
  participantId: string,
): Promise<CriteriaRecord | null> {
  if (round.phase !== 'COLLECTING' || !round.previousRoundId) return null;
  return db.criteriaRecord.findFirst({
    where: { roundId: round.previousRoundId, participantId, status: 'SUBMITTED' },
  });
}

export async function copyPreviousCriteria(
  room: Room,
  caller: Participant,
): Promise<{ criteria: MyCriteriaDto }> {
  const { record, statusChanged } = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT room_id FROM rooms WHERE room_id = ${room.id}::uuid FOR UPDATE`;
    const dbRoom = await tx.room.findUnique({ where: { id: room.id } });
    if (!dbRoom) throw roomNotFound();
    assertRoomAvailable(dbRoom, new Date());

    const latest = await tx.round.findFirst({
      where: { roomId: room.id },
      orderBy: { roundNo: 'desc' },
    });
    if (!latest || latest.phase === 'CANCELLED') throw contextNotStarted();

    const rp = await tx.roundParticipant.findUnique({
      where: { roundId_participantId: { roundId: latest.id, participantId: caller.id } },
    });
    if (!rp || rp.excluded) throw notInCurrentRound();

    if (latest.phase !== 'COLLECTING' || !latest.previousRoundId) {
      throw invalidPhase({
        roundId: latest.id,
        phase: latest.phase,
        roomStateVersion: dbRoom.stateVersion,
      });
    }

    const source = await findCopySource(tx, latest, caller.id);
    if (!source) throw noPreviousCriteria();

    const existing = await tx.criteriaRecord.findUnique({
      where: { roundId_participantId: { roundId: latest.id, participantId: caller.id } },
    });
    // Checked under the room lock: a Submit that committed first must stay submitted.
    if (existing?.status === 'SUBMITTED') throw criteriaAlreadySubmitted();
    // Only the five criteria fields are copied. Status, version and submittedAt are the new
    // record's own: it is a normal DRAFT and must be submitted again (AC-09.3).
    const values = {
      radiusKm: source.radiusKm,
      budget: source.budget,
      cuisines: source.cuisines,
      dietary: source.dietary,
      allergies: source.allergies,
      status: 'DRAFT' as const,
      submittedAt: null,
    };
    const saved = existing
      ? await tx.criteriaRecord.update({
          where: { roundId_participantId: { roundId: latest.id, participantId: caller.id } },
          data: { ...values, version: { increment: 1 } },
        })
      : await tx.criteriaRecord.create({
          data: { roundId: latest.id, participantId: caller.id, ...values, version: 1 },
        });
    return { record: saved, statusChanged: !existing || existing.status !== 'DRAFT' };
  });

  const criteriaDto = toMyCriteriaDto(record);
  contextEvents.criteriaUpdated(caller.id, criteriaDto);
  if (statusChanged) {
    const round = await findActiveRound(room.id);
    if (round) {
      contextEvents.statusChanged(room.id, await loadContextStatus(room, round), {
        type: 'CRITERIA_SAVED',
        participantId: caller.id,
        nickname: caller.nickname,
      });
    }
  }
  return { criteria: criteriaDto };
}

export async function saveDraftCriteria(
  room: Room,
  caller: Participant,
  rawBody: unknown,
): Promise<{ criteria: MyCriteriaDto }> {
  const { record, statusChanged, roundReopened } = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT room_id FROM rooms WHERE room_id = ${room.id}::uuid FOR UPDATE`;

    const dbRoom = await tx.room.findUnique({ where: { id: room.id } });
    if (!dbRoom) throw roomNotFound();
    assertRoomAvailable(dbRoom, new Date());

    // Step 4: Active round check
    const activeRound = await tx.round.findFirst({
      where: { roomId: room.id, phase: { not: 'CANCELLED' } },
      orderBy: { roundNo: 'desc' },
    });
    if (!activeRound) {
      throw contextNotStarted();
    }

    // Step 5: Current round participant check
    const rp = await tx.roundParticipant.findUnique({
      where: {
        roundId_participantId: {
          roundId: activeRound.id,
          participantId: caller.id,
        },
      },
    });
    if (!rp || rp.excluded) {
      throw notInCurrentRound();
    }

    // Step 6: Phase check
    if (activeRound.phase === 'GENERATING' || activeRound.phase === 'DECK_READY') {
      throw criteriaLocked();
    }

    // Step 7: Body validation
    const input = validateCriteriaInput(rawBody, false);

    let roundReopened = false;
    if (activeRound.phase === 'NO_MATCH') {
      await tx.round.update({
        where: { id: activeRound.id },
        data: { phase: 'COLLECTING' },
      });
      roundReopened = true;
    }

    const existing = await tx.criteriaRecord.findUnique({
      where: {
        roundId_participantId: {
          roundId: activeRound.id,
          participantId: caller.id,
        },
      },
    });

    const statusChanged = !existing || existing.status !== 'DRAFT';

    let saved: CriteriaRecord;
    if (!existing) {
      saved = await tx.criteriaRecord.create({
        data: {
          roundId: activeRound.id,
          participantId: caller.id,
          radiusKm: input.radiusKm,
          budget: input.budget,
          cuisines: input.cuisines,
          dietary: input.dietary,
          allergies: input.allergies,
          status: 'DRAFT',
          version: 1,
          submittedAt: null,
        },
      });
    } else {
      saved = await tx.criteriaRecord.update({
        where: {
          roundId_participantId: {
            roundId: activeRound.id,
            participantId: caller.id,
          },
        },
        data: {
          radiusKm: input.radiusKm,
          budget: input.budget,
          cuisines: input.cuisines,
          dietary: input.dietary,
          allergies: input.allergies,
          status: 'DRAFT',
          version: { increment: 1 },
        },
      });
    }

    return { record: saved, statusChanged, roundReopened, round: activeRound };
  });

  const criteriaDto = toMyCriteriaDto(record);
  contextEvents.criteriaUpdated(caller.id, criteriaDto);

  if (statusChanged || roundReopened) {
    const updatedRound = await findActiveRound(room.id);
    if (updatedRound) {
      const groupStatus = await loadContextStatus(room, updatedRound);
      const eventType: ContextEventType = roundReopened ? 'ROUND_REOPENED' : 'CRITERIA_SAVED';
      contextEvents.statusChanged(room.id, groupStatus, {
        type: eventType,
        participantId: caller.id,
        nickname: caller.nickname,
      });
    }
  }

  return { criteria: criteriaDto };
}

export async function submitCriteria(
  room: Room,
  caller: Participant,
  rawBody: unknown,
): Promise<{ criteria: MyCriteriaDto }> {
  const result = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT room_id FROM rooms WHERE room_id = ${room.id}::uuid FOR UPDATE`;

    const dbRoom = await tx.room.findUnique({ where: { id: room.id } });
    if (!dbRoom) throw roomNotFound();
    assertRoomAvailable(dbRoom, new Date());

    // Step 4: Active round check
    const activeRound = await tx.round.findFirst({
      where: { roomId: room.id, phase: { not: 'CANCELLED' } },
      orderBy: { roundNo: 'desc' },
    });
    if (!activeRound) {
      throw contextNotStarted();
    }

    // Step 5: Current round participant check
    const rp = await tx.roundParticipant.findUnique({
      where: {
        roundId_participantId: {
          roundId: activeRound.id,
          participantId: caller.id,
        },
      },
    });
    if (!rp || rp.excluded) {
      throw notInCurrentRound();
    }

    // Step 6: Phase check
    if (activeRound.phase === 'GENERATING' || activeRound.phase === 'DECK_READY') {
      throw criteriaLocked();
    }

    // Step 7: Body validation
    const input = validateCriteriaInput(rawBody, true);

    const existing = await tx.criteriaRecord.findUnique({
      where: {
        roundId_participantId: {
          roundId: activeRound.id,
          participantId: caller.id,
        },
      },
    });

    // Identical resubmit in SUBMITTED state: changes nothing (§6.6)
    if (existing && existing.status === 'SUBMITTED' && !criteriaDiffers(existing, input)) {
      return { record: existing, roundReopened: false, skipped: true, round: activeRound };
    }

    let roundReopened = false;
    if (activeRound.phase === 'NO_MATCH') {
      if (criteriaDiffers(existing, input)) {
        await tx.round.update({
          where: { id: activeRound.id },
          data: { phase: 'COLLECTING' },
        });
        roundReopened = true;
      }
    }

    const now = new Date();
    let saved: CriteriaRecord;

    if (!existing) {
      saved = await tx.criteriaRecord.create({
        data: {
          roundId: activeRound.id,
          participantId: caller.id,
          radiusKm: input.radiusKm,
          budget: input.budget,
          cuisines: input.cuisines,
          dietary: input.dietary,
          allergies: input.allergies,
          status: 'SUBMITTED',
          version: 1,
          submittedAt: now,
        },
      });
    } else {
      saved = await tx.criteriaRecord.update({
        where: {
          roundId_participantId: {
            roundId: activeRound.id,
            participantId: caller.id,
          },
        },
        data: {
          radiusKm: input.radiusKm,
          budget: input.budget,
          cuisines: input.cuisines,
          dietary: input.dietary,
          allergies: input.allergies,
          status: 'SUBMITTED',
          version: { increment: 1 },
          submittedAt: now,
        },
      });
    }

    return { record: saved, roundReopened, skipped: false, round: activeRound };
  });

  const criteriaDto = toMyCriteriaDto(result.record);

  if (!result.skipped) {
    contextEvents.criteriaUpdated(caller.id, criteriaDto);

    const updatedRound = await findActiveRound(room.id);
    if (updatedRound) {
      const groupStatus = await loadContextStatus(room, updatedRound);
      const eventType: ContextEventType = result.roundReopened
        ? 'ROUND_REOPENED'
        : 'CRITERIA_SUBMITTED';

      contextEvents.statusChanged(room.id, groupStatus, {
        type: eventType,
        participantId: caller.id,
        nickname: caller.nickname,
      });
    }
  }

  return { criteria: criteriaDto };
}

// ─── T06: Status & Real-time Sync ───────────────────────────────────────────

export async function getContextStatus(room: Room): Promise<ContextStatusDto> {
  const activeRound = await findActiveRound(room.id);
  if (!activeRound) {
    throw contextNotStarted();
  }

  return loadContextStatus(room, activeRound);
}

export async function syncContextOnParticipantChange(
  roomId: string,
  event: {
    type: string;
    participantId?: string;
    nickname?: string;
    newHostParticipantId?: string;
  },
): Promise<void> {
  try {
    const round = await findActiveRound(roomId);
    if (!round) return;

    let contextType: ContextEventType | null = null;
    if (event.type === 'PARTICIPANT_DISCONNECTED') contextType = 'PARTICIPANT_DISCONNECTED';
    else if (event.type === 'PARTICIPANT_RECONNECTED') contextType = 'PARTICIPANT_RECONNECTED';
    else if (event.type === 'PARTICIPANT_LEFT' || event.type === 'PARTICIPANT_TIMED_OUT') {
      contextType = 'PARTICIPANT_LEFT';
    } else if (event.type === 'HOST_CHANGED') {
      contextType = 'HOST_CHANGED';
    }

    // The participant row is already gone (EPIC 1): its round row cascaded and its criteria record
    // lost the link. BR-37: before the lock that record leaves readiness; after the lock only a
    // SUBMITTED one stays in the generation snapshot (a DRAFT one has nothing valid to keep).
    if (contextType === 'PARTICIPANT_LEFT' || contextType === 'HOST_CHANGED') {
      await prisma.criteriaRecord.deleteMany({
        where: {
          roundId: round.id,
          participantId: null,
          ...(round.includedLockedAt ? { status: { not: 'SUBMITTED' } } : {}),
        },
      });
    }

    if (!contextType) return;

    const room = await prisma.room.findUnique({ where: { id: roomId } });
    if (!room) return;

    const groupStatus = await loadContextStatus(room, round);
    contextEvents.statusChanged(roomId, groupStatus, {
      type: contextType,
      participantId: event.participantId,
      nickname: event.nickname,
      newHostParticipantId: event.newHostParticipantId,
    });
  } catch (err) {
    console.error(`[socket] Failed to sync context on participant change for room ${roomId}:`, err);
  }
}
