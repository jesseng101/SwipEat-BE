-- CreateEnum
CREATE TYPE "round_phase" AS ENUM ('COLLECTING', 'GENERATING', 'NO_MATCH', 'DECK_READY', 'CANCELLED');

-- CreateEnum
CREATE TYPE "criteria_status" AS ENUM ('DRAFT', 'SUBMITTED');

-- CreateTable
CREATE TABLE "rounds" (
    "round_id" UUID NOT NULL,
    "room_id" UUID NOT NULL,
    "round_no" INTEGER NOT NULL,
    "phase" "round_phase" NOT NULL DEFAULT 'COLLECTING',
    "started_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "excluded_place_ids" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "last_no_match_fingerprint" TEXT,

    CONSTRAINT "rounds_pkey" PRIMARY KEY ("round_id")
);

-- CreateTable
CREATE TABLE "round_participants" (
    "round_participant_id" UUID NOT NULL,
    "round_id" UUID NOT NULL,
    "participant_id" UUID NOT NULL,
    "excluded" BOOLEAN NOT NULL DEFAULT false,
    "joined_round_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "round_participants_pkey" PRIMARY KEY ("round_participant_id")
);

-- CreateTable
CREATE TABLE "criteria_records" (
    "criteria_id" UUID NOT NULL,
    "round_id" UUID NOT NULL,
    "participant_id" UUID NOT NULL,
    "radius_km" INTEGER,
    "budget" TEXT,
    "cuisines" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "dietary" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "allergies" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "status" "criteria_status" NOT NULL DEFAULT 'DRAFT',
    "version" INTEGER NOT NULL DEFAULT 1,
    "submitted_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "criteria_records_pkey" PRIMARY KEY ("criteria_id")
);

-- CreateTable
CREATE TABLE "master_decks" (
    "deck_id" UUID NOT NULL,
    "round_id" UUID NOT NULL,
    "effective_radius_km" INTEGER NOT NULL,
    "size" INTEGER NOT NULL,
    "generated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "master_decks_pkey" PRIMARY KEY ("deck_id")
);

-- CreateTable
CREATE TABLE "deck_places" (
    "deck_place_id" UUID NOT NULL,
    "deck_id" UUID NOT NULL,
    "rank" INTEGER NOT NULL,
    "place_id" VARCHAR(64) NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "photo_url" VARCHAR(500) NOT NULL,
    "address" VARCHAR(255) NOT NULL,
    "latitude" DOUBLE PRECISION NOT NULL,
    "longitude" DOUBLE PRECISION NOT NULL,
    "cuisine_tags" TEXT[],
    "price_level" "price_level",
    "rating" DOUBLE PRECISION,
    "menu_preview" VARCHAR(255) NOT NULL,
    "menu_url" VARCHAR(500),
    "dietary_support_tags" TEXT[],
    "allergen_accommodation_tags" TEXT[],
    "distance_km" DOUBLE PRECISION NOT NULL,
    "metadata_source" VARCHAR(32) NOT NULL,

    CONSTRAINT "deck_places_pkey" PRIMARY KEY ("deck_place_id")
);

-- CreateIndex
CREATE INDEX "rounds_room_id_phase_idx" ON "rounds"("room_id", "phase");

-- CreateIndex
CREATE UNIQUE INDEX "rounds_room_id_round_no_key" ON "rounds"("room_id", "round_no");

-- CreateIndex
CREATE INDEX "round_participants_round_id_excluded_idx" ON "round_participants"("round_id", "excluded");

-- CreateIndex
CREATE UNIQUE INDEX "round_participants_round_id_participant_id_key" ON "round_participants"("round_id", "participant_id");

-- CreateIndex
CREATE UNIQUE INDEX "criteria_records_round_id_participant_id_key" ON "criteria_records"("round_id", "participant_id");

-- CreateIndex
CREATE UNIQUE INDEX "master_decks_round_id_key" ON "master_decks"("round_id");

-- CreateIndex
CREATE UNIQUE INDEX "deck_places_deck_id_rank_key" ON "deck_places"("deck_id", "rank");

-- AddForeignKey
ALTER TABLE "rounds" ADD CONSTRAINT "rounds_room_id_fkey" FOREIGN KEY ("room_id") REFERENCES "rooms"("room_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "round_participants" ADD CONSTRAINT "round_participants_round_id_fkey" FOREIGN KEY ("round_id") REFERENCES "rounds"("round_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "round_participants" ADD CONSTRAINT "round_participants_participant_id_fkey" FOREIGN KEY ("participant_id") REFERENCES "participants"("participant_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "criteria_records" ADD CONSTRAINT "criteria_records_round_id_fkey" FOREIGN KEY ("round_id") REFERENCES "rounds"("round_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "criteria_records" ADD CONSTRAINT "criteria_records_participant_id_fkey" FOREIGN KEY ("participant_id") REFERENCES "participants"("participant_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "master_decks" ADD CONSTRAINT "master_decks_round_id_fkey" FOREIGN KEY ("round_id") REFERENCES "rounds"("round_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "deck_places" ADD CONSTRAINT "deck_places_deck_id_fkey" FOREIGN KEY ("deck_id") REFERENCES "master_decks"("deck_id") ON DELETE CASCADE ON UPDATE CASCADE;
