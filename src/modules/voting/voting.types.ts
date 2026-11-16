import type { Participant, Room, Round, RoundParticipant } from '@prisma/client';
import type { PriceLevel } from '../context/context.types.js';

export type VotingParticipantStatus = 'PENDING' | 'SUBMITTED';

export interface ParticipantVoteStatusDto {
  participantId: string;
  displayName: string;
  isHost: boolean;
  status: VotingParticipantStatus;
}

export interface VotingPlaceSnapshotDto {
  placeId: string;
  rank: number;
  name: string;
  photoUrl: string;
  menuPreview: string;
  address: string;
  priceLevel: PriceLevel | null;
  rating: number | null;
  distanceKm: number;
}

export interface VotingEntryDto {
  roundId: string;
  deckId: string;
  deckVersion: number;
  me: {
    participantId: string;
  };
  places: VotingPlaceSnapshotDto[];
  myStatus: VotingParticipantStatus;
  roster: ParticipantVoteStatusDto[];
}

export interface VotingContext {
  room: Room;
  participant: Participant;
  round: Round;
  roundParticipant: RoundParticipant;
}

export interface VotingStatusDto {
  roundId: string;
  roster: ParticipantVoteStatusDto[];
  updatedAt: string;
}

export type VoteStatusChangedPayload = VotingStatusDto;

export interface AcceptedBallotDto {
  ballotId: string;
  roundId: string;
  deckId: string;
  deckVersion: number;
  choices: Array<{ placeId: string; decision: 'LIKE' | 'PASS' }>;
  superLikePlaceId: string | null;
  acceptedAt: string;
}

export interface SubmitBallotResult {
  /** 201 for ACCEPTED, 200 for ALREADY_ACCEPTED. */
  httpStatus: 200 | 201;
  body: {
    outcome: 'ACCEPTED' | 'ALREADY_ACCEPTED';
    myStatus: 'SUBMITTED';
    ballot: AcceptedBallotDto;
  };
}

export interface MyBallotDto {
  roundId: string;
  myStatus: VotingParticipantStatus;
  ballot: AcceptedBallotDto | null;
}

/** voting:terminated (contract 5.2). */
export type VotingTerminationReason = 'ELIGIBILITY_LOST' | 'ROUND_CANCELLED' | 'ROUND_ADVANCED';
export interface VotingTerminatedPayload {
  roundId: string;
  reason: VotingTerminationReason;
}
