import type { Place as PlaceRow } from '@prisma/client';

import type { Allergy, Cuisine, Dietary } from '../context/context.types.js';
import type { Place } from './place.types.js';

/** Database row → normalized Place. Tag columns are text[]; the seed only writes supported codes. */
export function toPlace(row: PlaceRow): Place {
  return {
    placeId: row.id,
    name: row.name,
    photoUrl: row.photoUrl,
    address: row.address,
    latitude: row.latitude,
    longitude: row.longitude,
    cuisineTags: row.cuisineTags as Cuisine[],
    priceLevel: row.priceLevel,
    typicalPriceVnd: row.typicalPriceVnd,
    rating: row.rating,
    menuPreview: row.menuPreview,
    menuUrl: row.menuUrl,
    dietarySupportTags: row.dietarySupportTags as Dietary[],
    allergenAccommodationTags: row.allergenAccommodationTags as Allergy[],
    metadataSource: row.metadataSource,
  };
}

/** Normalized Place → row data (used by the seed). */
export function toPlaceRow(place: Place): PlaceRow {
  return {
    id: place.placeId,
    name: place.name,
    photoUrl: place.photoUrl,
    address: place.address,
    latitude: place.latitude,
    longitude: place.longitude,
    cuisineTags: place.cuisineTags,
    priceLevel: place.priceLevel,
    typicalPriceVnd: place.typicalPriceVnd,
    rating: place.rating,
    menuPreview: place.menuPreview,
    menuUrl: place.menuUrl,
    dietarySupportTags: place.dietarySupportTags,
    allergenAccommodationTags: place.allergenAccommodationTags,
    metadataSource: place.metadataSource,
    createdAt: new Date(0),
  };
}
