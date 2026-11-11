// src/modules/context/context.validation.ts
// Criteria validation according to docs/api-contract-epic2.md §5.2 and BA §2.4, §10.

import { type ErrorDetail, validationError } from '../../common/errors.js';
import {
  ALLERGY_OPTIONS,
  BUDGET_OPTIONS,
  CUISINE_OPTIONS,
  DIETARY_OPTIONS,
  RADIUS_KM_OPTIONS,
} from '../../config/constants.js';
import type {
  Allergy,
  Budget,
  CriteriaInput,
  CuisineSelection,
  Dietary,
  RadiusKm,
} from './context.types.js';

const ALLOWED_KEYS = new Set(['radiusKm', 'budget', 'cuisines', 'dietary', 'allergies']);

export function validateCriteriaInput(body: unknown, isSubmit: boolean): CriteriaInput {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw validationError([], 'Request body must be a JSON object.');
  }

  const record = body as Record<string, unknown>;
  const details: ErrorDetail[] = [];
  const messages: string[] = [];

  function addError(field: string, rule: string, message: string) {
    if (!details.some((d) => d.field === field)) {
      details.push({ field, rule });
      messages.push(message);
    }
  }

  // Check for unknown keys
  for (const key of Object.keys(record)) {
    if (!ALLOWED_KEYS.has(key)) {
      addError(key, 'invalid_type', `Unknown field '${key}'.`);
    }
  }

  // 1. radiusKm (§5.2: not one of 1, 3, 5, 10, 15 (e.g. 2, "5", -1) -> unsupported_value)
  const radius = record.radiusKm;
  if (radius === undefined || radius === null) {
    if (isSubmit) {
      addError('radiusKm', 'required', 'Choose a maximum travel distance.');
    }
  } else if (typeof radius === 'boolean' || (typeof radius === 'object' && radius !== null)) {
    addError('radiusKm', 'invalid_type', 'Radius must be a number.');
  } else if (
    typeof radius === 'number' &&
    Number.isInteger(radius) &&
    RADIUS_KM_OPTIONS.includes(radius as RadiusKm)
  ) {
    // Valid radius
  } else {
    // "5", 2, -1, 3.5, etc. are unsupported_value per §5.2
    addError(
      'radiusKm',
      'unsupported_value',
      'Maximum travel distance must be 1, 3, 5, 10, or 15 km.',
    );
  }

  // 2. budget
  const budget = record.budget;
  if (budget === undefined || budget === null) {
    if (isSubmit) {
      addError('budget', 'required', 'Select a budget preference.');
    }
  } else if (typeof budget !== 'string') {
    addError('budget', 'invalid_type', 'Budget must be a string.');
  } else if (!BUDGET_OPTIONS.includes(budget as Budget)) {
    addError('budget', 'unsupported_value', 'Choose a supported budget preference.');
  }

  // 3. cuisines
  const cuisines = record.cuisines;
  if (cuisines === undefined || !Array.isArray(cuisines)) {
    addError('cuisines', 'invalid_type', 'Cuisines must be an array.');
  } else {
    if (isSubmit && cuisines.length === 0) {
      addError('cuisines', 'required', 'Select at least one cuisine or choose No preference.');
    } else {
      let hasInvalidType = false;
      for (const item of cuisines) {
        if (typeof item !== 'string') {
          hasInvalidType = true;
          break;
        }
      }
      if (hasInvalidType) {
        addError('cuisines', 'invalid_type', 'Each cuisine must be a string.');
      } else {
        const unique = new Set(cuisines);
        if (unique.size !== cuisines.length) {
          addError('cuisines', 'duplicate', 'Cuisine selections contain duplicate entries.');
        } else if (cuisines.includes('NO_PREFERENCE') && cuisines.length > 1) {
          addError(
            'cuisines',
            'contradictory',
            'Cannot select cuisines together with No preference.',
          );
        } else {
          const supported = (CUISINE_OPTIONS as readonly string[]).concat('NO_PREFERENCE');
          const hasUnsupported = cuisines.some((c) => !supported.includes(c));
          if (hasUnsupported) {
            addError('cuisines', 'unsupported_value', 'Choose supported cuisines.');
          }
        }
      }
    }
  }

  // 4. dietary
  const dietary = record.dietary;
  if (dietary === undefined || !Array.isArray(dietary)) {
    addError('dietary', 'invalid_type', 'Dietary must be an array.');
  } else {
    let hasInvalidType = false;
    for (const item of dietary) {
      if (typeof item !== 'string') {
        hasInvalidType = true;
        break;
      }
    }
    if (hasInvalidType) {
      addError('dietary', 'invalid_type', 'Each dietary restriction must be a string.');
    } else {
      const unique = new Set(dietary);
      if (unique.size !== dietary.length) {
        addError('dietary', 'duplicate', 'Dietary restrictions contain duplicate entries.');
      } else {
        const hasUnsupported = dietary.some(
          (d) => !(DIETARY_OPTIONS as readonly string[]).includes(d),
        );
        if (hasUnsupported) {
          addError(
            'dietary',
            'unsupported_value',
            'Dietary restrictions must come from the supported list.',
          );
        }
      }
    }
  }

  // 5. allergies
  const allergies = record.allergies;
  if (allergies === undefined || !Array.isArray(allergies)) {
    addError('allergies', 'invalid_type', 'Allergies must be an array.');
  } else {
    let hasInvalidType = false;
    for (const item of allergies) {
      if (typeof item !== 'string') {
        hasInvalidType = true;
        break;
      }
    }
    if (hasInvalidType) {
      addError('allergies', 'invalid_type', 'Each allergy constraint must be a string.');
    } else {
      const unique = new Set(allergies);
      if (unique.size !== allergies.length) {
        addError('allergies', 'duplicate', 'Allergy constraints contain duplicate entries.');
      } else {
        const hasUnsupported = allergies.some(
          (a) => !(ALLERGY_OPTIONS as readonly string[]).includes(a),
        );
        if (hasUnsupported) {
          addError(
            'allergies',
            'unsupported_value',
            'Allergy constraints must come from the supported list.',
          );
        }
      }
    }
  }

  if (details.length > 0) {
    throw validationError(details, messages[0]);
  }

  return {
    radiusKm: (radius ?? null) as RadiusKm | null,
    budget: (budget ?? null) as Budget | null,
    cuisines: cuisines as CuisineSelection[],
    dietary: dietary as Dietary[],
    allergies: allergies as Allergy[],
  };
}
