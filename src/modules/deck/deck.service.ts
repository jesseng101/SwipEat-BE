// src/modules/deck/deck.service.ts
// T08 – Generate Master Deck orchestration (API contract Epic 2, section 6.8).
//
// The rules (check order, exclusion, fingerprint, state transitions, failure rollback) live here
// and talk to storage only through the `DeckStore` port (`deck.store.prisma.ts` is the real
// adapter; the unit tests use an in-memory store with a FIFO mutex standing in for the row lock).

import { z } from 'zod';

import {
  AppError,
  confirmationRequired,
  criteriaUnchanged,
  catalogUnavailable,
  generationFailed,
  generationInProgress,
  noMatchingPlaces,
  validationError,
  notEnoughParticipants,
  notEnoughSubmissions,
  notHost,
} from '../../common/errors.js';
import { MIN_ROUND_PARTICIPANTS, MIN_SUBMISSIONS_TO_GENERATE } from '../../config/constants.js';
import { assertRoomAvailable, criteriaContentKey } from '../context/context.state.js';
import type { MasterDeckDto, RoundPhase } from '../context/context.types.js';
import type { Place } from '../place/place.types.js';
import { generateMasterDeck, type EngineCriteria, type GeoPoint } from './deck.engine.js';

export interface RoundParticipant {
  participantId: string;
  excluded: boolean;
  /** Present only when the participant submitted */
  submitted: EngineCriteria | null;
  /** Criteria record `version` (the fingerprint uses the submitted values, not this) */
  criteriaVersion: number;
  /** Left the room after the Included set was locked: the submission still counts, no deck (BR-37) */
  departed?: boolean;
}

export interface RoundState {
  roundNo: number;
  phase: RoundPhase;
  excludedPlaceIds: string[];
  lastNoMatchFingerprint: string | null;
  /** True once a generate passed its checks: the Included set never changes again (BR-08) */
  inclusionLocked: boolean;
  participants: RoundParticipant[];
  deck: MasterDeckDto | null;
}

export interface RoomState {
  status: 'ACTIVE' | 'CLOSED' | 'EXPIRED';
  expiresAt: Date;
  referencePoint: GeoPoint;
}

/**
 * The caller as the room sees them NOW (contract 3.4, 5.1 step 5): the Host role is read from the
 * current room membership and never snapshotted at round start. Round membership is NOT reported
 * here: `planGeneration` derives it from `round.participants`, so an adapter cannot get it wrong.
 */
export interface Caller {
  role: 'HOST' | 'GUEST';
}

/** One transaction holding the row lock of the room. */
export interface DeckTx {
  room(): Promise<RoomState>;
  caller(participantId: string): Promise<Caller | null>;
  round(): Promise<RoundState>;
  excludeParticipants(ids: string[]): Promise<void>;
  /** Records that the Included set is locked; a no-op when it already is */
  lockInclusion(): Promise<void>;
  setPhase(phase: RoundPhase): Promise<void>;
  /** `totalScores[i]` belongs to `deck.places[i]`; stored only, never returned (Spec §8.3) */
  saveDeck(deck: MasterDeckDto, totalScores: readonly number[]): Promise<void>;
  saveNoMatch(fingerprint: string): Promise<void>;
}

export interface DeckStore {
  withRoomLock<T>(roomCode: string, fn: (tx: DeckTx) => Promise<T>): Promise<T>;
  /** Bounding area from the reference point and the effective (smallest submitted) radius */
  loadCandidates(area: { latitude: number; longitude: number; radiusKm: number }): Promise<Place[]>;
  /** True when the place catalog has no rows at all (not merely none inside the search area). */
  catalogIsEmpty(): Promise<boolean>;
}

export interface DeckNotifier {
  /** `excludedParticipantIds` are the pending participants dropped at Proceed (may be empty) */
  generating(roundNo: number, excludedParticipantIds: string[]): void;
  ready(deck: MasterDeckDto, participantIds: string[]): void;
  noMatch(roundNo: number): void;
  failed(roundNo: number, code?: 'GENERATION_FAILED' | 'CATALOG_UNAVAILABLE'): void;
}

export interface GenerateDeckResult {
  created: boolean;
  /** Null for a Host who is not a current-round participant (contract 6.8) */
  deck: MasterDeckDto | null;
}

