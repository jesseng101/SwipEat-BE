-- CreateEnum
CREATE TYPE "ballot_decision" AS ENUM ('LIKE', 'PASS');

-- CreateTable
CREATE TABLE "ballots" (
    "ballot_id" UUID NOT NULL,
    "round_id" UUID NOT NULL,
    "participant_id" UUID NOT NULL,
    "deck_id" UUID NOT NULL,
    "deck_version" INTEGER NOT NULL DEFAULT 1,
    "super_like_place_id" VARCHAR(64),
    "normalized_hash" VARCHAR(64) NOT NULL,
    "submission_identity" VARCHAR(255),
    "accepted_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ballots_pkey" PRIMARY KEY ("ballot_id")
);

-- CreateTable
CREATE TABLE "ballot_choices" (
    "ballot_choice_id" UUID NOT NULL,
    "ballot_id" UUID NOT NULL,
    "place_id" VARCHAR(64) NOT NULL,
    "decision" "ballot_decision" NOT NULL,

    CONSTRAINT "ballot_choices_pkey" PRIMARY KEY ("ballot_choice_id")
);

-- CreateIndex
CREATE INDEX "ballots_round_id_idx" ON "ballots"("round_id");

-- CreateIndex
CREATE INDEX "ballots_deck_id_idx" ON "ballots"("deck_id");

-- CreateIndex
CREATE UNIQUE INDEX "ballots_round_id_participant_id_key" ON "ballots"("round_id", "participant_id");

-- CreateIndex
CREATE INDEX "ballot_choices_ballot_id_idx" ON "ballot_choices"("ballot_id");

-- CreateIndex
CREATE UNIQUE INDEX "ballot_choices_ballot_id_place_id_key" ON "ballot_choices"("ballot_id", "place_id");

-- CreateIndex
CREATE UNIQUE INDEX "deck_places_deck_id_place_id_key" ON "deck_places"("deck_id", "place_id");

-- AddForeignKey
ALTER TABLE "ballots" ADD CONSTRAINT "ballots_round_id_fkey" FOREIGN KEY ("round_id") REFERENCES "rounds"("round_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ballots" ADD CONSTRAINT "ballots_participant_id_fkey" FOREIGN KEY ("participant_id") REFERENCES "participants"("participant_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ballots" ADD CONSTRAINT "ballots_deck_id_fkey" FOREIGN KEY ("deck_id") REFERENCES "master_decks"("deck_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ballot_choices" ADD CONSTRAINT "ballot_choices_ballot_id_fkey" FOREIGN KEY ("ballot_id") REFERENCES "ballots"("ballot_id") ON DELETE CASCADE ON UPDATE CASCADE;

