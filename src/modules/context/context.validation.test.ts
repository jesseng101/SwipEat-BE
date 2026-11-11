// src/modules/context/context.validation.test.ts
// Unit tests for criteria input validation (docs/api-contract-epic2.md §5.2).

import { describe, expect, it } from 'vitest';
import { AppError } from '../../common/errors.js';
import { validateCriteriaInput } from './context.validation.js';

describe('validateCriteriaInput', () => {
  describe('Draft mode (isSubmit = false)', () => {
    it('accepts an empty/partial valid draft', () => {
      const result = validateCriteriaInput(
        {
          radiusKm: null,
          budget: null,
          cuisines: [],
          dietary: [],
          allergies: [],
        },
        false,
      );
      expect(result).toEqual({
        radiusKm: null,
        budget: null,
        cuisines: [],
        dietary: [],
        allergies: [],
      });
    });

    it('accepts valid partial fields in a draft', () => {
      const result = validateCriteriaInput(
        {
          radiusKm: 5,
          budget: 'BUDGET',
          cuisines: ['VIETNAMESE', 'JAPANESE'],
          dietary: ['VEGETARIAN'],
          allergies: ['PEANUTS'],
        },
        false,
      );
      expect(result.radiusKm).toBe(5);
      expect(result.budget).toBe('BUDGET');
      expect(result.cuisines).toEqual(['VIETNAMESE', 'JAPANESE']);
    });

    it('rejects unsupported radiusKm', () => {
      expect(() =>
        validateCriteriaInput(
          {
            radiusKm: 2,
            budget: null,
            cuisines: [],
            dietary: [],
            allergies: [],
          },
          false,
        ),
      ).toThrowError(AppError);

      try {
        validateCriteriaInput(
          {
            radiusKm: 2,
            budget: null,
            cuisines: [],
            dietary: [],
            allergies: [],
          },
          false,
        );
      } catch (err) {
        const appErr = err as AppError;
        expect(appErr.code).toBe('VALIDATION_ERROR');
        expect(appErr.details).toEqual([{ field: 'radiusKm', rule: 'unsupported_value' }]);
      }
    });

    it('rejects radiusKm "5" as unsupported_value (§5.2 table)', () => {
      try {
        validateCriteriaInput(
          {
            radiusKm: '5',
            budget: null,
            cuisines: [],
            dietary: [],
            allergies: [],
          },
          false,
        );
      } catch (err) {
        const appErr = err as AppError;
        expect(appErr.code).toBe('VALIDATION_ERROR');
        expect(appErr.details).toEqual([{ field: 'radiusKm', rule: 'unsupported_value' }]);
      }
    });

    it('rejects unsupported budget preference', () => {
      try {
        validateCriteriaInput(
          {
            radiusKm: null,
            budget: 'CHEAP',
            cuisines: [],
            dietary: [],
            allergies: [],
          },
          false,
        );
      } catch (err) {
        const appErr = err as AppError;
        expect(appErr.code).toBe('VALIDATION_ERROR');
        expect(appErr.details).toEqual([{ field: 'budget', rule: 'unsupported_value' }]);
      }
    });

    it('rejects duplicate cuisines', () => {
      try {
        validateCriteriaInput(
          {
            radiusKm: null,
            budget: null,
            cuisines: ['VIETNAMESE', 'VIETNAMESE'],
            dietary: [],
            allergies: [],
          },
          false,
        );
      } catch (err) {
        const appErr = err as AppError;
        expect(appErr.code).toBe('VALIDATION_ERROR');
        expect(appErr.details).toEqual([{ field: 'cuisines', rule: 'duplicate' }]);
      }
    });

    it('rejects contradictory cuisines (NO_PREFERENCE + specific cuisine)', () => {
      try {
        validateCriteriaInput(
          {
            radiusKm: null,
            budget: null,
            cuisines: ['NO_PREFERENCE', 'KOREAN'],
            dietary: [],
            allergies: [],
          },
          false,
        );
      } catch (err) {
        const appErr = err as AppError;
        expect(appErr.code).toBe('VALIDATION_ERROR');
        expect(appErr.details).toEqual([{ field: 'cuisines', rule: 'contradictory' }]);
      }
    });

    it('rejects unsupported dietary options', () => {
      try {
        validateCriteriaInput(
          {
            radiusKm: null,
            budget: null,
            cuisines: [],
            dietary: ['KETO'],
            allergies: [],
          },
          false,
        );
      } catch (err) {
        const appErr = err as AppError;
        expect(appErr.code).toBe('VALIDATION_ERROR');
        expect(appErr.details).toEqual([{ field: 'dietary', rule: 'unsupported_value' }]);
      }
    });

    it('rejects unsupported allergy free text', () => {
      try {
        validateCriteriaInput(
          {
            radiusKm: null,
            budget: null,
            cuisines: [],
            dietary: [],
            allergies: ['NO_SPICY'],
          },
          false,
        );
      } catch (err) {
        const appErr = err as AppError;
        expect(appErr.code).toBe('VALIDATION_ERROR');
        expect(appErr.details).toEqual([{ field: 'allergies', rule: 'unsupported_value' }]);
      }
    });

    it('rejects unknown body fields', () => {
      try {
        validateCriteriaInput(
          {
            radiusKm: null,
            budget: null,
            cuisines: [],
            dietary: [],
            allergies: [],
            extraField: 123,
          },
          false,
        );
      } catch (err) {
        const appErr = err as AppError;
        expect(appErr.code).toBe('VALIDATION_ERROR');
        expect(appErr.details).toEqual([{ field: 'extraField', rule: 'invalid_type' }]);
      }
    });
  });

  describe('Submit mode (isSubmit = true)', () => {
    it('rejects missing radiusKm', () => {
      try {
        validateCriteriaInput(
          {
            radiusKm: null,
            budget: 'MODERATE',
            cuisines: ['NO_PREFERENCE'],
            dietary: [],
            allergies: [],
          },
          true,
        );
      } catch (err) {
        const appErr = err as AppError;
        expect(appErr.code).toBe('VALIDATION_ERROR');
        expect(appErr.details).toEqual([{ field: 'radiusKm', rule: 'required' }]);
      }
    });

    it('rejects missing budget', () => {
      try {
        validateCriteriaInput(
          {
            radiusKm: 3,
            budget: null,
            cuisines: ['NO_PREFERENCE'],
            dietary: [],
            allergies: [],
          },
          true,
        );
      } catch (err) {
        const appErr = err as AppError;
        expect(appErr.code).toBe('VALIDATION_ERROR');
        expect(appErr.details).toEqual([{ field: 'budget', rule: 'required' }]);
      }
    });

    it('rejects empty cuisines array', () => {
      try {
        validateCriteriaInput(
          {
            radiusKm: 3,
            budget: 'BUDGET',
            cuisines: [],
            dietary: [],
            allergies: [],
          },
          true,
        );
      } catch (err) {
        const appErr = err as AppError;
        expect(appErr.code).toBe('VALIDATION_ERROR');
        expect(appErr.details).toEqual([{ field: 'cuisines', rule: 'required' }]);
      }
    });

    it('accepts submission with empty dietary and allergy lists (AC-02.3)', () => {
      const result = validateCriteriaInput(
        {
          radiusKm: 5,
          budget: 'NO_PREFERENCE',
          cuisines: ['NO_PREFERENCE'],
          dietary: [],
          allergies: [],
        },
        true,
      );
      expect(result.radiusKm).toBe(5);
      expect(result.budget).toBe('NO_PREFERENCE');
      expect(result.cuisines).toEqual(['NO_PREFERENCE']);
      expect(result.dietary).toEqual([]);
      expect(result.allergies).toEqual([]);
    });

    it('reports multiple validation errors together', () => {
      try {
        validateCriteriaInput(
          {
            radiusKm: null,
            budget: null,
            cuisines: [],
            dietary: ['INVALID'],
            allergies: [],
          },
          true,
        );
      } catch (err) {
        const appErr = err as AppError;
        expect(appErr.code).toBe('VALIDATION_ERROR');
        expect(appErr.details).toEqual([
          { field: 'radiusKm', rule: 'required' },
          { field: 'budget', rule: 'required' },
          { field: 'cuisines', rule: 'required' },
          { field: 'dietary', rule: 'unsupported_value' },
        ]);
      }
    });
  });
});
