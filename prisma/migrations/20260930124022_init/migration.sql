-- CreateEnum
CREATE TYPE "room_status" AS ENUM ('ACTIVE', 'EXPIRED', 'CLOSED');

-- CreateEnum
CREATE TYPE "participant_role" AS ENUM ('HOST', 'GUEST');

-- CreateEnum
CREATE TYPE "connection_status" AS ENUM ('CONNECTED', 'GRACE_PERIOD');

-- CreateTable
CREATE TABLE "rooms" (
    "room_id" UUID NOT NULL,
    "room_code" VARCHAR(6) NOT NULL,
    "ref_lat" DOUBLE PRECISION NOT NULL,
    "ref_lng" DOUBLE PRECISION NOT NULL,
    "ref_label" VARCHAR(255) NOT NULL,
    "status" "room_status" NOT NULL DEFAULT 'ACTIVE',
    "max_participants" INTEGER NOT NULL DEFAULT 10,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "closed_at" TIMESTAMPTZ(3),

    CONSTRAINT "rooms_pkey" PRIMARY KEY ("room_id")
);

-- CreateTable
CREATE TABLE "participants" (
    "participant_id" UUID NOT NULL,
    "room_id" UUID NOT NULL,
    "nickname" VARCHAR(20) NOT NULL,
    "normalized_nickname" VARCHAR(20) NOT NULL,
    "role" "participant_role" NOT NULL,
    "connection_status" "connection_status" NOT NULL DEFAULT 'CONNECTED',
    "session_token_hash" CHAR(64) NOT NULL,
    "joined_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_seen_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "disconnected_at" TIMESTAMPTZ(3),

    CONSTRAINT "participants_pkey" PRIMARY KEY ("participant_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "rooms_room_code_key" ON "rooms"("room_code");

-- CreateIndex
CREATE INDEX "rooms_status_expires_at_idx" ON "rooms"("status", "expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "participants_session_token_hash_key" ON "participants"("session_token_hash");

-- CreateIndex
CREATE INDEX "participants_room_id_joined_at_idx" ON "participants"("room_id", "joined_at");

-- CreateIndex
CREATE UNIQUE INDEX "participants_room_id_normalized_nickname_key" ON "participants"("room_id", "normalized_nickname");

-- AddForeignKey
ALTER TABLE "participants" ADD CONSTRAINT "participants_room_id_fkey" FOREIGN KEY ("room_id") REFERENCES "rooms"("room_id") ON DELETE CASCADE ON UPDATE CASCADE;
