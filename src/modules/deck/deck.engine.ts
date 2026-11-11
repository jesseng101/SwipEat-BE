import { EARTH_RADIUS_METERS, MASTER_DECK_MAX_SIZE } from '../../config/constants.js';
import type {
  Allergy,
  Budget,
  Cuisine,
  CuisineSelection,
  DeckPlaceDto,
  Dietary,
  RadiusKm,
} from '../context/context.types.js';
import type { Place } from '../place/place.types.js';

/**
 * Master Deck engine (E2-T07, contract Epic 2 §7, BR-09…BR-11, BR-16…BR-19).
 *
 * A pure, deterministic function: no database, clock, randomness or I/O. The same criteria and
 * the same candidate places always give the same deck in the same order (NFR-06), whatever order
 * the candidates arrive in. Hard constraints are never relaxed (NFR-07).
 */

export interface GeoPoint {
  latitude: number;
  longitude: number;
}

/** One submitted criteria record of a current-round participant (BR-04). */
export interface EngineCriteria {
  radiusKm: RadiusKm;
  budget: Budget;
  /** ["NO_PREFERENCE"] = no cuisine preference */
  cuisines: readonly CuisineSelection[];
  /** [] = no dietary constraint */
  dietary: readonly Dietary[];
  /** [] = no allergy */
  allergies: readonly Allergy[];
}

export interface DeckEngineInput {
  /** The room reference point from EPIC 1 (BR-10) */
  referencePoint: GeoPoint;
  /** Submitted criteria of the non-excluded current-round participants; never empty */
  criteria: readonly EngineCriteria[];
  /** Candidate places; the order does not matter */
  places: readonly Place[];
  /** Places to leave out (rematch hook, BA §17); empty in EPIC 2 */
  excludedPlaceIds?: readonly string[];
}

export type DeckEngineResult =
  | {
      outcome: 'DECK';
      effectiveRadiusKm: RadiusKm;
      places: DeckPlaceDto[];
      /** Total preference score of `places[i]`; stored with the deck, never sent (Spec §8.3) */
      scores: number[];
    }
  | { outcome: 'NO_MATCH'; effectiveRadiusKm: RadiusKm };

/** Straight-line (great-circle) distance in metres; earth radius 6 371 000 m (contract Epic 2 §7). */
export function haversineMeters(from: GeoPoint, to: GeoPoint): number {
  const toRad = (degrees: number) => (degrees * Math.PI) / 180;
  const dLat = toRad(to.latitude - from.latitude);
  const dLng = toRad(to.longitude - from.longitude);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(from.latitude)) * Math.cos(toRad(to.latitude)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_METERS * Math.asin(Math.min(1, Math.sqrt(a)));
}

/** VEGAN also satisfies VEGETARIAN; every other value needs its own verified tag (BR-09). */
function satisfiesDietary(place: Place, required: Dietary): boolean {
  const tags = place.dietarySupportTags;
  if (required === 'VEGETARIAN') return tags.includes('VEGETARIAN') || tags.includes('VEGAN');
  return tags.includes(required);
}

/** Unknown allergy safety counts as unsafe: only verified accommodation passes (BR-09). */
function satisfiesAllergy(place: Place, required: Allergy): boolean {
  return place.allergenAccommodationTags.includes(required);
}

/** BR-16: one point per participant whose budget matches, one per participant whose cuisine matches. */
function preferenceScore(place: Place, criteria: readonly EngineCriteria[]): number {
  let score = 0;
  for (const c of criteria) {
    if (
      c.budget !== 'NO_PREFERENCE' &&
      place.priceLevel !== null &&
      c.budget === place.priceLevel
    ) {
      score += 1;
    }
    const wantsCuisine = !c.cuisines.includes('NO_PREFERENCE');
    if (
      wantsCuisine &&
      c.cuisines.some((cuisine) => place.cuisineTags.includes(cuisine as Cuisine))
    ) {
      score += 1;
    }
  }
  return score;
}

interface Candidate {
  place: Place;
  score: number;
  distanceMeters: number;
}

/** BR-17: score desc, rated before unrated then rating desc, distance asc (unrounded), placeId asc. */
function compareCandidates(a: Candidate, b: Candidate): number {
  if (a.score !== b.score) return b.score - a.score;

  const ratingA = a.place.rating;
  const ratingB = b.place.rating;
  if (ratingA !== ratingB) {
    if (ratingA === null) return 1;
    if (ratingB === null) return -1;
    return ratingB - ratingA;
  }

  if (a.distanceMeters !== b.distanceMeters) return a.distanceMeters - b.distanceMeters;

  // Ordinal comparison on purpose: locale-dependent collation could differ between machines.
  if (a.place.placeId < b.place.placeId) return -1;
  return a.place.placeId > b.place.placeId ? 1 : 0;
}

export function generateMasterDeck(input: DeckEngineInput): DeckEngineResult {
  const { referencePoint, criteria, places, excludedPlaceIds = [] } = input;
  if (criteria.length === 0) {
    throw new RangeError('generateMasterDeck needs at least one submitted criteria record');
  }

  // BR-10: the smallest submitted maximum radius wins; a place outside it is ineligible.
  const effectiveRadiusKm = Math.min(...criteria.map((c) => c.radiusKm)) as RadiusKm;
  const maxMeters = effectiveRadiusKm * 1000;

  // A place must satisfy the constraints of every participant, i.e. their union.
  const requiredDietary = new Set(criteria.flatMap((c) => c.dietary));
  const requiredAllergies = new Set(criteria.flatMap((c) => c.allergies));
  const excluded = new Set(excludedPlaceIds);

  const eligible: Candidate[] = [];
  for (const place of places) {
    if (excluded.has(place.placeId)) continue;

    const distanceMeters = haversineMeters(referencePoint, place);
    if (distanceMeters > maxMeters) continue;
    if ([...requiredDietary].some((diet) => !satisfiesDietary(place, diet))) continue;
    if ([...requiredAllergies].some((allergy) => !satisfiesAllergy(place, allergy))) continue;

    eligible.push({ place, score: preferenceScore(place, criteria), distanceMeters });
  }

  // BR-19: never relax a hard constraint and never build an empty deck.
  if (eligible.length === 0) return { outcome: 'NO_MATCH', effectiveRadiusKm };

  // BR-17 / BR-18: order, then keep at most 20 (never pad with ineligible places).
  const top = [...eligible].sort(compareCandidates).slice(0, MASTER_DECK_MAX_SIZE);

  return {
    outcome: 'DECK',
    effectiveRadiusKm,
    // BR-20: an immutable snapshot – copies, not references to the catalog rows.
    places: top.map(({ place, distanceMeters }, index) => ({
      rank: index + 1,
      placeId: place.placeId,
      name: place.name,
      photoUrl: place.photoUrl,
      address: place.address,
      latitude: place.latitude,
      longitude: place.longitude,
      cuisineTags: [...place.cuisineTags],
      priceLevel: place.priceLevel,
      rating: place.rating,
      menuPreview: place.menuPreview,
      menuUrl: place.menuUrl,
      dietarySupportTags: [...place.dietarySupportTags],
      allergenAccommodationTags: [...place.allergenAccommodationTags],
      distanceKm: Math.round(distanceMeters / 100) / 10,
      metadataSource: place.metadataSource,
    })),
    scores: top.map(({ score }) => score),
  };
}
