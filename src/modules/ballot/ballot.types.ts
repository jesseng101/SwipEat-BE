import type { Ballot, BallotChoice, BallotDecision } from '@prisma/client';

export type { Ballot, BallotChoice, BallotDecision };

export type BallotWithChoices = Ballot & {
  choices: BallotChoice[];
};

export interface CreateBallotChoiceInput {
  placeId: string;
  decision: BallotDecision;
}

export interface CreateBallotInput {
  roundId: string;
  participantId: string;
  deckId: string;
  deckVersion?: number;
  superLikePlaceId?: string | null;
  normalizedHash: string;
  submissionIdentity?: string | null;
  acceptedAt?: Date;
  choices: CreateBallotChoiceInput[];
}

