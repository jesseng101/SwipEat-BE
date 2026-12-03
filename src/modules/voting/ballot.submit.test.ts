import { Prisma } from '@prisma/client';
import { describe, expect, it } from 'vitest';

import { AppError } from '../../common/errors.js';
import { findBallotContentProblems, isParticipantForeignKeyViolation } from './ballot.submit.js';
import { validateSubmitBallotBody, type SubmitBallotInput } from './ballot.validation.js';

const UUID_A = '5e1d7c3a-0b2f-4c8e-9d61-0123456789ab';
const UUID_B = 'c4b8e219-5d31-4e78-9e12-321456789abc';

const validBody = () => ({
  roundId: UUID_A,
  deckId: UUID_B,
  deckVersion: 1,
  choices: [
    { placeId: 'p1', decision: 'LIKE' },
    { placeId: 'p2', decision: 'PASS' },
  ],
  superLikePlaceId: 'p1',
  submissionIdentity: 'abc',
});

function detailsOf(body: unknown) {
  try {
    validateSubmitBallotBody(body);
  } catch (err) {
    expect(err).toBeInstanceOf(AppError);
    expect((err as AppError).code).toBe('VALIDATION_ERROR');
    expect((err as AppError).httpStatus).toBe(400);
    return (err as AppError).details ?? [];
  }
  throw new Error('expected validation error');
}

describe('validateSubmitBallotBody', () => {
  it('accepts a valid body and a null Super Like without submissionIdentity', () => {
    const body: Record<string, unknown> = { ...validBody(), superLikePlaceId: null };
    delete body.submissionIdentity;
    const parsed = validateSubmitBallotBody(body);
    expect(parsed.superLikePlaceId).toBeNull();
    expect(parsed.submissionIdentity).toBeNull();
  });

  it('rejects a non-object body', () => {
    expect(detailsOf(null)).toEqual([{ field: 'body', rule: 'invalid_type' }]);
    expect(detailsOf([])).toEqual([{ field: 'body', rule: 'invalid_type' }]);
  });

  it('flags missing required fields, including an omitted superLikePlaceId', () => {
    const details = detailsOf({});
    expect(details.map((d) => d.field).sort()).toEqual(
      ['choices', 'deckId', 'deckVersion', 'roundId', 'superLikePlaceId'].sort(),
    );
    expect(details.every((d) => d.rule === 'required')).toBe(true);
  });

  it('flags unknown fields, including participantId (TD-1)', () => {
    expect(detailsOf({ ...validBody(), participantId: UUID_A })).toEqual([
      { field: 'participantId', rule: 'unknown_field' },
    ]);
  });

  it.each(['', '   '])(
    'rejects a blank superLikePlaceId (%j) instead of treating it as null',
    (v) => {
      expect(detailsOf({ ...validBody(), superLikePlaceId: v })).toEqual([
        { field: 'superLikePlaceId', rule: 'invalid_type' },
      ]);
    },
  );

  it('flags wrong types', () => {
    const details = detailsOf({
      ...validBody(),
      roundId: 'nope',
      deckVersion: 0,
      superLikePlaceId: 5,
      submissionIdentity: 'x'.repeat(65),
    });
    expect(details).toEqual(
      expect.arrayContaining([
        { field: 'roundId', rule: 'invalid_type' },
        { field: 'deckVersion', rule: 'invalid_type' },
        { field: 'superLikePlaceId', rule: 'invalid_type' },
        { field: 'submissionIdentity', rule: 'invalid_type' },
      ]),
    );
  });

  it('flags unsupported decisions and bad choice items by index', () => {
    const details = detailsOf({
      ...validBody(),
      choices: [{ placeId: 'p1', decision: 'MAYBE' }, 'x', { placeId: 'p2' }],
    });
    expect(details).toEqual([
      { field: 'choices.0.decision', rule: 'unsupported_value' },
      { field: 'choices.1', rule: 'invalid_type' },
      { field: 'choices.2.decision', rule: 'required' },
    ]);
  });

  it('flags more than 20 choices and an empty array', () => {
    const many = Array.from({ length: 21 }, (_, i) => ({ placeId: `p${i}`, decision: 'PASS' }));
    expect(detailsOf({ ...validBody(), choices: many })).toEqual([
      { field: 'choices', rule: 'too_many' },
    ]);
    expect(detailsOf({ ...validBody(), choices: [] })).toEqual([
      { field: 'choices', rule: 'required' },
    ]);
  });
});

