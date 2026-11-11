-- Spec v1.1 §8.3: each Master Deck item stores its total preference score. Decks finalized before
-- this migration keep 0 (their score was not recorded); new decks store the engine's score.

-- AlterTable
ALTER TABLE "deck_places" ADD COLUMN "total_score" INTEGER NOT NULL DEFAULT 0;
