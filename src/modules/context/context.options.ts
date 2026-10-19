import {
  ALLERGY_LABELS,
  ALLERGY_OPTIONS,
  BUDGET_LABELS,
  BUDGET_OPTIONS,
  CUISINE_LABELS,
  CUISINE_OPTIONS,
  DIETARY_LABELS,
  DIETARY_OPTIONS,
  MASTER_DECK_MAX_SIZE,
  MIN_ROUND_PARTICIPANTS,
  MIN_SUBMISSIONS_TO_GENERATE,
  RADIUS_KM_OPTIONS,
} from '../../config/constants.js';
import type { ContextOptionsDto } from './context.types.js';

/**
 * FR-06…FR-10: the supported values the criteria form offers and the API accepts
 * (BR-05). Static, so it is built once; callers must not mutate the result.
 */
export function buildContextOptions(): ContextOptionsDto {
  return {
    radiusKm: RADIUS_KM_OPTIONS.map((value) => ({ value, label: `${value} km` })),
    budget: BUDGET_OPTIONS.map((value) => ({ value, label: BUDGET_LABELS[value] })),
    cuisines: [
      { value: 'NO_PREFERENCE', label: CUISINE_LABELS.NO_PREFERENCE },
      ...CUISINE_OPTIONS.map((value) => ({ value, label: CUISINE_LABELS[value] })),
    ],
    dietary: DIETARY_OPTIONS.map((value) => ({ value, label: DIETARY_LABELS[value] })),
    allergies: ALLERGY_OPTIONS.map((value) => ({ value, label: ALLERGY_LABELS[value] })),
    maxDeckSize: MASTER_DECK_MAX_SIZE,
    minParticipants: MIN_ROUND_PARTICIPANTS,
    minSubmissions: MIN_SUBMISSIONS_TO_GENERATE,
  };
}
