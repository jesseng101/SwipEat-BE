-- CreateEnum
CREATE TYPE "resolution_trigger" AS ENUM ('ALL_SUBMITTED', 'HOST_FORCE_FINISH');

-- CreateEnum
CREATE TYPE "resolution_method" AS ENUM ('DIRECT_SCORE', 'ROULETTE', 'NONE');

-- CreateEnum
CREATE TYPE "rematch_status" AS ENUM ('PENDING', 'DECLINED', 'ACCEPTED');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "round_phase" ADD VALUE 'VOTING';
ALTER TYPE "round_phase" ADD VALUE 'FINALIZING';
ALTER TYPE "round_phase" ADD VALUE 'TIE_ROULETTE';
ALTER TYPE "round_phase" ADD VALUE 'RESOLVED';
ALTER TYPE "round_phase" ADD VALUE 'NO_POSITIVE';

-- AlterTable
ALTER TABLE "rooms" ADD COLUMN     "state_version" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "rounds" ADD COLUMN     "previous_round_id" UUID;

-- CreateTable
CREATE TABLE "round_results" (
    "result_id" UUID NOT NULL,
    "round_id" UUID NOT NULL,
    "deck_id" UUID NOT NULL,
    "trigger" "resolution_trigger" NOT NULL,
    "method" "resolution_method" NOT NULL,
    "cutoff_at" TIMESTAMPTZ(3) NOT NULL,
    "included_voter_count" INTEGER NOT NULL,
    "accepted_voter_count" INTEGER NOT NULL,
    "counted_ballot_ids" UUID[],
    "scores" JSONB NOT NULL,
    "tied_top_place_ids" VARCHAR(64)[] DEFAULT ARRAY[]::VARCHAR(64)[],
    "draw_index" INTEGER,
    "winner_place_id" VARCHAR(64),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "round_results_pkey" PRIMARY KEY ("result_id")
);

-- CreateTable
CREATE TABLE "rematch_requests" (
    "rematch_request_id" UUID NOT NULL,
    "round_id" UUID NOT NULL,
    "requested_by_participant_id" UUID,
    "status" "rematch_status" NOT NULL DEFAULT 'PENDING',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decided_at" TIMESTAMPTZ(3),
    "decided_by_participant_id" UUID,

    CONSTRAINT "rematch_requests_pkey" PRIMARY KEY ("rematch_request_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "round_results_round_id_key" ON "round_results"("round_id");

-- CreateIndex
CREATE INDEX "round_results_deck_id_idx" ON "round_results"("deck_id");

-- CreateIndex
CREATE INDEX "rematch_requests_round_id_status_idx" ON "rematch_requests"("round_id", "status");

-- AddForeignKey
ALTER TABLE "rounds" ADD CONSTRAINT "rounds_previous_round_id_fkey" FOREIGN KEY ("previous_round_id") REFERENCES "rounds"("round_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "round_results" ADD CONSTRAINT "round_results_round_id_fkey" FOREIGN KEY ("round_id") REFERENCES "rounds"("round_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "round_results" ADD CONSTRAINT "round_results_deck_id_fkey" FOREIGN KEY ("deck_id") REFERENCES "master_decks"("deck_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "round_results" ADD CONSTRAINT "round_results_deck_id_winner_place_id_fkey" FOREIGN KEY ("deck_id", "winner_place_id") REFERENCES "deck_places"("deck_id", "place_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rematch_requests" ADD CONSTRAINT "rematch_requests_round_id_fkey" FOREIGN KEY ("round_id") REFERENCES "rounds"("round_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rematch_requests" ADD CONSTRAINT "rematch_requests_requested_by_participant_id_fkey" FOREIGN KEY ("requested_by_participant_id") REFERENCES "participants"("participant_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rematch_requests" ADD CONSTRAINT "rematch_requests_decided_by_participant_id_fkey" FOREIGN KEY ("decided_by_participant_id") REFERENCES "participants"("participant_id") ON DELETE SET NULL ON UPDATE CASCADE;


-- One open rematch request per finished round (Epic 4 BR-35). Prisma cannot model partial
-- indexes, so this is raw SQL. A second PENDING insert for the same round fails with P2002.
CREATE UNIQUE INDEX "rematch_requests_one_pending_per_round_key"
    ON "rematch_requests"("round_id")
    WHERE "status" = 'PENDING';

-- Result integrity (Epic 4 BR-06 to BR-11): a winner exists exactly when a method picked one,
-- a roulette result records its tied set and draw, and counts are sane.
ALTER TABLE "round_results" ADD CONSTRAINT "round_results_winner_matches_method_check"
    CHECK (
        ("method" = 'NONE' AND "winner_place_id" IS NULL)
        OR ("method" <> 'NONE' AND "winner_place_id" IS NOT NULL)
    );

ALTER TABLE "round_results" ADD CONSTRAINT "round_results_roulette_draw_check"
    CHECK (
        "method" <> 'ROULETTE'
        OR (
            "draw_index" IS NOT NULL
            AND cardinality("tied_top_place_ids") >= 2
            AND "draw_index" >= 0
            AND "draw_index" < cardinality("tied_top_place_ids")
        )
    );

ALTER TABLE "round_results" ADD CONSTRAINT "round_results_counts_check"
    CHECK (
        "accepted_voter_count" >= 0
        AND "included_voter_count" >= "accepted_voter_count"
        AND cardinality("counted_ballot_ids") = "accepted_voter_count"
    );

-- A round cannot be its own predecessor.
ALTER TABLE "rounds" ADD CONSTRAINT "rounds_previous_round_not_self_check"
    CHECK ("previous_round_id" IS NULL OR "previous_round_id" <> "round_id");
