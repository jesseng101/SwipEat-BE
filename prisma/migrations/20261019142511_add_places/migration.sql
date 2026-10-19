-- CreateEnum
CREATE TYPE "price_level" AS ENUM ('BUDGET', 'MODERATE', 'PREMIUM');

-- CreateTable
CREATE TABLE "places" (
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
    "metadata_source" VARCHAR(32) NOT NULL DEFAULT 'TEAM_SEED',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "places_pkey" PRIMARY KEY ("place_id")
);

-- CreateIndex
CREATE INDEX "places_latitude_longitude_idx" ON "places"("latitude", "longitude");

-- Ratings are 0.0-5.0 (docs/place-data-decision.md §5); NULL means unrated.
ALTER TABLE "places" ADD CONSTRAINT "places_rating_range" CHECK ("rating" IS NULL OR ("rating" >= 0 AND "rating" <= 5));
