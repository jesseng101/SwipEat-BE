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
