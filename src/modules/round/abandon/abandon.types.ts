// src/modules/round/abandon/abandon.types.ts

export interface AbandonRoundResultDto {
  roundId: string;
  phase: 'CANCELLED';
  roomStateVersion: number;
}