const input = (over: Partial<SubmitBallotInput>): SubmitBallotInput => ({
  roundId: UUID_A,
  deckId: UUID_B,
  deckVersion: 1,
  choices: [
    { placeId: 'p1', decision: 'LIKE' },
    { placeId: 'p2', decision: 'PASS' },
  ],
  superLikePlaceId: null,
  submissionIdentity: null,
  ...over,
});

describe('findBallotContentProblems', () => {
  const deck = ['p1', 'p2'];

  it('accepts complete ballots, including all PASS with no Super Like', () => {
    expect(findBallotContentProblems(input({}), deck)).toEqual([]);
    expect(
      findBallotContentProblems(
        input({
          choices: [
            { placeId: 'p2', decision: 'PASS' },
            { placeId: 'p1', decision: 'PASS' },
          ],
        }),
        deck,
      ),
    ).toEqual([]);
  });

  it('reports INCOMPLETE and never treats a missing place as PASS', () => {
    const problems = findBallotContentProblems(
      input({ choices: [{ placeId: 'p1', decision: 'LIKE' }] }),
      deck,
    );
    expect(problems).toEqual([{ field: 'choices', rule: 'INCOMPLETE', placeIds: ['p2'] }]);
  });

  it('reports DUPLICATE_PLACE and EXTRA_PLACE', () => {
    const problems = findBallotContentProblems(
      input({
        choices: [
          { placeId: 'p1', decision: 'LIKE' },
          { placeId: 'p1', decision: 'PASS' },
          { placeId: 'p2', decision: 'PASS' },
          { placeId: 'zzz', decision: 'LIKE' },
        ],
      }),
      deck,
    );
    expect(problems).toEqual([
      { field: 'choices', rule: 'DUPLICATE_PLACE', placeIds: ['p1'] },
      { field: 'choices', rule: 'EXTRA_PLACE', placeIds: ['zzz'] },
    ]);
  });

  it('rejects a Super Like on a PASS, on an unknown place, and accepts one on a LIKE', () => {
    expect(findBallotContentProblems(input({ superLikePlaceId: 'p2' }), deck)).toEqual([
      { field: 'superLikePlaceId', rule: 'INVALID_SUPER_LIKE', placeIds: ['p2'] },
    ]);
    expect(findBallotContentProblems(input({ superLikePlaceId: 'nope' }), deck)).toEqual([
      { field: 'superLikePlaceId', rule: 'INVALID_SUPER_LIKE', placeIds: ['nope'] },
    ]);
    expect(findBallotContentProblems(input({ superLikePlaceId: 'p1' }), deck)).toEqual([]);
  });

  it('treats a whitespace-only Super Like as no Super Like', () => {
    expect(findBallotContentProblems(input({ superLikePlaceId: '   ' }), deck)).toEqual([]);
  });
});

describe('isParticipantForeignKeyViolation', () => {
  const p2003 = (meta: Record<string, unknown> | undefined, code = 'P2003') =>
    new Prisma.PrismaClientKnownRequestError('fk', { code, clientVersion: 'test', meta });

  it('is true only for the participant foreign key', () => {
    expect(
      isParticipantForeignKeyViolation(p2003({ constraint: 'ballots_participant_id_fkey' })),
    ).toBe(true);
    expect(
      isParticipantForeignKeyViolation(
        p2003({ field_name: 'ballots_participant_id_fkey (index)' }),
      ),
    ).toBe(true);
  });

  it('is false for other foreign keys, other codes, missing meta and non-Prisma errors', () => {
    expect(isParticipantForeignKeyViolation(p2003({ constraint: 'ballots_round_id_fkey' }))).toBe(
      false,
    );
    expect(isParticipantForeignKeyViolation(p2003({ constraint: 'ballots_deck_id_fkey' }))).toBe(
      false,
    );
    expect(isParticipantForeignKeyViolation(p2003(undefined))).toBe(false);
    expect(
      isParticipantForeignKeyViolation(
        p2003({ constraint: 'ballots_participant_id_fkey' }, 'P2002'),
      ),
    ).toBe(false);
    expect(isParticipantForeignKeyViolation(new Error('x'))).toBe(false);
  });
});