/** Stable identity of the submission set: who took part and what each of them submitted. */
export function submissionFingerprint(participants: readonly RoundParticipant[]): string {
  return participants
    .flatMap((p) =>
      !p.excluded && p.submitted !== null
        ? [`${p.participantId}:${criteriaContentKey(p.submitted)}`]
        : [],
    )
    .sort()
    .join('|');
}

type Plan =
  | { kind: 'EXISTING'; deck: MasterDeckDto | null }
  | {
      kind: 'GO';
      excludeIds: string[];
      callerInRound: boolean;
      room: RoomState;
      roundNo: number;
      excludedPlaceIds: string[];
    };

/** Contract 5.1 then 6.8 "Check order": room, Host, then the rows from top to bottom. */
export function planGeneration(
  round: RoundState,
  room: RoomState,
  caller: Caller | null,
  callerId: string,
  proceedWithSubmittedOnly: boolean,
  now: Date,
): Plan {
  assertRoomAvailable(room, now);
  if (caller?.role !== 'HOST') throw notHost();
  // In the round = listed in it and not excluded (late joiner or excluded at Proceed: deck null).
  const member = round.participants.find((p) => p.participantId === callerId);
  const inRound = member !== undefined && !member.excluded;
  if ((round.phase === 'DECK_READY' || round.phase === 'VOTING') && round.deck) {
    return { kind: 'EXISTING', deck: inRound ? round.deck : null };
  }
  if (round.phase === 'GENERATING') throw generationInProgress();
  if (round.phase === 'NO_MATCH') throw criteriaUnchanged();
  if (
    round.lastNoMatchFingerprint !== null &&
    round.lastNoMatchFingerprint === submissionFingerprint(round.participants)
  ) {
    throw criteriaUnchanged();
  }

  const active = round.participants.filter((p) => !p.excluded);
  if (active.length < MIN_ROUND_PARTICIPANTS) throw notEnoughParticipants();
  const submitted = active.filter((p) => p.submitted !== null);
  if (submitted.length < MIN_SUBMISSIONS_TO_GENERATE) throw notEnoughSubmissions();
  const pending = active.filter((p) => p.submitted === null);
  // Once the Included set is locked there is no second Proceed (BR-08, UC-04/05): every Included
  // Participant must have submitted again, whatever the body says.
  if (round.inclusionLocked && pending.length > 0) throw notEnoughSubmissions();
  if (pending.length > 0 && !proceedWithSubmittedOnly) throw confirmationRequired();
  const excludeIds = pending.map((p) => p.participantId);
  return {
    kind: 'GO',
    excludeIds,
    callerInRound: inRound && !excludeIds.includes(callerId),
    room,
    roundNo: round.roundNo,
    excludedPlaceIds: round.excludedPlaceIds,
  };
}

const generateBodySchema = z.object({ proceedWithSubmittedOnly: z.boolean().optional() }).strict();

/** Only a real boolean `true` counts while the state checks run; the shape is validated last. */
function wantsProceed(body: unknown): boolean {
  return (
    typeof body === 'object' &&
    body !== null &&
    (body as { proceedWithSubmittedOnly?: unknown }).proceedWithSubmittedOnly === true
  );
}

/** Contract 5.1 step 7: body validation runs after every state check. */
function assertValidBody(body: unknown): void {
  const parsed = generateBodySchema.safeParse(body ?? {});
  if (parsed.success) return;
  const details = parsed.error.issues.map((issue) => ({
    field: String(issue.path[0] ?? 'body'),
    rule: issue.code === 'unrecognized_keys' ? 'unknown_field' : 'invalid_type',
  }));
  throw validationError(details);
}

