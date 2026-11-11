-- AlterTable
ALTER TABLE "rounds" ADD COLUMN "included_locked_at" TIMESTAMPTZ(3);

-- Backfill: a round that already reached generation (or excluded someone at Proceed) has a
-- locked Included set. A round that failed back to COLLECTING without exclusions cannot be told
-- apart and stays unlocked; its next generate locks it.
UPDATE "rounds"
SET "included_locked_at" = "started_at"
WHERE "phase" IN ('GENERATING', 'NO_MATCH', 'DECK_READY')
   OR EXISTS (
     SELECT 1 FROM "round_participants" rp
     WHERE rp."round_id" = "rounds"."round_id" AND rp."excluded" = true
   );
