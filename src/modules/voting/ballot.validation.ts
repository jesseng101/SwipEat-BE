// Request-shape validation for POST /rooms/:roomCode/voting/ballot
// (docs/api-contract-epic3.md section 4.3.3 step 1). Content rules live in ballot.submit.ts.

import { type ErrorDetail, validationError } from '../../common/errors.js';
import type { BallotDecision } from '../ballot/ballot.types.js';

export interface SubmitBallotInput {
  roundId: string;
  deckId: string;
  deckVersion: number;
  choices: Array<{ placeId: string; decision: BallotDecision }>;
  superLikePlaceId: string | null;
  submissionIdentity: string | null;
}

const ALLOWED_KEYS = new Set([
  'roundId',
  'deckId',
  'deckVersion',
  'choices',
  'superLikePlaceId',
  'submissionIdentity',
]);
const CHOICE_KEYS = new Set(['placeId', 'decision']);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_CHOICES = 20;
const MAX_PLACE_ID = 64;
const MAX_SUBMISSION_IDENTITY = 64;

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** Validates the body shape only; never looks at the deck. Throws 400 VALIDATION_ERROR. */
export function validateSubmitBallotBody(body: unknown): SubmitBallotInput {
  if (!isPlainObject(body)) {
    throw validationError(
      [{ field: 'body', rule: 'invalid_type' }],
      'Request body must be a JSON object.',
    );
  }

  const details: ErrorDetail[] = [];
  const add = (field: string, rule: string) => {
    if (!details.some((d) => d.field === field)) details.push({ field, rule });
  };

  for (const key of Object.keys(body)) {
    if (!ALLOWED_KEYS.has(key)) add(key, 'unknown_field');
  }

  for (const key of ['roundId', 'deckId'] as const) {
    const v = body[key];
    if (v === undefined || v === null) add(key, 'required');
    else if (typeof v !== 'string' || !UUID.test(v)) add(key, 'invalid_type');
  }

  const version = body.deckVersion;
  if (version === undefined || version === null) add('deckVersion', 'required');
  else if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) {
    add('deckVersion', 'invalid_type');
  }

  const choices: SubmitBallotInput['choices'] = [];
  const rawChoices = body.choices;
  if (rawChoices === undefined || rawChoices === null) add('choices', 'required');
  else if (!Array.isArray(rawChoices)) add('choices', 'invalid_type');
  else if (rawChoices.length === 0) add('choices', 'required');
  else if (rawChoices.length > MAX_CHOICES) add('choices', 'too_many');
  else {
    rawChoices.forEach((item: unknown, i) => {
      if (!isPlainObject(item)) {
        add(`choices.${i}`, 'invalid_type');
        return;
      }
      for (const key of Object.keys(item)) {
        if (!CHOICE_KEYS.has(key)) add(`choices.${i}.${key}`, 'unknown_field');
      }
      const { placeId, decision } = item;
      let ok = true;
      if (placeId === undefined || placeId === null) {
        add(`choices.${i}.placeId`, 'required');
        ok = false;
      } else if (
        typeof placeId !== 'string' ||
        placeId.length === 0 ||
        placeId.length > MAX_PLACE_ID
      ) {
        add(`choices.${i}.placeId`, 'invalid_type');
        ok = false;
      }
      if (decision === undefined || decision === null) {
        add(`choices.${i}.decision`, 'required');
        ok = false;
      } else if (typeof decision !== 'string') {
        add(`choices.${i}.decision`, 'invalid_type');
        ok = false;
      } else if (decision !== 'LIKE' && decision !== 'PASS') {
        add(`choices.${i}.decision`, 'unsupported_value');
        ok = false;
      }
      if (ok) choices.push({ placeId: placeId as string, decision: decision as BallotDecision });
    });
  }

  // Required key, value null or a non-blank string. Neither an omitted key nor an empty/blank
  // string means "no Super Like"; only an explicit null does.
  const superLike = body.superLikePlaceId;
  if (!('superLikePlaceId' in body) || superLike === undefined) add('superLikePlaceId', 'required');
  else if (
    superLike !== null &&
    (typeof superLike !== 'string' ||
      superLike.trim().length === 0 ||
      superLike.length > MAX_PLACE_ID)
  ) {
    add('superLikePlaceId', 'invalid_type');
  }

  const identity = body.submissionIdentity;
  if (identity !== undefined && identity !== null) {
    if (typeof identity !== 'string' || identity.length > MAX_SUBMISSION_IDENTITY) {
      add('submissionIdentity', 'invalid_type');
    }
  }

  if (details.length > 0) throw validationError(details);

  return {
    roundId: body.roundId as string,
    deckId: body.deckId as string,
    deckVersion: body.deckVersion as number,
    choices,
    superLikePlaceId: (superLike as string | null) ?? null,
    submissionIdentity: (identity as string | null | undefined) ?? null,
  };
}
