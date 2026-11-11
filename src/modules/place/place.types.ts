import type { Allergy, Cuisine, Dietary, PriceLevel } from '../context/context.types.js';

/**
 * Normalized place shape (docs/place-data-decision.md §5). T03 stores it, the
 * Master Deck engine (T07) reads it and never sees provider-specific values.
 * Field names follow the Place Card schema (BA §13).
 */
export interface Place {
  /** Stable id, e.g. "seed-hcmut1-001" – also the final ranking tie-break */
  placeId: string;
  name: string;
  photoUrl: string;
  address: string;
  latitude: number;
  longitude: number;
  /** 1–3 codes; a place whose provider cuisine could not be mapped keeps [] */
  cuisineTags: Cuisine[];
  /** Null = unknown: never earns a budget point, never excluded */
  priceLevel: PriceLevel | null;
  /**
   * Estimated typical spend per person in VND, the source of `priceLevel` (BR-17). Catalog only:
   * never part of the Place Card; null when unknown.
   */
  typicalPriceVnd: number | null;
  /** 0.0–5.0, one decimal; null sorts after every rated place */
  rating: number | null;
  menuPreview: string;
  menuUrl: string | null;
  /** Verified dietary support only */
  dietarySupportTags: Dietary[];
  /** Allergens the place can verifiably serve a meal free of; missing = unknown = unsafe */
  allergenAccommodationTags: Allergy[];
  /** Provenance, "TEAM_SEED" for the MVP */
  metadataSource: string;
}

export interface PlaceSearchArea {
  latitude: number;
  longitude: number;
  /** Candidates farther than this from the point may be left out; closer ones must all be returned */
  radiusKm: number;
}

/**
 * Source of candidate places. The MVP uses LocalSeedProvider (places table);
 * a real provider can be added later behind the same interface and a mapper
 * (place.mapping.ts) without touching the ranking rules.
 */
export interface PlaceProvider {
  /**
   * Returns every place that may lie within `area`. Implementations may return a
   * superset (a bounding box); the engine applies the exact Haversine check.
   */
  findCandidates(area: PlaceSearchArea): Promise<Place[]>;
}
