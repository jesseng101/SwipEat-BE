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
  image: string;
  menuPreview: string;
  address: string;
  priceLevel: PriceLevel | null;
  rating: number | null;
  distanceKm: number;
  estimatedDistance: number;
}

export interface VotingEntryDto {
  deckId: string;
  deckVersion: number;
  places: VotingPlaceSnapshotDto[];
  myStatus: VotingParticipantStatus;
  status: VotingParticipantStatus;
  roster: ParticipantVoteStatusDto[];
}

export interface VotingContext {
  room: Room;
  participant: Participant;
  round: Round;
  roundParticipant: RoundParticipant;
}

export interface VoteStatusChangedPayload {
  roster: ParticipantVoteStatusDto[];
}
