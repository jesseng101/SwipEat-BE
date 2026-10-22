// src/modules/deck/deck.service.ts
// T08 – Generate Master Deck orchestration (API contract Epic 2, section 6.8).
//
// The rules (check order, exclusion, fingerprint, state transitions, failure rollback) live here
// and talk to storage only through the `DeckStore` port. The Prisma adapter is added with the
// Round / CriteriaRecord / MasterDeck tables of T02; until then the tests use an in-memory store.

import {
  AppError,
  confirmationRequired,
  criteriaUnchanged,
  generationFailed,
  generationInProgress,
  noMatchingPlaces,
  notEnoughParticipants,
  notEnoughSubmissions,
  notHost,
} from '../../common/errors.js';
import { MIN_ROUND_PARTICIPANTS, MIN_SUBMISSIONS_TO_GENERATE } from '../../config/constants.js';
import { assertRoomAvailable } from '../context/context.state.js';
import type { MasterDeckDto, RoundPhase } from '../context/context.types.js';
import type { Place } from '../place/place.types.js';
import { generateMasterDeck, type EngineCriteria, type GeoPoint } from './deck.engine.js';

export interface RoundParticipant {
  participantId: string;
  excluded: boolean;
  /** Present only when the participant submitted */
  submitted: EngineCriteria | null;
  /** Criteria `version`, used for the fingerprint */
  criteriaVersion: number;
}

export interface RoundState {
  roundNo: number;
  phase: RoundPhase;
  excludedPlaceIds: string[];
  lastNoMatchFingerprint: string | null;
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
  setPhase(phase: RoundPhase): Promise<void>;
  saveDeck(deck: MasterDeckDto): Promise<void>;
  saveNoMatch(fingerprint: string): Promise<void>;
}

export interface DeckStore {
  withRoomLock<T>(roomCode: string, fn: (tx: DeckTx) => Promise<T>): Promise<T>;
  /** Bounding area from the reference point and the effective (smallest submitted) radius */
  loadCandidates(area: { latitude: number; longitude: number; radiusKm: number }): Promise<Place[]>;
}

export interface DeckNotifier {
  /** `excludedParticipantIds` are the pending participants dropped at Proceed (may be empty) */
  generating(roundNo: number, excludedParticipantIds: string[]): void;
  ready(deck: MasterDeckDto, participantIds: string[]): void;
  noMatch(roundNo: number): void;
  failed(roundNo: number): void;
}

export interface GenerateDeckResult {
  created: boolean;
  /** Null for a Host who is not a current-round participant (contract 6.8) */
  deck: MasterDeckDto | null;
}

/** Stable identity of the submission set: who took part and which saved version each had. */
export function submissionFingerprint(participants: readonly RoundParticipant[]): string {
  return participants
    .filter((p) => !p.excluded && p.submitted !== null)
    .map((p) => `${p.participantId}:${p.criteriaVersion}`)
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
  if (round.phase === 'DECK_READY' && round.deck) {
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

export async function generateDeck(
  deps: { store: DeckStore; notifier: DeckNotifier; now?: () => Date },
  roomCode: string,
  callerId: string,
  body: { proceedWithSubmittedOnly?: boolean } = {},
): Promise<GenerateDeckResult> {
  const { store, notifier } = deps;
  const now = deps.now ?? (() => new Date());

  // Tx 1: revalidate, exclude pending participants, mark GENERATING.
  const plan = await store.withRoomLock(roomCode, async (tx) => {
    const planned = planGeneration(
      await tx.round(),
      await tx.room(),
      await tx.caller(callerId),
      callerId,
      body.proceedWithSubmittedOnly === true,
      now(),
    );
    if (planned.kind === 'GO') {
      await tx.excludeParticipants(planned.excludeIds);
      await tx.setPhase('GENERATING');
    }
    return planned;
  });
  if (plan.kind === 'EXISTING') return { created: false, deck: plan.deck };
  notifier.generating(plan.roundNo, plan.excludeIds);

  // Compute without a transaction.
  let outcome: ReturnType<typeof generateMasterDeck>;
  try {
    const round = await store.withRoomLock(roomCode, (tx) => tx.round());
    const criteria = round.participants
      .filter((p) => !p.excluded && p.submitted !== null)
      .map((p) => p.submitted as EngineCriteria);
    const radiusKm = Math.min(...criteria.map((c) => c.radiusKm));
    const places = await store.loadCandidates({ ...plan.room.referencePoint, radiusKm });
    outcome = generateMasterDeck({
      referencePoint: plan.room.referencePoint,
      criteria,
      places,
      excludedPlaceIds: plan.excludedPlaceIds,
    });
  } catch {
    return rollback(store, notifier, roomCode, plan.roundNo);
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
      await tx.saveDeck(deck);
      await tx.setPhase('DECK_READY');
      const ids = round.participants.filter((p) => !p.excluded).map((p) => p.participantId);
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
      if (['NO_MATCHING_PLACES', 'ROOM_EXPIRED', 'ROOM_CLOSED'].includes(error.code)) throw error;
    }
    return rollback(store, notifier, roomCode, plan.roundNo);
  }
}

async function rollback(
  store: DeckStore,
  notifier: DeckNotifier,
  roomCode: string,
  roundNo: number,
): Promise<never> {
  try {
    await store.withRoomLock(roomCode, async (tx) => {
      if ((await tx.round()).phase === 'GENERATING') await tx.setPhase('COLLECTING');
    });
  } finally {
    notifier.failed(roundNo);
  }
  throw generationFailed();
}
