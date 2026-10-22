// src/modules/context/context.mapper.ts
// Maps Prisma models to API contract DTOs (docs/api-contract-epic2.md §4).

import type { CriteriaRecord, DeckPlace, MasterDeck } from '@prisma/client';
import type {
  Allergy,
  Budget,
  Cuisine,
  CuisineSelection,
  DeckPlaceDto,
  Dietary,
  MasterDeckDto,
  MyCriteriaDto,
  PriceLevel,
  RadiusKm,
} from './context.types.js';

export function toMyCriteriaDto(record: CriteriaRecord): MyCriteriaDto {
  return {
    radiusKm: (record.radiusKm ?? null) as RadiusKm | null,
    budget: (record.budget ?? null) as Budget | null,
    cuisines: record.cuisines as CuisineSelection[],
    dietary: record.dietary as Dietary[],
    allergies: record.allergies as Allergy[],
    status: record.status,
    version: record.version,
    submittedAt: record.submittedAt ? record.submittedAt.toISOString() : null,
    updatedAt: record.updatedAt.toISOString(),
  };
}

export function toDeckPlaceDto(place: DeckPlace): DeckPlaceDto {
  return {
    rank: place.rank,
    placeId: place.placeId,
    name: place.name,
    photoUrl: place.photoUrl,
    address: place.address,
    latitude: place.latitude,
    longitude: place.longitude,
    cuisineTags: place.cuisineTags as Cuisine[],
    priceLevel: (place.priceLevel ?? null) as PriceLevel | null,
    rating: place.rating,
    menuPreview: place.menuPreview,
    menuUrl: place.menuUrl,
    dietarySupportTags: place.dietarySupportTags as Dietary[],
    allergenAccommodationTags: place.allergenAccommodationTags as Allergy[],
    distanceKm: place.distanceKm,
    metadataSource: place.metadataSource,
  };
}

export function toMasterDeckDto(deck: MasterDeck & { places: DeckPlace[] }): MasterDeckDto {
  return {
    roundNo: 1, // overwritten by caller with round.roundNo
    generatedAt: deck.generatedAt.toISOString(),
    effectiveRadiusKm: deck.effectiveRadiusKm as RadiusKm,
    size: deck.size,
    places: deck.places.sort((a, b) => a.rank - b.rank).map(toDeckPlaceDto),
  };
}