export async function generateDeck(
  deps: { store: DeckStore; notifier: DeckNotifier; now?: () => Date },
  roomCode: string,
  callerId: string,
  body: unknown = {},
): Promise<GenerateDeckResult> {
  const { store, notifier } = deps;
  const now = deps.now ?? (() => new Date());

  // Tx 1: revalidate, exclude pending participants, mark GENERATING.
  const plan = await store.withRoomLock(roomCode, async (tx) => {
    // Contract 5.1 order by construction: room (step 3) before round (step 4) before Host (step 5).
    const room = await tx.room();
    assertRoomAvailable(room, now());
    const round = await tx.round();
    const planned = planGeneration(
      round,
      room,
      await tx.caller(callerId),
      callerId,
      wantsProceed(body),
      now(),
    );
    assertValidBody(body);
    if (planned.kind === 'GO') {
      await tx.excludeParticipants(planned.excludeIds);
      await tx.lockInclusion();
      await tx.setPhase('GENERATING');
    }
    return planned;
  });
  if (plan.kind === 'EXISTING') return { created: false, deck: plan.deck };
  notifier.generating(plan.roundNo, plan.excludeIds);

  // Compute: one short locked read of the submitted criteria, then the engine outside any transaction.
  let outcome: ReturnType<typeof generateMasterDeck>;
  try {
    const round = await store.withRoomLock(roomCode, (tx) => tx.round());
    const criteria = round.participants
      .filter((p) => !p.excluded && p.submitted !== null)
      .map((p) => p.submitted as EngineCriteria);
    const radiusKm = Math.min(...criteria.map((c) => c.radiusKm));
    const places = await store.loadCandidates({ ...plan.room.referencePoint, radiusKm });
    // An empty catalog is a deployment problem, not "no match": do not record a No Match (it
    // would also block an unchanged retry once the data is loaded).
    if (places.length === 0 && (await store.catalogIsEmpty())) throw catalogUnavailable();
    outcome = generateMasterDeck({
      referencePoint: plan.room.referencePoint,
      criteria,
      places,
      excludedPlaceIds: plan.excludedPlaceIds,
    });
  } catch (error) {
    const unavailable = error instanceof AppError && error.code === 'CATALOG_UNAVAILABLE';
    // An empty catalog is a deployment condition, not a defect: warn instead of error.
    (unavailable ? console.warn : console.error)('[deck] generation failed while computing', {
      roomCode,
      roundNo: plan.roundNo,
      error,
    });
    return rollback(
      store,
      notifier,
      roomCode,
      plan.roundNo,
      unavailable ? catalogUnavailable() : generationFailed(),
    );
  }

  // Tx 2: re-check and finalize.
  try {
    const result = await store.withRoomLock(roomCode, async (tx) => {
      assertRoomAvailable(await tx.room(), now());
      const round = await tx.round();
      if (round.phase !== 'GENERATING') throw generationFailed();
      if (outcome.outcome === 'NO_MATCH') {
        await tx.saveNoMatch(submissionFingerprint(round.participants));
        await tx.setPhase('NO_MATCH');
        return { noMatch: true as const, ids: [] as string[], deck: null };
      }
      const deck: MasterDeckDto = {
        roundNo: round.roundNo,
        generatedAt: now().toISOString(),
        effectiveRadiusKm: outcome.effectiveRadiusKm,
        size: outcome.places.length,
        places: outcome.places,
      };
      await tx.saveDeck(deck, outcome.scores);
      await tx.setPhase('VOTING');
      const ids = round.participants
        .filter((p) => !p.excluded && !p.departed)
        .map((p) => p.participantId);
      return { noMatch: false as const, ids, deck };
    });
    if (result.noMatch) {
      notifier.noMatch(plan.roundNo);
      throw noMatchingPlaces();
    }
    notifier.ready(result.deck, result.ids);
    return { created: true, deck: plan.callerInRound ? result.deck : null };
  } catch (error) {
    if (error instanceof AppError) {
      if (error.code === 'NO_MATCHING_PLACES') throw error;
      if (error.code === 'ROOM_EXPIRED' || error.code === 'ROOM_CLOSED') {
        // The room is gone (contract 6.8: 410, no deck). Release the round anyway so that
        // /context/state never reports GENERATING for it. No deck:failed: the EPIC 1
        // room:expired / room:closed events end every EPIC 2 screen.
        await releaseRound(store, roomCode);
        throw error;
      }
    }
    console.error('[deck] generation failed while saving', {
      roomCode,
      roundNo: plan.roundNo,
      error,
    });
    return rollback(store, notifier, roomCode, plan.roundNo);
  }
}

/** GENERATING -> COLLECTING; a no-op for any other phase. */
async function releaseRound(store: DeckStore, roomCode: string): Promise<void> {
  await store.withRoomLock(roomCode, async (tx) => {
    if ((await tx.round()).phase === 'GENERATING') await tx.setPhase('COLLECTING');
  });
}

async function rollback(
  store: DeckStore,
  notifier: DeckNotifier,
  roomCode: string,
  roundNo: number,
  failure: AppError = generationFailed(),
): Promise<never> {
  try {
    await releaseRound(store, roomCode);
  } finally {
    notifier.failed(roundNo, failure.code === 'CATALOG_UNAVAILABLE' ? failure.code : undefined);
  }
  throw failure;
}
